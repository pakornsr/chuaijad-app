"""Historical strategy backtester modeling Dime! fees, DCA, and Value+Growth auto-adjusting."""

from __future__ import annotations

import math

from backend.config import DIME_MIN_ORDER_THB, DIME_SMART_COMM_RATE, DIME_VAT_RATE
from backend.engine.market_data import MarketDataService
from backend.engine.scoring import compute_target_weights, score_stock
from backend.models import (
    BacktestMetrics,
    BacktestPoint,
    BacktestRequest,
    BacktestResult,
    StrategySettings,
)


def _compute_metrics(
    label: str,
    values_thb: list[float],
    monthly_cashflows_thb: list[float],
    total_fees_thb: float,
    total_trades: int,
) -> BacktestMetrics:
    final_val = values_thb[-1] if values_thb else 0.0
    total_invested = sum(monthly_cashflows_thb)
    total_ret_pct = (
        ((final_val - total_invested) / total_invested * 100.0) if total_invested > 0 else 0.0
    )

    # Time-weighted monthly returns (stripping out new DCA deposits for honest Sharpe/CAGR)
    twr_monthly: list[float] = []
    for i in range(1, len(values_thb)):
        prev_v = values_thb[i - 1]
        cf = monthly_cashflows_thb[i]
        cur_v = values_thb[i]
        denom = prev_v + cf
        if denom > 0:
            twr_monthly.append((cur_v - denom) / denom)
        else:
            twr_monthly.append(0.0)

    n_months = max(1, len(twr_monthly))
    comp_factor = 1.0
    for r in twr_monthly:
        comp_factor *= max(0.05, 1.0 + r)
    cagr = (comp_factor ** (12.0 / n_months) - 1.0) * 100.0

    mean_r = sum(twr_monthly) / n_months
    var_r = sum((r - mean_r) ** 2 for r in twr_monthly) / max(1, n_months - 1)
    ann_vol = math.sqrt(var_r) * math.sqrt(12.0) * 100.0

    rf_monthly = 0.04 / 12.0  # 4% US T-bill risk-free proxy
    excess = [r - rf_monthly for r in twr_monthly]
    mean_ex = sum(excess) / n_months
    std_r = math.sqrt(var_r)
    sharpe = (mean_ex / std_r * math.sqrt(12.0)) if std_r > 1e-9 else 0.0

    downside = [min(0.0, r - rf_monthly) for r in twr_monthly]
    down_dev = math.sqrt(sum(d * d for d in downside) / n_months)
    sortino = (mean_ex / down_dev * math.sqrt(12.0)) if down_dev > 1e-9 else 0.0

    # Peak-to-trough max drawdown on TWR index
    twr_idx = [1.0]
    for r in twr_monthly:
        twr_idx.append(twr_idx[-1] * (1.0 + r))
    peak = twr_idx[0]
    max_dd = 0.0
    for v in twr_idx:
        if v > peak:
            peak = v
        dd = (v - peak) / peak * 100.0
        if dd < max_dd:
            max_dd = dd

    return BacktestMetrics(
        label=label,
        final_value_thb=round(final_val, 2),
        total_invested_thb=round(total_invested, 2),
        total_return_pct=round(total_ret_pct, 2),
        cagr_pct=round(cagr, 2),
        annualized_volatility_pct=round(ann_vol, 2),
        sharpe_ratio=round(sharpe, 2),
        sortino_ratio=round(sortino, 2),
        max_drawdown_pct=round(max_dd, 2),
        total_fees_thb=round(total_fees_thb, 2),
        total_trades=total_trades,
    )


