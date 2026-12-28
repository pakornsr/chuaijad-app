"""Lifetime (since-inception) cumulative return, realized P&L, dividend, and XIRR engine."""

from __future__ import annotations

from datetime import date, datetime
from typing import Any

from backend.database import PortfolioDB, utc_now_iso
from backend.models import EnrichedHolding, LifetimePerformance, RealizedTickerPnL


def _parse_date(ts: str) -> date:
    try:
        return datetime.strptime(ts[:10], "%Y-%m-%d").date()
    except Exception:
        return date.today()


def _solve_xirr(cashflows: list[tuple[date, float]]) -> float:
    """Computes annualized Money-Weighted Rate of Return (XIRR) via bisection."""
    if len(cashflows) < 2:
        return 0.0
    has_neg = any(a < 0 for _, a in cashflows)
    has_pos = any(a > 0 for _, a in cashflows)
    if not (has_neg and has_pos):
        return 0.0

    d0 = min(d for d, _ in cashflows)
    span_days = max((d for d, _ in cashflows), default=d0) - d0
    if span_days.days < 7:
        return 0.0

    def npv(rate: float) -> float:
        total = 0.0
        for dt, amt in cashflows:
            yrs = (dt - d0).days / 365.0
            total += amt / ((1.0 + rate) ** yrs)
        return total

    lo, hi = -0.95, 5.0
    if npv(lo) * npv(hi) > 0:
        return 0.0

    for _ in range(100):
        mid = (lo + hi) / 2.0
        if npv(mid) > 0:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2.0


