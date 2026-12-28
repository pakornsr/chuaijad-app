"""Dime!-aware Smart Portfolio Rebalancing & Order Ticket Engine."""

from __future__ import annotations

import uuid
from typing import Literal

from backend.config import (
    DIME_MIN_ORDER_THB,
    DIME_SEC_FEE_RATE,
    DIME_SMART_COMM_LARGE_THRESHOLD_USD,
    DIME_SMART_COMM_PER_SHARE_USD,
    DIME_SMART_COMM_RATE,
    DIME_TAF_MAX_USD,
    DIME_TAF_MIN_USD,
    DIME_TAF_PER_SHARE_USD,
    DIME_VAT_RATE,
)
from backend.database import PortfolioDB, utc_now_iso
from backend.engine.market_data import MarketDataService
from backend.engine.performance import compute_lifetime_performance
from backend.engine.scoring import compute_target_weights, score_stock
from backend.models import (
    EnrichedHolding,
    OrderTicket,
    PortfolioConnectionStatus,
    PortfolioSnapshot,
    RebalancePlan,
    RebalanceRequest,
    RotationCandidate,
    StockScoreCard,
    StrategySettings,
)


def calculate_dime_fees(
    action: Literal["BUY", "SELL"],
    amount_usd: float,
    shares: float,
    usd_thb_rate: float,
    used_free_trade: bool,
    settings: StrategySettings,
    needs_fx_conversion: bool = False,
) -> dict[str, float]:
    """Calculates realistic Dime! (KKP) US stock trading fees in USD & THB."""
    # Base Smart Commission
    if amount_usd >= DIME_SMART_COMM_LARGE_THRESHOLD_USD:
        raw_comm_usd = min(
            amount_usd * DIME_SMART_COMM_RATE,
            max(0.0, shares) * DIME_SMART_COMM_PER_SHARE_USD,
        )
    else:
        raw_comm_usd = amount_usd * DIME_SMART_COMM_RATE

    if settings.include_vat_on_commission:
        raw_comm_usd *= 1.0 + DIME_VAT_RATE

    potential_comm_thb = raw_comm_usd * usd_thb_rate
    comm_usd = 0.0 if used_free_trade else raw_comm_usd
    comm_thb = comm_usd * usd_thb_rate
    fee_saved_thb = potential_comm_thb if used_free_trade else 0.0

    # US Regulatory Fees (applies to SELL orders only — per KKP Dime! 2026 schedule)
    if action == "SELL":
        sec_fee = amount_usd * DIME_SEC_FEE_RATE
        taf_fee = min(
            DIME_TAF_MAX_USD,
            max(DIME_TAF_MIN_USD, max(0.0, shares) * DIME_TAF_PER_SHARE_USD),
        )
        reg_fee_usd = sec_fee + taf_fee
    else:
        reg_fee_usd = 0.0
    reg_fee_thb = reg_fee_usd * usd_thb_rate

    # FX spread estimate when buying from THB wallet (buying from FCD USD avoids FX conversion)
    fx_spread_thb = (
        amount_usd * usd_thb_rate * settings.fx_spread_pct
        if (action == "BUY" and needs_fx_conversion)
        else 0.0
    )

    total_cost_thb = comm_thb + reg_fee_thb + fx_spread_thb
    return {
        "commission_usd": round(comm_usd, 4),
        "commission_thb": round(comm_thb, 2),
        "regulatory_fee_usd": round(reg_fee_usd, 4),
        "regulatory_fee_thb": round(reg_fee_thb, 2),
        "fx_spread_thb": round(fx_spread_thb, 2),
        "total_cost_thb": round(total_cost_thb, 2),
        "fee_saved_thb": round(fee_saved_thb, 2),
    }