def run_backtest(
    request: BacktestRequest,
    market_data: MarketDataService,
    default_tickers: list[str],
    base_settings: StrategySettings,
) -> BacktestResult:
    """Simulates Value+Growth Dynamic Auto-Adjusting vs Equal-Weight Buy&Hold vs QQQ/SPY."""
    tickers = sorted(
        {t.strip().upper() for t in (request.tickers or default_tickers) if t.strip()}
    )
    if not tickers:
        tickers = ["NVDA", "MSFT", "GOOGL", "META", "AMZN", "MELI", "LLY", "CRWD"]

    bench = request.benchmark
    usd_thb, _ = market_data.get_usd_thb_rate()

    # Fetch historical monthly prices
    price_map, data_source = market_data.get_monthly_price_history(
        tickers + [bench], years=request.years
    )
    fundamentals = market_data.get_batch_fundamentals(tickers)

    # Align common timeline across all tickers + benchmark
    common_dates = sorted(
        set.intersection(*(set(d for d, _ in price_map[t]) for t in tickers + [bench]))
    )
    if len(common_dates) < 6:
        # Fallback: align by index length
        min_len = min(len(price_map[t]) for t in tickers + [bench])
        common_dates = [price_map[bench][-min_len + i][0] for i in range(min_len)]
        aligned_prices = {
            t: [price_map[t][-min_len + i][1] for i in range(min_len)] for t in tickers + [bench]
        }
    else:
        lookup = {t: dict(price_map[t]) for t in tickers + [bench]}
        aligned_prices = {t: [lookup[t][d] for d in common_dates] for t in tickers + [bench]}

    sim_settings = base_settings.model_copy(
        update={
            "growth_weight": request.growth_weight,
            "value_weight": request.value_weight,
            "quality_weight": request.quality_weight,
            "drift_threshold_pct": request.drift_threshold_pct,
            "free_trades_per_month": request.free_trades_per_month,
        }
    )

    n = len(common_dates)
    init_usd = request.initial_capital_thb / usd_thb
    dca_usd = request.monthly_dca_thb / usd_thb
    eff_comm_rate = DIME_SMART_COMM_RATE * (1.0 + DIME_VAT_RATE)
    min_order_usd = max(DIME_MIN_ORDER_THB, sim_settings.min_order_thb) / usd_thb

    # State for 3 parallel portfolios: Strategy, Equal-Weight Buy&Hold, Benchmark
    strat_shares = {t: 0.0 for t in tickers}
    strat_cash_usd = init_usd
    strat_fees_usd = 0.0
    strat_trades = 0
    rebal_events = 0

    bh_shares = {t: 0.0 for t in tickers}
    bh_fees_usd = 0.0
    bh_trades = 0

    bench_shares = 0.0
    bench_fees_usd = 0.0
    bench_trades = 0

    strat_vals_thb: list[float] = []
    bh_vals_thb: list[float] = []
    bench_vals_thb: list[float] = []
    cashflows_thb: list[float] = []
    cash_pcts: list[float] = []
    final_weights: dict[str, float] = {}

    for step in range(n):
        prices_now = {t: aligned_prices[t][step] for t in tickers}
        bench_px = aligned_prices[bench][step]

        cf_thb = request.initial_capital_thb if step == 0 else request.monthly_dca_thb
        cf_usd = init_usd if step == 0 else dca_usd
        cashflows_thb.append(cf_thb)

        # ---- 1. Benchmark (QQQ/SPY): buy each month with 1 free trade ----
        if cf_usd > 0 and bench_px > 0:
            fee = 0.0 if request.free_trades_per_month >= 1 else cf_usd * eff_comm_rate
            bench_shares += max(0.0, cf_usd - fee) / bench_px
            bench_fees_usd += fee
            bench_trades += 1

        # ---- 2. Equal-Weight Buy & Hold: split deposits evenly ----
        if cf_usd > 0:
            per_stock = cf_usd / len(tickers)
            free_left = request.free_trades_per_month
            for t in tickers:
                px = prices_now[t]
                fee = 0.0 if free_left > 0 else per_stock * eff_comm_rate
                if free_left > 0:
                    free_left -= 1
                bh_shares[t] += max(0.0, per_stock - fee) / px
                bh_fees_usd += fee
                bh_trades += 1

        # ---- 3. Value + Growth Auto-Adjusting Strategy ----
        if step > 0:
            strat_cash_usd += cf_usd

        # Compute point-in-time rolling valuation signal:
        # Adjusts each stock's forward P/E & price dynamically vs its trailing 12M mean
        # so rapid price spikes cool Value Score (triggering trims) and pullbacks boost Value Score!
        step_cards = []
        for t in tickers:
            base_f = fundamentals[t]
            px = prices_now[t]
            win_start = max(0, step - 11)
            win = aligned_prices[t][win_start : step + 1]
            ma12 = sum(win) / len(win)
            rel_heat = px / max(0.01, ma12)  # >1.15 heated, <0.90 discounted

            # Scale valuation ratios with rolling valuation heat
            adj_fpe = (base_f.forward_pe * rel_heat) if base_f.forward_pe else None
            adj_peg = (base_f.peg_ratio * rel_heat) if base_f.peg_ratio else None
            adj_ev = (base_f.ev_to_ebitda * rel_heat) if base_f.ev_to_ebitda else None
            adj_fcf_y = (base_f.fcf_yield / rel_heat) if base_f.fcf_yield else None
            # Keep owner earnings aligned to the step price's implied multiple
            adj_fwd_eps = (px / adj_fpe) if (adj_fpe and adj_fpe > 0) else base_f.forward_eps
            adj_fcf_ps = (px * adj_fcf_y) if (adj_fcf_y and adj_fcf_y > 0) else base_f.fcf_per_share

            sim_f = base_f.model_copy(
                update={
                    "price_usd": px,
                    "forward_pe": adj_fpe,
                    "peg_ratio": adj_peg,
                    "ev_to_ebitda": adj_ev,
                    "fcf_yield": adj_fcf_y,
                    "forward_eps": adj_fwd_eps,
                    "fcf_per_share": adj_fcf_ps,
                }
            )
            step_cards.append(score_stock(sim_f, sim_settings))

        target_w_pct, eff_cash_pct = compute_target_weights(step_cards, sim_settings)
        eq_val = sum(strat_shares[t] * prices_now[t] for t in tickers)
        tot_val = eq_val + strat_cash_usd

        # Determine if this month triggers a rebalance
        max_drift = max(
            (
                abs((strat_shares[t] * prices_now[t] / max(1e-6, tot_val) * 100.0) - target_w_pct[t])
                for t in tickers
            ),
            default=0.0,
        )
        should_rebalance = (
            step == 0
            or (request.rebalance_frequency == "monthly")
            or (request.rebalance_frequency == "quarterly" and step % 3 == 0)
            or (max_drift >= request.drift_threshold_pct)
        )

        if should_rebalance and tot_val > 0:
            rebal_events += 1
            trades_to_run: list[tuple[str, str, float]] = []  # (action, ticker, amount_usd)

            # Sells (respecting mode)
            if step > 0 and request.rebalance_mode != "cash_flow_only":
                for t in tickers:
                    cur_v = strat_shares[t] * prices_now[t]
                    tgt_v = tot_val * (target_w_pct[t] / 100.0)
                    cur_w = cur_v / tot_val * 100.0
                    excess = cur_v - tgt_v
                    overweight = cur_w - target_w_pct[t]
                    if request.rebalance_mode == "full_precision":
                        if excess >= min_order_usd:
                            trades_to_run.append(("SELL", t, excess))
                    else:
                        if (
                            overweight >= request.drift_threshold_pct
                            or cur_w > sim_settings.max_position_weight_pct
                        ) and excess >= min_order_usd:
                            trades_to_run.append(("SELL", t, excess))

            # Execute sells first
            sell_proceeds = 0.0
            free_left = request.free_trades_per_month
            # Pre-identify largest orders for free trades
            buy_budget_est = max(
                0.0,
                strat_cash_usd
                + sum(a for act, _, a in trades_to_run if act == "SELL")
                - tot_val * (eff_cash_pct / 100.0),
            )

            # Compute buy deficits
            deficits = {}
            sold_tickers = {t for act, t, _ in trades_to_run if act == "SELL"}
            for t in tickers:
                if t in sold_tickers:
                    continue
                d = (tot_val * (target_w_pct[t] / 100.0)) - (strat_shares[t] * prices_now[t])
                if d >= min_order_usd * 0.5:
                    deficits[t] = d

            if buy_budget_est >= min_order_usd and deficits:
                d_sum = sum(deficits.values())
                for t, d in deficits.items():
                    amt = d if buy_budget_est >= d_sum else buy_budget_est * (d / d_sum)
                    if amt >= min_order_usd:
                        trades_to_run.append(("BUY", t, amt))

            # Assign free trades to largest trades
            ranked_order = sorted(
                range(len(trades_to_run)), key=lambda i: trades_to_run[i][2], reverse=True
            )
            free_set = set(ranked_order[: max(0, free_left)])

            # Run SELLs first, then BUYs
            for idx, (act, t, amt) in enumerate(trades_to_run):
                if act != "SELL":
                    continue
                px = prices_now[t]
                fee = 0.0 if idx in free_set else amt * eff_comm_rate
                sh_sell = min(strat_shares[t], amt / px)
                actual_amt = sh_sell * px
                strat_shares[t] -= sh_sell
                strat_cash_usd += max(0.0, actual_amt - fee)
                sell_proceeds += actual_amt
                strat_fees_usd += fee
                strat_trades += 1

            for idx, (act, t, amt) in enumerate(trades_to_run):
                if act != "BUY":
                    continue
                px = prices_now[t]
                fee = 0.0 if idx in free_set else amt * eff_comm_rate
                spend = min(strat_cash_usd, amt)
                if spend < min_order_usd * 0.5:
                    continue
                net_buy = max(0.0, spend - fee)
                strat_shares[t] += net_buy / px
                strat_cash_usd = max(0.0, strat_cash_usd - spend)
                strat_fees_usd += fee
                strat_trades += 1

        # Record end-of-month valuations
        s_eq = sum(strat_shares[t] * prices_now[t] for t in tickers)
        s_tot = s_eq + strat_cash_usd
        b_tot = sum(bh_shares[t] * prices_now[t] for t in tickers)
        m_tot = bench_shares * bench_px

        strat_vals_thb.append(s_tot * usd_thb)
        bh_vals_thb.append(b_tot * usd_thb)
        bench_vals_thb.append(m_tot * usd_thb)
        cash_pcts.append((strat_cash_usd / s_tot * 100.0) if s_tot > 0 else 0.0)

        if step == n - 1 and s_tot > 0:
            final_weights = {
                t: round(strat_shares[t] * prices_now[t] / s_tot * 100.0, 2) for t in tickers
            }
            final_weights["CASH"] = round(strat_cash_usd / s_tot * 100.0, 2)

    # Compute drawdown series (on TWR basis so monthly DCA doesn't hide drawdowns)
    def _twr_dd_series(vals: list[float], cfs: list[float]) -> list[float]:
        idx_v = 1.0
        peak = 1.0
        dds = [0.0]
        for i in range(1, len(vals)):
            denom = vals[i - 1] + cfs[i]
            ret = (vals[i] - denom) / denom if denom > 0 else 0.0
            idx_v *= max(0.05, 1.0 + ret)
            peak = max(peak, idx_v)
            dds.append(round((idx_v - peak) / peak * 100.0, 2))
        return dds

    strat_dds = _twr_dd_series(strat_vals_thb, cashflows_thb)
    bench_dds = _twr_dd_series(bench_vals_thb, cashflows_thb)

    curve: list[BacktestPoint] = []
    cum_invested = 0.0
    for i, d in enumerate(common_dates):
        cum_invested += cashflows_thb[i]
        curve.append(
            BacktestPoint(
                date=d,
                strategy_thb=round(strat_vals_thb[i], 2),
                buy_hold_thb=round(bh_vals_thb[i], 2),
                benchmark_thb=round(bench_vals_thb[i], 2),
                invested_thb=round(cum_invested, 2),
                strategy_drawdown_pct=strat_dds[i],
                benchmark_drawdown_pct=bench_dds[i],
                cash_pct=round(cash_pcts[i], 2),
            )
        )

    strat_metrics = _compute_metrics(
        "Auto Value+Growth (Dime!)",
        strat_vals_thb,
        cashflows_thb,
        strat_fees_usd * usd_thb,
        strat_trades,
    )
    bh_metrics = _compute_metrics(
        "Equal-Weight Buy & Hold",
        bh_vals_thb,
        cashflows_thb,
        bh_fees_usd * usd_thb,
        bh_trades,
    )
    bench_metrics = _compute_metrics(
        f"{bench} Benchmark",
        bench_vals_thb,
        cashflows_thb,
        bench_fees_usd * usd_thb,
        bench_trades,
    )

    return BacktestResult(
        tickers=tickers,
        years=request.years,
        data_source=data_source,
        usd_thb_rate=round(usd_thb, 4),
        strategy_metrics=strat_metrics,
        buy_hold_metrics=bh_metrics,
        benchmark_metrics=bench_metrics,
        equity_curve=curve,
        final_weights=final_weights,
        rebalance_events_count=rebal_events,
    )