def compute_lifetime_performance(
    db: PortfolioDB,
    holdings: list[EnrichedHolding],
    usd_thb_rate: float,
    cash_usd_total: float,
    persist: bool = True,
) -> LifetimePerformance:
    """Computes exact since-inception realized/unrealized P&L, dividends, fees, and XIRR."""
    txs_desc = db.list_transactions(limit=2000)
    txs = list(reversed(txs_desc))  # chronological order

    # Filter to equity/dividend events (ignore pure seed demo entries if real trades exist)
    trade_txs = [t for t in txs if t["action"] in ("BUY", "SELL", "DIVIDEND")]

    total_mkt_usd = sum(h.market_value_usd for h in holdings)
    total_mkt_thb = total_mkt_usd * usd_thb_rate
    open_cost_usd = sum(h.cost_basis_usd for h in holdings)
    unrealized_usd = total_mkt_usd - open_cost_usd
    unrealized_thb = sum(h.unrealized_pnl_thb for h in holdings)
    unrealized_pct = (unrealized_usd / open_cost_usd * 100.0) if open_cost_usd > 0 else 0.0

    if not trade_txs:
        perf = LifetimePerformance(
            first_trade_date="",
            days_invested=0,
            total_trades=0,
            unrealized_pnl_usd=round(unrealized_usd, 2),
            unrealized_pnl_thb=round(unrealized_thb, 2),
            unrealized_pnl_pct=round(unrealized_pct, 2),
            total_profit_usd=round(unrealized_usd, 2),
            total_profit_thb=round(unrealized_thb, 2),
            updated_at=utc_now_iso(),
        )
        if persist:
            db.save_lifetime_performance(perf.model_dump())
        return perf

    pos: dict[str, dict[str, float]] = {}
    realized_map: dict[str, dict[str, float]] = {}
    total_realized_usd = 0.0
    total_buys_usd = 0.0
    total_sells_usd = 0.0
    total_buys_thb = 0.0
    total_sells_thb = 0.0
    buy_fees_usd = 0.0
    sell_fees_usd = 0.0
    dividends_usd = 0.0
    dividends_thb = 0.0
    trade_count = 0

    # Track external capital deployed (reinvesting sell proceeds doesn't double-count deposits)
    replay_cash_usd = 0.0
    peak_capital_usd = 0.0
    peak_capital_thb = 0.0
    ext_cfs_usd: list[tuple[date, float]] = []

    first_date_str = ""

    for t in trade_txs:
        act = t["action"]
        tk = str(t["ticker"]).upper()
        dt_str = str(t["timestamp"])[:10]
        dt_obj = _parse_date(dt_str)
        fx = float(t["fx_rate"] or usd_thb_rate)
        fee = float(t["fee_usd"] or 0.0)
        sh = float(t["shares"] or 0.0)
        gross_usd = float(t["amount_usd"] or 0.0)
        amt_thb = float(t["amount_thb"] or (gross_usd * fx))

        if act == "DIVIDEND":
            dividends_usd += gross_usd
            dividends_thb += amt_thb if amt_thb > 0 else gross_usd * fx
            continue

        if not first_date_str:
            first_date_str = dt_str
        trade_count += 1

        if act == "BUY":
            buy_fees_usd += fee
            outflow_usd = gross_usd + fee
            total_buys_usd += outflow_usd
            total_buys_thb += amt_thb if amt_thb > 0 else outflow_usd * fx

            if replay_cash_usd >= outflow_usd:
                replay_cash_usd -= outflow_usd
            else:
                dep_usd = outflow_usd - replay_cash_usd
                replay_cash_usd = 0.0
                peak_capital_usd += dep_usd
                peak_capital_thb += dep_usd * fx
                ext_cfs_usd.append((dt_obj, -dep_usd))

            p = pos.setdefault(tk, {"shares": 0.0, "cost_usd": 0.0})
            p["shares"] += sh
            p["cost_usd"] += gross_usd

        elif act == "SELL":
            sell_fees_usd += fee
            # Note: stored amount_usd on SELL is gross; net proceeds = gross - fee (unless already net)
            proceeds_usd = max(0.0, gross_usd - fee)
            total_sells_usd += proceeds_usd
            total_sells_thb += amt_thb if amt_thb > 0 else proceeds_usd * fx
            replay_cash_usd += proceeds_usd

            p = pos.setdefault(tk, {"shares": 0.0, "cost_usd": 0.0})
            avg_cost = (p["cost_usd"] / p["shares"]) if p["shares"] > 1e-9 else 0.0
            sell_sh = min(sh, p["shares"])
            cost_sold = sell_sh * avg_cost
            pnl = proceeds_usd - cost_sold
            total_realized_usd += pnl

            rm = realized_map.setdefault(
                tk, {"realized_usd": 0.0, "cost_sold": 0.0, "proceeds": 0.0, "sells": 0}
            )
            rm["realized_usd"] += pnl
            rm["cost_sold"] += cost_sold
            rm["proceeds"] += proceeds_usd
            rm["sells"] += 1

            p["shares"] = max(0.0, p["shares"] - sh)
            p["cost_usd"] = max(0.0, p["cost_usd"] - cost_sold)
            if p["shares"] < 1e-5:
                p["shares"] = 0.0
                p["cost_usd"] = 0.0

    # Exact profit identity: Total Profit = (Ending Equity + Total Sells + Dividends) - Total Buys
    total_profit_usd = (total_mkt_usd + total_sells_usd + dividends_usd) - total_buys_usd
    total_profit_thb = (total_mkt_thb + total_sells_thb + dividends_thb) - total_buys_thb

    # Fall back gracefully if peak_capital is tiny (e.g. direct holdings without BUY tx history)
    if peak_capital_usd < 1.0 and open_cost_usd > 0:
        peak_capital_usd = open_cost_usd
        peak_capital_thb = sum(h.cost_basis_thb for h in holdings)
        total_profit_usd = unrealized_usd + dividends_usd
        total_profit_thb = unrealized_thb + dividends_thb

    net_capital_usd = max(0.0, total_buys_usd - total_sells_usd)
    net_capital_thb = max(0.0, total_buys_thb - total_sells_thb)

    cum_peak_usd_pct = (
        (total_profit_usd / peak_capital_usd * 100.0) if peak_capital_usd > 0 else 0.0
    )
    cum_peak_thb_pct = (
        (total_profit_thb / peak_capital_thb * 100.0) if peak_capital_thb > 0 else 0.0
    )
    cum_net_usd_pct = (
        (total_profit_usd / net_capital_usd * 100.0) if net_capital_usd > 0 else cum_peak_usd_pct
    )
    cum_net_thb_pct = (
        (total_profit_thb / net_capital_thb * 100.0) if net_capital_thb > 0 else cum_peak_thb_pct
    )

    today = date.today()
    days_invested = (today - _parse_date(first_date_str)).days if first_date_str else 0

    # XIRR (conservative: assumes unspent sell proceeds stayed in account until today)
    xirr_cfs = list(ext_cfs_usd)
    xirr_cfs.append((today, total_mkt_usd + replay_cash_usd + dividends_usd))
    xirr_pct = _solve_xirr(xirr_cfs) * 100.0

    # Build realized breakdown list
    realized_list: list[RealizedTickerPnL] = []
    wins = 0
    for tk, info in sorted(realized_map.items(), key=lambda x: -x[1]["realized_usd"]):
        rpct = (info["realized_usd"] / info["cost_sold"] * 100.0) if info["cost_sold"] > 0 else 0.0
        if info["realized_usd"] > 0:
            wins += 1
        realized_list.append(
            RealizedTickerPnL(
                ticker=tk,
                realized_pnl_usd=round(info["realized_usd"], 2),
                realized_pnl_thb=round(info["realized_usd"] * usd_thb_rate, 2),
                return_pct=round(rpct, 1),
                cost_sold_usd=round(info["cost_sold"], 2),
                proceeds_usd=round(info["proceeds"], 2),
            )
        )

    win_rate_pct = (wins / len(realized_list) * 100.0) if realized_list else 0.0

    perf = LifetimePerformance(
        first_trade_date=first_date_str,
        days_invested=max(0, days_invested),
        total_trades=trade_count,
        total_buys_usd=round(total_buys_usd, 2),
        total_sells_usd=round(total_sells_usd, 2),
        total_buys_thb=round(total_buys_thb, 2),
        total_sells_thb=round(total_sells_thb, 2),
        peak_capital_usd=round(peak_capital_usd, 2),
        peak_capital_thb=round(peak_capital_thb, 2),
        net_capital_usd=round(net_capital_usd, 2),
        net_capital_thb=round(net_capital_thb, 2),
        realized_pnl_usd=round(total_realized_usd, 2),
        realized_pnl_thb=round(total_realized_usd * usd_thb_rate, 2),
        unrealized_pnl_usd=round(unrealized_usd, 2),
        unrealized_pnl_thb=round(unrealized_thb, 2),
        unrealized_pnl_pct=round(unrealized_pct, 2),
        dividends_usd=round(dividends_usd, 2),
        dividends_thb=round(dividends_thb, 2),
        total_fees_usd=round(buy_fees_usd + sell_fees_usd, 2),
        total_fees_thb=round((buy_fees_usd + sell_fees_usd) * usd_thb_rate, 2),
        total_profit_usd=round(total_profit_usd, 2),
        total_profit_thb=round(total_profit_thb, 2),
        cumulative_return_peak_usd_pct=round(cum_peak_usd_pct, 2),
        cumulative_return_peak_thb_pct=round(cum_peak_thb_pct, 2),
        cumulative_return_net_usd_pct=round(cum_net_usd_pct, 2),
        cumulative_return_net_thb_pct=round(cum_net_thb_pct, 2),
        xirr_pct=round(xirr_pct, 2),
        closed_winners_count=wins,
        closed_positions_count=len(realized_list),
        win_rate_pct=round(win_rate_pct, 1),
        realized_by_ticker=realized_list,
        updated_at=utc_now_iso(),
    )

    if persist:
        db.save_lifetime_performance(perf.model_dump())

    return perf