def build_portfolio_snapshot(
    db: PortfolioDB,
    market_data: MarketDataService,
    force_refresh: bool = False,
    settings_override: StrategySettings | None = None,
) -> tuple[PortfolioSnapshot, dict[str, StockScoreCard]]:
    """Builds complete live/cached portfolio analytics, dynamic targets, drift, and rotation ideas."""
    settings = settings_override or db.get_settings()
    cash = db.get_cash()
    raw_holdings = db.list_holdings()
    universe_rows = db.list_universe(enabled_only=True)

    usd_thb_rate, fx_source = market_data.get_usd_thb_rate(force_refresh=force_refresh)

    held_tickers = [h["ticker"] for h in raw_holdings]
    uni_tickers = [u["ticker"] for u in universe_rows]
    all_tickers = sorted(set(held_tickers + uni_tickers))

    fundamentals_map = market_data.get_batch_fundamentals(all_tickers, force_refresh=force_refresh)
    all_scorecards: dict[str, StockScoreCard] = {
        t: score_stock(f, settings) for t, f in fundamentals_map.items()
    }

    held_cards = [all_scorecards[t] for t in held_tickers if t in all_scorecards]
    target_weights, eff_cash_pct = compute_target_weights(held_cards, settings)

    # Portfolio totals
    total_equity_usd = 0.0
    total_cost_basis_usd = 0.0
    total_cost_basis_thb = 0.0
    mv_by_ticker: dict[str, float] = {}

    for h in raw_holdings:
        t = h["ticker"]
        price = all_scorecards[t].price_usd
        mv_usd = float(h["shares"]) * price
        cb_usd = float(h["shares"]) * float(h["avg_cost_usd"])
        cb_thb = cb_usd * float(h["avg_fx_rate"])
        mv_by_ticker[t] = mv_usd
        total_equity_usd += mv_usd
        total_cost_basis_usd += cb_usd
        total_cost_basis_thb += cb_thb

    total_cash_usd = cash.usd_fcd_balance + (cash.thb_balance / usd_thb_rate)
    total_cash_thb = cash.thb_balance + (cash.usd_fcd_balance * usd_thb_rate)
    total_portfolio_usd = total_equity_usd + total_cash_usd
    total_portfolio_thb = total_portfolio_usd * usd_thb_rate
    total_equity_thb = total_equity_usd * usd_thb_rate

    enriched: list[EnrichedHolding] = []
    sector_exposure: dict[str, dict[str, float]] = {}

    w_growth = 0.0
    w_value = 0.0
    w_quality = 0.0
    w_comp = 0.0
    max_abs_drift = 0.0
    total_abs_drift = 0.0
    breakdown_tickers: list[str] = []
    overheated_tickers: list[str] = []

    for h in raw_holdings:
        t = h["ticker"]
        sc = all_scorecards[t]
        shares = float(h["shares"])
        avg_cost = float(h["avg_cost_usd"])
        avg_fx = float(h["avg_fx_rate"])
        mv_usd = mv_by_ticker[t]
        mv_thb = mv_usd * usd_thb_rate
        cb_usd = shares * avg_cost
        cb_thb = cb_usd * avg_fx
        pnl_usd = mv_usd - cb_usd
        pnl_thb = mv_thb - cb_thb
        pnl_pct = (pnl_usd / cb_usd * 100.0) if cb_usd > 0 else 0.0

        cur_w = (mv_usd / total_portfolio_usd * 100.0) if total_portfolio_usd > 0 else 0.0
        tgt_w = target_weights.get(t, 0.0)
        drift = cur_w - tgt_w

        max_abs_drift = max(max_abs_drift, abs(drift))
        total_abs_drift += abs(drift)

        eq_share = (mv_usd / total_equity_usd) if total_equity_usd > 0 else 0.0
        w_growth += eq_share * sc.growth_score
        w_value += eq_share * sc.value_score
        w_quality += eq_share * sc.quality_score
        w_comp += eq_share * sc.composite_score

        if sc.fundamental_breakdown:
            breakdown_tickers.append(t)
        if sc.valuation_regime == "OVERHEATED" and drift > 1.5:
            overheated_tickers.append(t)

        sec_entry = sector_exposure.setdefault(sc.sector, {"current_pct": 0.0, "target_pct": 0.0})
        sec_entry["current_pct"] = round(sec_entry["current_pct"] + cur_w, 2)
        sec_entry["target_pct"] = round(sec_entry["target_pct"] + tgt_w, 2)

        enriched.append(
            EnrichedHolding(
                ticker=t,
                name=sc.name,
                sector=sc.sector,
                shares=round(shares, 6),
                avg_cost_usd=round(avg_cost, 4),
                avg_fx_rate=round(avg_fx, 4),
                price_usd=sc.price_usd,
                market_value_usd=round(mv_usd, 2),
                market_value_thb=round(mv_thb, 2),
                cost_basis_usd=round(cb_usd, 2),
                cost_basis_thb=round(cb_thb, 2),
                unrealized_pnl_usd=round(pnl_usd, 2),
                unrealized_pnl_thb=round(pnl_thb, 2),
                unrealized_pnl_pct=round(pnl_pct, 2),
                current_weight_pct=round(cur_w, 2),
                target_weight_pct=round(tgt_w, 2),
                drift_pct=round(drift, 2),
                scorecard=sc,
                notes=str(h.get("notes", "")),
            )
        )

    enriched.sort(key=lambda x: x.market_value_usd, reverse=True)

    current_cash_pct = (
        (total_cash_usd / total_portfolio_usd * 100.0) if total_portfolio_usd > 0 else 100.0
    )

    # Identify top Watchlist Rotation Candidates vs weakest holding
    rotation_candidates: list[RotationCandidate] = []
    if enriched:
        weakest = min(enriched, key=lambda x: x.scorecard.composite_score)
        watchlist_cards = [
            sc
            for t, sc in all_scorecards.items()
            if t not in set(held_tickers)
            and not sc.fundamental_breakdown
            and sc.action_signal in ("STRONG_BUY", "ACCUMULATE")
        ]
        watchlist_cards.sort(key=lambda c: c.composite_score, reverse=True)
        for cand in watchlist_cards[:4]:
            adv = round(cand.composite_score - weakest.scorecard.composite_score, 1)
            if adv >= 6.0:
                rotation_candidates.append(
                    RotationCandidate(
                        buy_ticker=cand.ticker,
                        buy_name=cand.name,
                        buy_composite_score=cand.composite_score,
                        buy_value_score=cand.value_score,
                        buy_growth_score=cand.growth_score,
                        buy_margin_of_safety_pct=cand.margin_of_safety_pct,
                        replace_ticker=weakest.ticker,
                        replace_composite_score=weakest.scorecard.composite_score,
                        score_advantage=adv,
                        reason=(
                            f"{cand.ticker} scores +{adv:.1f} pts higher than {weakest.ticker} "
                            f"(Value {cand.value_score:.0f}, Growth {cand.growth_score:.0f}, "
                            f"PEG {cand.computed_peg or 0:.2f}, MoS {cand.margin_of_safety_pct:+.1f}%)"
                        ),
                    )
                )

    # Rebalance trigger status
    reasons: list[str] = []
    if breakdown_tickers:
        reasons.append(f"Fundamental breakdown alert on {', '.join(breakdown_tickers)}")
    if max_abs_drift >= settings.drift_threshold_pct:
        reasons.append(
            f"Max drift {max_abs_drift:.1f}% exceeds ±{settings.drift_threshold_pct:.1f}% guardrail"
        )
    if overheated_tickers:
        reasons.append(f"Overheated valuation trim zone on {', '.join(overheated_tickers)}")
    if current_cash_pct > eff_cash_pct + 4.0 and total_cash_thb >= settings.min_order_thb:
        reasons.append(
            f"Idle cash ({current_cash_pct:.1f}%) exceeds target buffer ({eff_cash_pct:.1f}%)"
        )

    rebalance_recommended = len(reasons) > 0
    rebalance_reason = "; ".join(reasons) if reasons else "Portfolio is cleanly aligned within guardrails."

    sources = {all_scorecards[t].data_source for t in held_tickers if t in all_scorecards}
    if not sources:
        src_summary = "offline_snapshot"
    elif sources == {"live_yfinance"}:
        src_summary = "live_yfinance"
    elif "live_yfinance" in sources or "cached_yfinance" in sources:
        src_summary = "cached_yfinance"
    else:
        src_summary = "offline_snapshot"

    total_pnl_usd = total_equity_usd - total_cost_basis_usd
    total_pnl_thb = total_equity_thb - total_cost_basis_thb
    total_pnl_pct = (total_pnl_usd / total_cost_basis_usd * 100.0) if total_cost_basis_usd > 0 else 0.0

    conn_meta = PortfolioConnectionStatus(**db.get_dime_connection(include_secrets=False))
    lifetime_perf = compute_lifetime_performance(
        db=db,
        holdings=enriched,
        usd_thb_rate=usd_thb_rate,
        cash_usd_total=total_cash_usd,
        persist=True,
    )

    snapshot = PortfolioSnapshot(
        as_of=utc_now_iso(),
        connection=conn_meta,
        lifetime=lifetime_perf,
        usd_thb_rate=round(usd_thb_rate, 4),
        fx_source=fx_source,
        data_source_summary=src_summary,
        total_equity_usd=round(total_equity_usd, 2),
        total_equity_thb=round(total_equity_thb, 2),
        cash_thb=round(cash.thb_balance, 2),
        cash_usd_fcd=round(cash.usd_fcd_balance, 2),
        total_cash_usd=round(total_cash_usd, 2),
        total_cash_thb=round(total_cash_thb, 2),
        total_portfolio_usd=round(total_portfolio_usd, 2),
        total_portfolio_thb=round(total_portfolio_thb, 2),
        total_cost_basis_usd=round(total_cost_basis_usd, 2),
        total_cost_basis_thb=round(total_cost_basis_thb, 2),
        total_unrealized_pnl_usd=round(total_pnl_usd, 2),
        total_unrealized_pnl_thb=round(total_pnl_thb, 2),
        total_unrealized_pnl_pct=round(total_pnl_pct, 2),
        current_cash_pct=round(current_cash_pct, 2),
        effective_target_cash_pct=round(eff_cash_pct, 2),
        weighted_growth_score=round(w_growth, 1),
        weighted_value_score=round(w_value, 1),
        weighted_quality_score=round(w_quality, 1),
        weighted_composite_score=round(w_comp, 1),
        max_abs_drift_pct=round(max_abs_drift, 2),
        total_abs_drift_pct=round(total_abs_drift, 2),
        rebalance_recommended=rebalance_recommended,
        rebalance_reason=rebalance_reason,
        sector_exposure=sector_exposure,
        holdings=enriched,
        rotation_candidates=rotation_candidates,
        settings=settings,
    )
    return snapshot, all_scorecards


def generate_rebalance_plan(
    snapshot: PortfolioSnapshot,
    request: RebalanceRequest,
    all_scorecards: dict[str, StockScoreCard],
) -> RebalancePlan:
    """Generates a Dime!-optimized rebalance plan with exact THB/USD fractional order tickets."""
    settings = snapshot.settings.model_copy(deep=True)

    # Apply per-simulation weight overrides if provided
    if (
        request.override_growth_weight is not None
        or request.override_value_weight is not None
        or request.override_quality_weight is not None
    ):
        g = (
            request.override_growth_weight
            if request.override_growth_weight is not None
            else settings.growth_weight
        )
        v = (
            request.override_value_weight
            if request.override_value_weight is not None
            else settings.value_weight
        )
        q = (
            request.override_quality_weight
            if request.override_quality_weight is not None
            else settings.quality_weight
        )
        tot = max(1e-6, g + v + q)
        settings.growth_weight = g / tot
        settings.value_weight = v / tot
        settings.quality_weight = q / tot

    fx = snapshot.usd_thb_rate
    min_order_thb = max(DIME_MIN_ORDER_THB, settings.min_order_thb)
    min_order_usd = min_order_thb / fx
    free_trades = (
        request.free_trades_available
        if request.free_trades_available is not None
        else settings.free_trades_remaining
    )

    # Build working universe: existing holdings + optional user-selected rotation adds
    held_map: dict[str, EnrichedHolding] = {h.ticker: h for h in snapshot.holdings}
    working_tickers = list(held_map.keys())
    if request.allow_rotation_adds:
        for rt in request.rotation_tickers:
            t_up = rt.strip().upper()
            if t_up and t_up not in held_map and t_up in all_scorecards:
                working_tickers.append(t_up)

    # Re-evaluate targets cleanly across working_tickers (including any overridden weights)
    working_cards: list[StockScoreCard] = []
    for t in working_tickers:
        if t in held_map and (
            request.override_growth_weight is None
            and request.override_value_weight is None
            and request.override_quality_weight is None
        ):
            working_cards.append(held_map[t].scorecard)
        else:
            # Re-score using existing scorecard metrics with updated composite weighting
            base_sc = all_scorecards[t]
            comp = round(
                settings.growth_weight * base_sc.growth_score
                + settings.value_weight * base_sc.value_score
                + settings.quality_weight * base_sc.quality_score,
                1,
            )
            sc_copy = base_sc.model_copy(update={"composite_score": comp})
            working_cards.append(sc_copy)

    target_w_pct, eff_cash_pct = compute_target_weights(working_cards, settings)
    cards_by_ticker = {c.ticker: c for c in working_cards}

    # Total post-deposit portfolio capital
    new_deposit_usd = request.new_deposit_thb / fx
    total_post_usd = snapshot.total_portfolio_usd + new_deposit_usd

    if total_post_usd <= 0 or not working_cards:
        return RebalancePlan(
            plan_id=f"dime-{uuid.uuid4().hex[:8]}",
            created_at=utc_now_iso(),
            mode=request.mode,
            usd_thb_rate=fx,
            new_deposit_thb=round(request.new_deposit_thb, 2),
            deployable_cash_thb=round(request.new_deposit_thb, 2),
            total_sell_usd=0.0,
            total_sell_thb=0.0,
            total_buy_usd=0.0,
            total_buy_thb=0.0,
            net_cash_used_thb=0.0,
            post_trade_cash_thb=round(snapshot.total_cash_thb + request.new_deposit_thb, 2),
            post_trade_cash_pct=100.0,
            drift_before_l1_pct=0.0,
            drift_after_l1_pct=0.0,
            drift_reduction_pct=0.0,
            free_trades_used=0,
            total_commission_thb=0.0,
            total_reg_fees_thb=0.0,
            total_fx_spread_thb=0.0,
            total_fees_thb=0.0,
            fee_drag_bps=0.0,
            total_fee_saved_by_free_trades_thb=0.0,
            tickets=[],
            summary_notes=["Add at least one US growth stock holding or rotation ticker to generate Dime! orders."],
        )

    cur_val_usd: dict[str, float] = {
        t: (held_map[t].market_value_usd if t in held_map else 0.0) for t in working_tickers
    }
    tgt_val_usd: dict[str, float] = {
        t: total_post_usd * (target_w_pct.get(t, 0.0) / 100.0) for t in working_tickers
    }

    drift_before_l1 = sum(
        abs((cur_val_usd[t] / total_post_usd * 100.0) - target_w_pct.get(t, 0.0))
        for t in working_tickers
    )

    # ---------------- Step 1: Determine SELL candidates ----------------
    planned_sells_usd: dict[str, tuple[float, Literal["CRITICAL_EXIT", "HIGH", "MEDIUM"], str]] = {}

    for t in working_tickers:
        mv = cur_val_usd[t]
        if mv <= 0:
            continue
        sc = cards_by_ticker[t]
        cur_w = mv / total_post_usd * 100.0
        tgt_w = target_w_pct.get(t, 0.0)
        overweight_pct = cur_w - tgt_w
        excess_usd = mv - tgt_val_usd[t]

        if sc.fundamental_breakdown:
            # Mandatory exit regardless of mode (capital preservation)
            planned_sells_usd[t] = (
                mv,
                "CRITICAL_EXIT",
                f"Fundamental breakdown triggered ({'; '.join(sc.breakdown_reasons[:2])})",
            )
            continue

        if request.mode == "cash_flow_only":
            continue

        if request.mode == "full_precision":
            if excess_usd >= min_order_usd:
                planned_sells_usd[t] = (
                    excess_usd,
                    "HIGH" if overweight_pct >= settings.drift_threshold_pct else "MEDIUM",
                    f"Precision rebalance trim ({overweight_pct:+.1f}% vs {tgt_w:.1f}% target; Val {sc.value_score:.0f}, Grw {sc.growth_score:.0f})",
                )
        else:
            # smart_hybrid: trim only on guardrail breach, concentration cap, or overheated valuation
            hit_drift = overweight_pct >= settings.drift_threshold_pct
            hit_cap = cur_w > settings.max_position_weight_pct + 0.5
            hit_overheated = sc.valuation_regime == "OVERHEATED" and overweight_pct >= 2.0

            if (hit_drift or hit_cap or hit_overheated) and excess_usd >= min_order_usd:
                reasons = []
                if hit_cap:
                    reasons.append(f"exceeds {settings.max_position_weight_pct:.0f}% stock cap")
                if hit_overheated:
                    reasons.append(f"overheated valuation (Val {sc.value_score:.0f}, PEG {sc.computed_peg or 0:.2f})")
                if hit_drift:
                    reasons.append(f"drift {overweight_pct:+.1f}% > +{settings.drift_threshold_pct:.1f}% band")
                planned_sells_usd[t] = (
                    excess_usd,
                    "HIGH",
                    "Smart trim: " + "; ".join(reasons),
                )

    total_sell_usd = sum(item[0] for item in planned_sells_usd.values())

    # ---------------- Step 2: Calculate Deployable Cash Budget ----------------
    target_cash_usd = total_post_usd * (eff_cash_pct / 100.0)
    existing_cash_usd = snapshot.total_cash_usd if request.use_existing_cash else 0.0
    available_cash_usd = existing_cash_usd + new_deposit_usd + total_sell_usd

    if request.mode == "cash_flow_only":
        # Always deploy at least the new deposit (plus any excess above target cash buffer)
        excess_existing = max(0.0, existing_cash_usd - target_cash_usd)
        deployable_buy_usd = new_deposit_usd + excess_existing + total_sell_usd
    else:
        deployable_buy_usd = max(0.0, available_cash_usd - target_cash_usd)

    # ---------------- Step 3: Allocate Buys to Underweight Value+Growth Picks ----------------
    deficits: dict[str, float] = {}
    skipped_negative_mos: list[tuple[str, float, float]] = []
    for t in working_tickers:
        if t in planned_sells_usd:
            continue
        sc = cards_by_ticker[t]
        if sc.fundamental_breakdown:
            continue
        deficit = tgt_val_usd[t] - cur_val_usd[t]
        if deficit > 1.0:
            # Strict Value + Growth Guardrail: do not issue new BUY tickets when price > Fair Value (MoS < 0%)
            if sc.margin_of_safety_pct < 0.0:
                if deficit >= min_order_usd:
                    gap_pct = target_w_pct.get(t, 0.0) - (cur_val_usd[t] / total_post_usd * 100.0)
                    skipped_negative_mos.append((t, sc.margin_of_safety_pct, gap_pct))
                continue
            deficits[t] = deficit

    planned_buys_usd: dict[str, tuple[float, Literal["HIGH", "MEDIUM", "DCA"], str]] = {}

    if deployable_buy_usd >= min_order_usd and deficits:
        total_deficit = sum(deficits.values())
        if deployable_buy_usd >= total_deficit:
            # Enough cash to fill all deficits cleanly
            for t, d_usd in deficits.items():
                if d_usd >= min_order_usd:
                    sc = cards_by_ticker[t]
                    planned_buys_usd[t] = (
                        d_usd,
                        "HIGH" if sc.action_signal in ("STRONG_BUY", "ACCUMULATE") else "MEDIUM",
                        _buy_reason(t, sc, cur_val_usd[t], total_post_usd, target_w_pct[t]),
                    )
        else:
            # Prioritize highest-conviction underweight gaps (score-weighted water-fill)
            weighted_scores = {
                t: d_usd * (0.65 + (cards_by_ticker[t].composite_score / 100.0) * 0.70)
                for t, d_usd in deficits.items()
            }
            w_sum = sum(weighted_scores.values())
            raw_alloc = {
                t: min(deficits[t], deployable_buy_usd * (ws / w_sum))
                for t, ws in weighted_scores.items()
            }

            # Prune below Dime! min_order_thb and redistribute to top underweight picks
            kept = {t: amt for t, amt in raw_alloc.items() if amt >= min_order_usd}
            dropped_cash = deployable_buy_usd - sum(kept.values())

            if not kept:
                # Single concentrated buy into highest-priority underweight ticker
                best_t = max(weighted_scores, key=lambda k: weighted_scores[k])
                kept[best_t] = min(deployable_buy_usd, max(deficits[best_t], min_order_usd))
            elif dropped_cash > 1.0:
                # Reallocate residual across kept tickers up to their deficit
                for t in sorted(kept, key=lambda k: weighted_scores[k], reverse=True):
                    room = max(0.0, deficits[t] - kept[t])
                    add = min(room, dropped_cash)
                    kept[t] += add
                    dropped_cash -= add
                    if dropped_cash <= 0.5:
                        break
                # If still tiny residual in cash_flow_only, top up #1 GARP pick slightly
                if dropped_cash >= min_order_usd * 0.25 and request.mode == "cash_flow_only":
                    top_t = max(kept, key=lambda k: cards_by_ticker[k].composite_score)
                    kept[top_t] += dropped_cash

            for t, amt in kept.items():
                sc = cards_by_ticker[t]
                prio: Literal["HIGH", "MEDIUM", "DCA"] = (
                    "DCA"
                    if request.mode == "cash_flow_only"
                    else ("HIGH" if sc.action_signal in ("STRONG_BUY", "ACCUMULATE") else "MEDIUM")
                )
                planned_buys_usd[t] = (
                    amt,
                    prio,
                    _buy_reason(t, sc, cur_val_usd[t], total_post_usd, target_w_pct[t]),
                )

    # ---------------- Step 4: Optimal Dime! Free-Trade Assignment ----------------
    # Assign limited monthly free trades to the LARGEST dollar-value trades to maximize THB savings
    all_raw_orders: list[dict] = []
    for t, (amt_usd, prio, reason) in planned_sells_usd.items():
        all_raw_orders.append(
            {"action": "SELL", "ticker": t, "amount_usd": amt_usd, "priority": prio, "reason": reason}
        )
    for t, (amt_usd, prio, reason) in planned_buys_usd.items():
        all_raw_orders.append(
            {"action": "BUY", "ticker": t, "amount_usd": amt_usd, "priority": prio, "reason": reason}
        )

    # Rank by trade size descending for free-trade slot assignment
    ranked_indices = sorted(
        range(len(all_raw_orders)),
        key=lambda i: all_raw_orders[i]["amount_usd"],
        reverse=True,
    )
    free_trade_indices = set(ranked_indices[: max(0, free_trades)])

    # Track USD FCD pool (existing FCD + sell proceeds) to determine which BUYs require THB->USD FX
    usd_fcd_pool = (snapshot.cash_usd_fcd if request.use_existing_cash else 0.0) + total_sell_usd

    # Build ordered execution tickets: SELLs first (frees USD liquidity), then BUYs
    ordered_indices = sorted(
        range(len(all_raw_orders)),
        key=lambda i: (
            0 if all_raw_orders[i]["action"] == "SELL" else 1,
            -all_raw_orders[i]["amount_usd"],
        ),
    )

    tickets: list[OrderTicket] = []
    post_val_usd = dict(cur_val_usd)
    total_buy_usd = 0.0
    total_comm_thb = 0.0
    total_reg_thb = 0.0
    total_fx_thb = 0.0
    total_saved_thb = 0.0
    free_used = 0

    for step_num, idx in enumerate(ordered_indices, start=1):
        order = all_raw_orders[idx]
        action: Literal["SELL", "BUY"] = order["action"]
        t = order["ticker"]
        amt_usd = round(float(order["amount_usd"]), 2)
        amt_thb = round(amt_usd * fx, 2)
        sc = cards_by_ticker[t]
        shares = round(amt_usd / max(0.01, sc.price_usd), 6)
        used_free = idx in free_trade_indices
        if used_free:
            free_used += 1

        needs_fx = False
        if action == "BUY":
            if usd_fcd_pool >= amt_usd:
                usd_fcd_pool -= amt_usd
            else:
                needs_fx = True
                usd_fcd_pool = 0.0
            total_buy_usd += amt_usd
            post_val_usd[t] = post_val_usd.get(t, 0.0) + amt_usd
        else:
            post_val_usd[t] = max(0.0, post_val_usd.get(t, 0.0) - amt_usd)

        fees = calculate_dime_fees(
            action=action,
            amount_usd=amt_usd,
            shares=shares,
            usd_thb_rate=fx,
            used_free_trade=used_free,
            settings=settings,
            needs_fx_conversion=needs_fx,
        )
        total_comm_thb += fees["commission_thb"]
        total_reg_thb += fees["regulatory_fee_thb"]
        total_fx_thb += fees["fx_spread_thb"]
        total_saved_thb += fees["fee_saved_thb"]

        cur_w = cur_val_usd[t] / total_post_usd * 100.0
        tgt_w = target_w_pct.get(t, 0.0)
        post_w = post_val_usd[t] / total_post_usd * 100.0

        free_tag = " [Use Free Trade]" if used_free else ""
        if action == "SELL":
            instr = (
                f"In Dime! → {t} → Sell ${amt_usd:,.2f} (~{shares:.4f} sh / ฿{amt_thb:,.0f}){free_tag}"
            )
        else:
            src_note = "from USD FCD" if not needs_fx else "from THB wallet"
            instr = (
                f"In Dime! → {t} → Buy ฿{amt_thb:,.0f} (~${amt_usd:,.2f} / {shares:.4f} sh, {src_note}){free_tag}"
            )

        tickets.append(
            OrderTicket(
                step=step_num,
                action=action,
                ticker=t,
                name=sc.name,
                sector=sc.sector,
                price_usd=sc.price_usd,
                amount_usd=amt_usd,
                amount_thb=amt_thb,
                estimated_shares=shares,
                current_weight_pct=round(cur_w, 2),
                target_weight_pct=round(tgt_w, 2),
                post_trade_weight_pct=round(post_w, 2),
                drift_before_pct=round(cur_w - tgt_w, 2),
                used_free_trade=used_free,
                commission_usd=fees["commission_usd"],
                commission_thb=fees["commission_thb"],
                regulatory_fee_usd=fees["regulatory_fee_usd"],
                fx_spread_thb=fees["fx_spread_thb"],
                total_cost_thb=fees["total_cost_thb"],
                fee_saved_thb=fees["fee_saved_thb"],
                priority=order["priority"],
                reason=order["reason"],
                dime_instruction=instr,
            )
        )

    drift_after_l1 = sum(
        abs((post_val_usd[t] / total_post_usd * 100.0) - target_w_pct.get(t, 0.0))
        for t in working_tickers
    )
    drift_reduction = (
        ((drift_before_l1 - drift_after_l1) / drift_before_l1 * 100.0)
        if drift_before_l1 > 0.01
        else 0.0
    )

    total_fees_thb = total_comm_thb + total_reg_thb + total_fx_thb
    total_traded_thb = (total_sell_usd + total_buy_usd) * fx
    fee_drag_bps = (total_fees_thb / total_traded_thb * 10000.0) if total_traded_thb > 0 else 0.0

    net_cash_used_usd = total_buy_usd - total_sell_usd
    post_cash_usd = max(
        0.0, snapshot.total_cash_usd + new_deposit_usd - net_cash_used_usd - (total_fees_thb / fx)
    )
    post_cash_thb = post_cash_usd * fx
    post_cash_pct = (post_cash_usd / total_post_usd * 100.0) if total_post_usd > 0 else 0.0

    notes: list[str] = []
    if skipped_negative_mos:
        skipped_str = ", ".join(
            f"{tk} (MoS {mos:+.1f}%)" for tk, mos, _ in sorted(skipped_negative_mos, key=lambda x: x[1])
        )
        notes.append(
            f"Value Guardrail: งดซื้อเพิ่มหุ้นที่ราคาสูงกว่า 3-Model Fair Value (MoS < 0%) ได้แก่ {skipped_str} — โยกงบไปลงหุ้นที่ MoS เป็นบวกหรือพักเป็นเงินสดรอจังหวะย่อตัว (หรือเลือกหุ้น Watchlist ด้านบนมาเสริมพอร์ต)"
        )
    if not tickets:
        if skipped_negative_mos:
            notes.append(
                f"ไม่มีคำสั่งซื้อรอบนี้เนื่องจากหุ้นที่สัดส่วนต่ำมี MoS ติดลบทั้งหมด เงินสดคงเหลือ ฿{post_cash_thb:,.0f} ({post_cash_pct:.1f}%) ถูกพักไว้รอจังหวะราคาต่ำกว่า Fair Value"
            )
        else:
            notes.append(
                f"No trades needed right now — all holdings are within ±{settings.drift_threshold_pct:.1f}% bands or below the ฿{min_order_thb:,.0f} minimum order."
            )
    else:
        if total_sell_usd > 0:
            notes.append(
                f"Execute SELL ticket(s) first so ${total_sell_usd:,.2f} settles into your Dime! USD buying power before placing BUY tickets."
            )
        if free_used > 0:
            notes.append(
                f"Auto-assigned {free_used} Dime! Free Trade(s) to your largest order(s), saving ฿{total_saved_thb:,.2f} in commission."
            )
        notes.append(
            f"Total portfolio L1 drift drops from {drift_before_l1:.1f}% → {drift_after_l1:.1f}% ({drift_reduction:.0f}% tighter) at {fee_drag_bps:.1f} bps all-in cost."
        )
        if skipped_negative_mos and post_cash_pct > eff_cash_pct + 2.0:
            notes.append(
                f"Dry Powder Cash เพิ่มเป็น ฿{post_cash_thb:,.0f} ({post_cash_pct:.1f}%) เพราะไม่ฝืนไล่ซื้อหุ้นที่ MoS ติดลบ สามารถถือรอจังหวะย่อตัวหรือติ๊กเลือกหุ้น Watchlist ที่ MoS บวกด้านบนได้"
            )
        if request.mode == "cash_flow_only" and total_sell_usd == 0:
            notes.append("Zero-sell DCA mode preserved: no taxable capital gains or sell commissions triggered.")

    return RebalancePlan(
        plan_id=f"dime-{uuid.uuid4().hex[:8]}",
        created_at=utc_now_iso(),
        mode=request.mode,
        usd_thb_rate=round(fx, 4),
        new_deposit_thb=round(request.new_deposit_thb, 2),
        deployable_cash_thb=round(deployable_buy_usd * fx, 2),
        total_sell_usd=round(total_sell_usd, 2),
        total_sell_thb=round(total_sell_usd * fx, 2),
        total_buy_usd=round(total_buy_usd, 2),
        total_buy_thb=round(total_buy_usd * fx, 2),
        net_cash_used_thb=round(net_cash_used_usd * fx, 2),
        post_trade_cash_thb=round(post_cash_thb, 2),
        post_trade_cash_pct=round(post_cash_pct, 2),
        drift_before_l1_pct=round(drift_before_l1, 2),
        drift_after_l1_pct=round(drift_after_l1, 2),
        drift_reduction_pct=round(drift_reduction, 1),
        free_trades_used=free_used,
        total_commission_thb=round(total_comm_thb, 2),
        total_reg_fees_thb=round(total_reg_thb, 2),
        total_fx_spread_thb=round(total_fx_thb, 2),
        total_fees_thb=round(total_fees_thb, 2),
        fee_drag_bps=round(fee_drag_bps, 1),
        total_fee_saved_by_free_trades_thb=round(total_saved_thb, 2),
        tickets=tickets,
        summary_notes=notes,
        status="DRAFT",
    )


def _buy_reason(
    ticker: str,
    sc: StockScoreCard,
    cur_usd: float,
    total_post_usd: float,
    tgt_w_pct: float,
) -> str:
    cur_w = (cur_usd / total_post_usd * 100.0) if total_post_usd > 0 else 0.0
    gap = tgt_w_pct - cur_w
    peg_str = f"PEG {sc.computed_peg:.2f}" if sc.computed_peg else "GARP"
    return (
        f"Underweight -{gap:.1f}% vs {tgt_w_pct:.1f}% target | "
        f"{sc.valuation_regime.replace('_', ' ')} ({peg_str}, Rev +{sc.revenue_growth_pct:.0f}%, MoS {sc.margin_of_safety_pct:+.0f}%)"
    )
