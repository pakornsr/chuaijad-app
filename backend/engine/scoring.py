"""Value + Growth ("GARP+") quantitative scoring & dynamic target weight engine."""

from __future__ import annotations

from typing import Iterable

from backend.models import (
    ActionSignal,
    StockFundamentals,
    StockScoreCard,
    StrategySettings,
    ValuationRegime,
)


def _clamp(val: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, val))


def _piecewise(val: float, points: list[tuple[float, float]]) -> float:
    """Smooth piecewise-linear scoring interpolation across sorted (x, y) anchor points."""
    if val <= points[0][0]:
        return points[0][1]
    if val >= points[-1][0]:
        return points[-1][1]
    for (x0, y0), (x1, y1) in zip(points, points[1:]):
        if x0 <= val <= x1:
            if x1 == x0:
                return y1
            ratio = (val - x0) / (x1 - x0)
            return y0 + ratio * (y1 - y0)
    return points[-1][1]


_SECTOR_PE_CAPS: dict[str, tuple[float, float]] = {
    # (base_pe, max_justified_pe)
    "Utilities": (11.0, 20.0),
    "Energy": (10.0, 20.0),
    "Financials": (11.0, 26.0),
    "Consumer Staples": (13.0, 26.0),
    "Industrials": (12.0, 26.0),
    "Healthcare": (13.0, 28.0),
    "Consumer Discretionary": (13.0, 29.0),
    "Consumer Cyclical": (13.0, 29.0),
    "Communication Services": (13.0, 27.0),
    "Semiconductors": (12.0, 26.0),
    "Technology": (14.0, 31.0),
}


def estimate_intrinsic_value_usd(f: StockFundamentals) -> dict[str, float | str | None]:
    """Institutional 3-Model Triangulated Fair Value Engine for Value + Growth (GARP) Investing.

    Combines three transparent anchors instead of a single brittle DCF:
      1. Cycle- & Size-Adjusted Owner-Earnings DCF (35% weight) — Value discipline anchor
         - Normalizes cyclical peak earnings (e.g. memory/commodities with fPE < 8 & revG > 60%)
         - Applies mega-cap size-based growth fade (law of large numbers)
         - Uses CAPM Cost of Equity (4.3% Rf + Beta * 5.0% ERP)
      2. Sector-Capped GARP Fair P/E Multiple (35% weight) — Peter Lynch / comps anchor
         - Prices sustainable growth at a disciplined PEG ~1.0x under sector P/E ceilings
      3. Wall Street Analyst 12M Consensus Target (30% weight when available) — Dime! benchmark anchor
    """
    price = max(0.01, f.price_usd)

    # ---- Step 1: Normalized Earnings Base ----
    fwd_eps = f.forward_eps
    if (fwd_eps is None or fwd_eps <= 0) and f.forward_pe and f.forward_pe > 0:
        fwd_eps = price / f.forward_pe
    fcf_ps = f.fcf_per_share
    if fcf_ps is None and f.fcf_yield and f.fcf_yield > 0:
        fcf_ps = price * f.fcf_yield

    # Detect cyclical peak-earnings distortion (e.g. Micron HBM peak: fPE ~3.7x & revG > +60%)
    is_cyclical_peak = bool(
        f.forward_pe
        and f.forward_pe < 8.5
        and (f.revenue_growth_yoy > 0.60 or f.eps_growth_yoy > 0.80)
        and f.sector in ("Semiconductors", "Energy", "Utilities", "Industrials", "Basic Materials")
    )

    if fwd_eps and fwd_eps > 0:
        if fcf_ps and fcf_ps > 0:
            # Blend forward EPS (70%) + bounded FCF/sh (30%) so CapEx dips don't wreck profitable leaders
            capped_fcf = _clamp(fcf_ps, fwd_eps * 0.55, fwd_eps * 1.25)
            base_eps = 0.70 * fwd_eps + 0.30 * capped_fcf
        elif f.operating_margin >= 0.12:
            # Profitable hyperscaler in heavy CapEx cycle (e.g. AMZN/GOOGL)
            base_eps = fwd_eps * 0.90
        else:
            # Negative FCF + thin margin -> apply 25% quality haircut
            base_eps = fwd_eps * 0.75
    elif fcf_ps and fcf_ps > 0:
        base_eps = fcf_ps
    else:
        base_eps = price * 0.025

    notes: list[str] = []
    if is_cyclical_peak and f.forward_pe:
        # Haircut cyclical peak earnings toward mid-cycle earnings power
        cycle_haircut = _clamp(f.forward_pe / 9.5, 0.38, 0.85)
        dcf_eps = base_eps * cycle_haircut
        notes.append(f"Cycle-adjusted peak EPS ({cycle_haircut:.0%})")
    else:
        dcf_eps = base_eps

    # ---- Step 2: Sustainable 5-Year Growth Rate (Size-Faded & Revenue-Gated) ----
    eff_fwd_g = f.forward_eps_growth
    if eff_fwd_g <= 0.02 and f.revenue_growth_yoy >= 0.08 and f.operating_margin >= 0.10:
        if f.peg_ratio and 0.25 <= f.peg_ratio <= 4.0 and f.forward_pe and f.forward_pe > 0:
            eff_fwd_g = _clamp((f.forward_pe / f.peg_ratio) / 100.0, f.revenue_growth_yoy, 0.24)
        else:
            eff_fwd_g = f.revenue_growth_yoy

    # Size-based sustainable 5-year growth cap (law of large numbers)
    if f.market_cap_b >= 1500:
        size_cap_g = 0.17
    elif f.market_cap_b >= 400:
        size_cap_g = 0.20
    else:
        size_cap_g = 0.24

    if is_cyclical_peak:
        size_cap_g = min(size_cap_g, 0.11)
    elif f.revenue_growth_yoy < 0:
        # Shrinking trailing revenue caps optimistic forward projections
        size_cap_g = min(size_cap_g, 0.09)
        notes.append("Rev contraction growth cap")

    raw_g = 0.55 * eff_fwd_g + 0.45 * max(0.0, f.revenue_growth_yoy)
    g_sustainable = _clamp(raw_g, 0.03, size_cap_g)

    # ---- Model 1: CAPM Risk-Adjusted 5-Year DCF ----
    # CAPM Cost of Equity: 4.3% 10Y Treasury + Beta * 5.0% Equity Risk Premium
    eff_beta = _clamp(f.beta, 0.70, 1.95)
    discount_rate = _clamp(0.043 + eff_beta * 0.050, 0.085, 0.142)
    terminal_g = 0.032

    pv_cf = 0.0
    cf = dcf_eps
    for yr in range(1, 6):
        yr_g = g_sustainable * (1.0 if yr <= 2 else (0.85 if yr == 3 else (0.70 if yr == 4 else 0.55)))
        cf *= 1.0 + yr_g
        pv_cf += cf / ((1.0 + discount_rate) ** yr)

    # Terminal value capped at sensible 16x exit multiple
    gordon_mult = (1.0 + terminal_g) / max(0.055, (discount_rate - terminal_g))
    term_mult = min(16.0, gordon_mult)
    pv_term = (cf * term_mult) / ((1.0 + discount_rate) ** 5)
    dcf_value = max(1.0, pv_cf + pv_term)

    # ---- Model 2: Sector-Capped GARP Fair P/E ----
    base_pe, max_pe = _SECTOR_PE_CAPS.get(f.sector, (12.0, 28.0))
    if is_cyclical_peak:
        # Cyclical peak earnings deserve compressed mid-cycle P/E (5.5x - 8.5x on peak EPS)
        justified_pe = _clamp(5.5 + (g_sustainable * 100.0) * 0.15, 5.5, 8.5)
        garp_pe_value = (fwd_eps if (fwd_eps and fwd_eps > 0) else base_eps) * justified_pe
    else:
        if f.sector == "Semiconductors" and f.beta >= 1.8 and f.market_cap_b >= 1000:
            # High-beta mega-cap semis face export/cycle discount vs software
            max_pe = min(max_pe, 20.0)
        quality_bonus = 2.0 if (f.operating_margin >= 0.30 and f.roe >= 0.25) else (0.5 if f.operating_margin >= 0.15 else -2.0)
        debt_penalty = -2.0 if (f.debt_to_equity is not None and f.debt_to_equity > 1.8) else 0.0
        justified_pe = _clamp(
            base_pe + quality_bonus + debt_penalty + (g_sustainable * 100.0) * 0.72,
            10.0,
            max_pe,
        )
        garp_pe_value = base_eps * justified_pe

    # ---- Model 3: Wall Street Consensus Target (Dime! Benchmark) ----
    analyst_tgt = f.analyst_target_mean if (f.analyst_target_mean and f.analyst_target_mean > 0) else None

    if analyst_tgt is not None:
        # Triangulated Value+Growth Blend: 35% DCF + 35% GARP Fair P/E + 30% Wall Street Consensus
        fair_value = 0.35 * dcf_value + 0.35 * garp_pe_value + 0.30 * analyst_tgt
        method_note = "3-Model Blend: 35% DCF · 35% GARP P/E · 30% Wall St. Target"
    else:
        fair_value = 0.50 * dcf_value + 0.50 * garp_pe_value
        method_note = "2-Model Blend: 50% DCF · 50% Sector GARP P/E"

    if notes:
        method_note += " (" + "; ".join(notes) + ")"

    # Sanity bound: prevent pathological >2.2x spikes unless analyst consensus backs it
    upper_sanity = max(price * 2.1, (analyst_tgt * 1.15) if analyst_tgt else price * 2.1)
    fair_value = _clamp(fair_value, 1.0, upper_sanity)

    mos_pct = _clamp(((fair_value - price) / fair_value) * 100.0, -120.0, 75.0)
    analyst_upside = (
        round(((analyst_tgt - price) / price) * 100.0, 1) if analyst_tgt is not None else None
    )

    return {
        "fair_value_usd": round(fair_value, 2),
        "dcf_fair_value_usd": round(dcf_value, 2),
        "garp_pe_fair_value_usd": round(garp_pe_value, 2),
        "analyst_target_usd": round(analyst_tgt, 2) if analyst_tgt is not None else None,
        "analyst_upside_pct": analyst_upside,
        "margin_of_safety_pct": round(mos_pct, 1),
        "g_sustainable_pct": round(g_sustainable * 100.0, 2),
        "valuation_method_note": method_note,
    }


def score_stock(
    f: StockFundamentals, settings: StrategySettings | None = None
) -> StockScoreCard:
    """Computes Growth, Value, Quality, and Composite scores + regime/signals for a US stock."""
    st = settings or StrategySettings()

    # ---------------- 1. GROWTH PILLAR (0 - 100) ----------------
    rev_g_pct = f.revenue_growth_yoy * 100.0
    # Smooth out 1-time trailing GAAP comp noise on profitable growing hyperscalers
    eff_fwd_eps_g = f.forward_eps_growth
    if (
        eff_fwd_eps_g <= 0.02
        and f.revenue_growth_yoy >= 0.08
        and f.operating_margin >= 0.10
    ):
        if f.peg_ratio and 0.25 <= f.peg_ratio <= 4.0 and f.forward_pe and f.forward_pe > 0:
            eff_fwd_eps_g = _clamp((f.forward_pe / f.peg_ratio) / 100.0, f.revenue_growth_yoy, 0.32)
        else:
            eff_fwd_eps_g = f.revenue_growth_yoy
    eff_trl_eps_g = (
        max(f.eps_growth_yoy, f.revenue_growth_yoy * 0.6)
        if (f.eps_growth_yoy < 0 and f.revenue_growth_yoy >= 0.10 and f.operating_margin >= 0.12)
        else f.eps_growth_yoy
    )
    eps_g_pct = (0.40 * eff_trl_eps_g + 0.60 * eff_fwd_eps_g) * 100.0
    eff_margin_pct = max(f.fcf_margin, f.operating_margin) * 100.0
    rule_of_40 = rev_g_pct + eff_margin_pct
    roe_pct = f.roe * 100.0
    gross_margin_pct = f.gross_margin * 100.0
    op_margin_pct = f.operating_margin * 100.0

    s_rev = _piecewise(
        rev_g_pct,
        [(-10, 4), (0, 20), (8, 44), (15, 68), (24, 86), (38, 96), (55, 100)],
    )
    s_eps = _piecewise(
        eps_g_pct,
        [(-15, 4), (0, 22), (10, 48), (18, 70), (28, 88), (42, 97), (60, 100)],
    )
    s_r40 = _piecewise(
        rule_of_40,
        [(0, 8), (15, 30), (28, 52), (40, 74), (55, 90), (75, 100)],
    )
    s_roe = _piecewise(
        roe_pct,
        [(-5, 5), (5, 28), (15, 55), (25, 76), (38, 92), (55, 100)],
    )
    s_gm = _piecewise(
        gross_margin_pct,
        [(15, 18), (35, 45), (50, 68), (65, 86), (80, 98), (95, 100)],
    )

    growth_score = round(
        0.28 * s_rev + 0.26 * s_eps + 0.22 * s_r40 + 0.14 * s_roe + 0.10 * s_gm, 1
    )

    # ---------------- 2. VALUE PILLAR (0 - 100) ----------------
    val_info = estimate_intrinsic_value_usd(f)
    fair_value_usd = float(val_info["fair_value_usd"])
    mos_pct = float(val_info["margin_of_safety_pct"])
    g_sustainable_pct = max(4.0, float(val_info["g_sustainable_pct"]))

    # Computed PEG uses the SAME capped sustainable growth rate as the 3-Model Fair Value engine
    # (prevents distorted Yahoo trailing PEG like 0.12 on hyper-growth spikes from contradicting MoS)
    computed_peg: float | None = None
    if f.forward_pe and f.forward_pe > 0:
        inferred_peg = f.forward_pe / g_sustainable_pct
        raw_peg = f.peg_ratio
        if (
            raw_peg is not None
            and raw_peg >= 0.40
            and 0.55 * inferred_peg <= raw_peg <= 1.80 * inferred_peg
        ):
            computed_peg = round(0.35 * raw_peg + 0.65 * inferred_peg, 2)
        else:
            computed_peg = round(inferred_peg, 2)
    elif f.peg_ratio and 0 < f.peg_ratio <= 25:
        computed_peg = round(f.peg_ratio, 2)

    s_peg = (
        _piecewise(
            computed_peg,
            [(0.65, 100), (1.0, 88), (1.35, 72), (1.80, 54), (2.40, 36), (3.20, 18), (4.50, 8), (6.0, 3)],
        )
        if computed_peg is not None and computed_peg > 0
        else 40.0
    )

    # Forward P/E vs sustainable growth-justified fair P/E (aligned with GARP caps)
    fair_pe_for_growth = _clamp(11.0 + 0.95 * g_sustainable_pct, 13.0, 32.0)
    if f.forward_pe and f.forward_pe > 0:
        pe_ratio_vs_fair = f.forward_pe / fair_pe_for_growth
        s_fpe = _piecewise(
            pe_ratio_vs_fair,
            [(0.55, 100), (0.80, 86), (1.00, 68), (1.25, 46), (1.60, 26), (2.10, 12), (2.80, 4)],
        )
    else:
        s_fpe = 40.0

    fcf_yield_pct = round(f.fcf_yield * 100.0, 2) if f.fcf_yield is not None else None
    # During heavy AI CapEx cycles on highly profitable businesses (OpMargin >= 12%),
    # blend Forward Earnings Yield so temporary CapEx doesn't misclassify them as cash-burners.
    eff_yield_pct = fcf_yield_pct
    if (
        eff_yield_pct is not None
        and eff_yield_pct < 0.5
        and f.operating_margin >= 0.12
        and f.forward_pe
        and f.forward_pe > 0
    ):
        ey_pct = 100.0 / f.forward_pe
        eff_yield_pct = round(0.35 * max(0.0, eff_yield_pct) + 0.65 * ey_pct, 2)

    s_fcf = (
        _piecewise(
            eff_yield_pct,
            [(-1.0, 5), (0.0, 15), (1.0, 32), (2.0, 54), (3.0, 74), (4.2, 90), (6.0, 100)],
        )
        if eff_yield_pct is not None
        else 45.0
    )

    s_ev = (
        _piecewise(
            f.ev_to_ebitda,
            [(10, 98), (16, 86), (22, 70), (30, 52), (42, 34), (58, 18), (80, 6)],
        )
        if f.ev_to_ebitda is not None and f.ev_to_ebitda > 0
        else 45.0
    )

    # Margin of Safety carries 30% weight in Value Score so price-vs-Fair-Value is a primary anchor
    s_mos = _piecewise(
        mos_pct,
        [(-50, 4), (-25, 16), (-12, 28), (-5, 42), (0, 56), (10, 74), (20, 88), (35, 100)],
    )

    value_score = round(
        0.30 * s_mos + 0.24 * s_peg + 0.18 * s_fpe + 0.16 * s_fcf + 0.12 * s_ev, 1
    )

    # ---------------- 3. QUALITY & RISK GUARDRAIL (0 - 100) ----------------
    dte = f.debt_to_equity if f.debt_to_equity is not None else 0.5
    s_debt = _piecewise(dte, [(0.1, 100), (0.4, 88), (0.8, 72), (1.4, 52), (2.2, 32), (3.5, 12)])
    cr = f.current_ratio if f.current_ratio is not None else 1.4
    s_liq = _piecewise(cr, [(0.6, 20), (1.0, 52), (1.4, 76), (2.0, 92), (3.0, 100)])
    s_prof = _piecewise(op_margin_pct, [(-10, 5), (0, 28), (10, 55), (20, 75), (32, 90), (45, 100)])
    s_beta = _piecewise(f.beta, [(0.7, 92), (1.0, 86), (1.3, 72), (1.65, 52), (2.1, 30)])

    quality_score = round(0.32 * s_debt + 0.20 * s_liq + 0.33 * s_prof + 0.15 * s_beta, 1)

    # ---------------- 4. COMPOSITE SCORE ----------------
    w_sum = max(1e-6, st.growth_weight + st.value_weight + st.quality_weight)
    wg = st.growth_weight / w_sum
    wv = st.value_weight / w_sum
    wq = st.quality_weight / w_sum

    composite_score = round(
        wg * growth_score + wv * value_score + wq * quality_score, 1
    )

    # ---------------- 5. BREAKDOWN & VALUATION REGIME ----------------
    breakdown_reasons: list[str] = []
    if growth_score < st.breakdown_growth_floor:
        breakdown_reasons.append(f"Growth score collapsed ({growth_score:.1f} < {st.breakdown_growth_floor:.0f})")
    if rev_g_pct < -3.0 and op_margin_pct < 12.0:
        breakdown_reasons.append(f"Negative revenue growth ({rev_g_pct:.1f}%) with weak margins ({op_margin_pct:.1f}%)")
    if quality_score < st.breakdown_quality_floor:
        breakdown_reasons.append(f"Balance sheet/quality deterioration ({quality_score:.1f} < {st.breakdown_quality_floor:.0f})")
    if f.operating_margin < -0.05 and f.fcf_margin < -0.05:
        breakdown_reasons.append("Simultaneous negative operating margin and cash burn")

    fundamental_breakdown = len(breakdown_reasons) > 0

    # Strict Margin-of-Safety discipline:
    # A stock trading ABOVE 3-Model Fair Value (MoS < 0%) cannot be DEEP_GARP_VALUE or ATTRACTIVE_GROWTH.
    if value_score < st.overheated_value_floor or mos_pct <= -35.0:
        regime: ValuationRegime = "OVERHEATED"
        tilt = 0.52
    elif value_score < 42 or mos_pct <= -10.0:
        regime = "STRETCHED"
        tilt = 0.76
    elif mos_pct < 0.0:
        regime = "FAIR_VALUE"
        tilt = 0.90
    elif value_score >= 72 and growth_score >= 60 and mos_pct >= 10.0:
        regime = "DEEP_GARP_VALUE"
        tilt = 1.28
    elif value_score >= 58 and growth_score >= 55 and mos_pct >= 0.0:
        regime = "ATTRACTIVE_GROWTH"
        tilt = 1.12
    else:
        regime = "FAIR_VALUE"
        tilt = 1.00

    if fundamental_breakdown:
        action: ActionSignal = "EXIT_RISK"
        tilt = 0.0
    elif regime == "DEEP_GARP_VALUE" and composite_score >= 72 and mos_pct >= 10.0:
        action = "STRONG_BUY"
    elif regime in ("DEEP_GARP_VALUE", "ATTRACTIVE_GROWTH") and composite_score >= 64 and mos_pct >= 0.0:
        action = "ACCUMULATE"
    elif regime == "OVERHEATED" or (regime == "STRETCHED" and composite_score < 56):
        action = "TRIM"
    else:
        action = "HOLD"

    pct_from_52w_high: float | None = None
    if f.fifty_two_week_high and f.fifty_two_week_high > 0:
        pct_from_52w_high = round(((f.price_usd - f.fifty_two_week_high) / f.fifty_two_week_high) * 100.0, 1)

    # Human-readable rationale bullets
    rationale: list[str] = []
    if rev_g_pct >= 20:
        rationale.append(f"Strong top-line compounding: Rev +{rev_g_pct:.1f}% YoY, Rule of 40 = {rule_of_40:.0f}")
    elif rev_g_pct >= 12:
        rationale.append(f"Steady compounding: Rev +{rev_g_pct:.1f}% YoY, EPS +{eps_g_pct:.1f}%")
    else:
        rationale.append(f"Moderating growth: Rev {rev_g_pct:+.1f}% YoY (watch deceleration)")

    if computed_peg is not None:
        if computed_peg <= 1.25:
            rationale.append(f"Attractive GARP valuation: PEG {computed_peg:.2f}, Fwd P/E {f.forward_pe or 0:.1f}x")
        elif computed_peg <= 2.10:
            rationale.append(f"Reasonable multiple: PEG {computed_peg:.2f}, Fwd P/E {f.forward_pe or 0:.1f}x")
        else:
            rationale.append(f"Rich valuation multiple: PEG {computed_peg:.2f}, Fwd P/E {f.forward_pe or 0:.1f}x")

    if mos_pct >= 10:
        rationale.append(f"Trading below 3-Model Fair Value (${fair_value_usd:.2f}, MoS +{mos_pct:.1f}%)")
    elif mos_pct >= 0:
        rationale.append(f"Trading near/below 3-Model Fair Value (${fair_value_usd:.2f}, MoS +{mos_pct:.1f}%)")
    elif mos_pct <= -10:
        rationale.append(f"Above 3-Model Fair Value (${fair_value_usd:.2f}, MoS {mos_pct:.1f}%) — new buys paused")
    else:
        rationale.append(f"Slightly above 3-Model Fair Value (${fair_value_usd:.2f}, MoS {mos_pct:.1f}%) — hold / wait for pullback")

    if fundamental_breakdown:
        rationale.extend([f"ALERT: {r}" for r in breakdown_reasons])

    return StockScoreCard(
        ticker=f.ticker,
        name=f.name,
        sector=f.sector,
        price_usd=f.price_usd,
        day_change_pct=f.day_change_pct,
        market_cap_b=f.market_cap_b,
        growth_score=growth_score,
        value_score=value_score,
        quality_score=quality_score,
        composite_score=composite_score,
        revenue_growth_pct=round(rev_g_pct, 1),
        eps_growth_pct=round(eps_g_pct, 1),
        rule_of_40=round(rule_of_40, 1),
        roe_pct=round(roe_pct, 1),
        gross_margin_pct=round(gross_margin_pct, 1),
        operating_margin_pct=round(op_margin_pct, 1),
        forward_pe=round(f.forward_pe, 1) if f.forward_pe else None,
        computed_peg=round(computed_peg, 2) if computed_peg else None,
        ev_to_ebitda=round(f.ev_to_ebitda, 1) if f.ev_to_ebitda else None,
        fcf_yield_pct=fcf_yield_pct,
        debt_to_equity=round(dte, 2),
        fair_value_usd=fair_value_usd,
        dcf_fair_value_usd=float(val_info["dcf_fair_value_usd"]),
        garp_pe_fair_value_usd=float(val_info["garp_pe_fair_value_usd"]),
        analyst_target_usd=val_info["analyst_target_usd"],
        analyst_target_low_usd=round(f.analyst_target_low, 2) if f.analyst_target_low else None,
        analyst_target_high_usd=round(f.analyst_target_high, 2) if f.analyst_target_high else None,
        analyst_count=f.analyst_count,
        analyst_upside_pct=val_info["analyst_upside_pct"],
        valuation_method_note=str(val_info["valuation_method_note"]),
        margin_of_safety_pct=mos_pct,
        pct_from_52w_high=pct_from_52w_high,
        valuation_regime=regime,
        action_signal=action,
        valuation_tilt_multiplier=tilt,
        fundamental_breakdown=fundamental_breakdown,
        breakdown_reasons=breakdown_reasons,
        rationale=rationale,
        data_source=f.data_source,
    )


def compute_dynamic_cash_target_pct(
    scorecards: Iterable[StockScoreCard], settings: StrategySettings
) -> float:
    """Optionally adjusts dry-powder cash buffer based on aggregate portfolio valuation heat.

    - Cheap portfolio (avg Value Score >= 68): deploys cash down to max(0%, base - 3%)
    - Overheated portfolio (avg Value Score <= 40): raises dry powder up to min(15%, base + 5%)
    """
    base = settings.target_cash_pct
    if not settings.dynamic_cash_enabled:
        return round(base, 2)

    cards = [c for c in scorecards if not c.fundamental_breakdown]
    if not cards:
        return round(base, 2)

    avg_val = sum(c.value_score for c in cards) / len(cards)
    if avg_val >= 68.0:
        adj = -min(3.0, (avg_val - 68.0) * 0.25)
    elif avg_val <= 45.0:
        adj = min(6.0, (45.0 - avg_val) * 0.30)
    else:
        adj = 0.0

    return round(_clamp(base + adj, 0.0, 20.0), 2)


def compute_target_weights(
    scorecards: list[StockScoreCard],
    settings: StrategySettings,
) -> tuple[dict[str, float], float]:
    """Solves dynamic score-tilted target weights (0..100%) obeying min/max stock & sector caps.

    Returns:
        (weights_pct_by_ticker, effective_target_cash_pct)
        where sum(weights_pct_by_ticker.values()) + effective_target_cash_pct == 100.0
    """
    if not scorecards:
        return {}, 100.0

    eff_cash_pct = compute_dynamic_cash_target_pct(scorecards, settings)
    equity_budget = max(0.0, 100.0 - eff_cash_pct)

    active = [c for c in scorecards if not c.fundamental_breakdown]
    weights: dict[str, float] = {c.ticker: 0.0 for c in scorecards}

    if not active or equity_budget <= 0:
        return weights, 100.0

    n = len(active)
    # Feasibility guards for small portfolios
    min_w = min(settings.min_position_weight_pct, equity_budget / n)
    max_w = max(settings.max_position_weight_pct, equity_budget / n)

    # Sector cap feasibility: sum of per-sector caps must be >= equity_budget
    sectors = sorted({c.sector for c in active})
    sector_cap = settings.max_sector_weight_pct
    # Check max achievable per sector considering individual max_w too
    max_achievable_by_sector = {}
    for sec in sectors:
        count_sec = sum(1 for c in active if c.sector == sec)
        max_achievable_by_sector[sec] = min(sector_cap, count_sec * max_w)
    if sum(max_achievable_by_sector.values()) < equity_budget - 1e-6:
        # Relax sector cap proportionally when portfolio is concentrated in 1-2 sectors
        sector_cap = max(sector_cap, equity_budget / max(1, len(sectors)) + 1.0)
        if len(sectors) == 1:
            sector_cap = equity_budget

    # Raw conviction weights: composite score^1.6 * valuation tilt multiplier
    raw: dict[str, float] = {}
    for c in active:
        score_factor = max(10.0, c.composite_score) ** 1.6
        raw[c.ticker] = score_factor * max(0.25, c.valuation_tilt_multiplier)

    raw_sum = sum(raw.values())
    w: dict[str, float] = {t: (val / raw_sum) * equity_budget for t, val in raw.items()}

    # Iterative constrained projection: box bounds + sector caps + simplex sum
    for _ in range(60):
        # 1. Enforce single-stock box constraints
        for t in w:
            w[t] = _clamp(w[t], min_w, max_w)

        # 2. Enforce sector concentration caps
        sec_totals: dict[str, float] = {}
        for c in active:
            sec_totals[c.sector] = sec_totals.get(c.sector, 0.0) + w[c.ticker]

        for sec, tot in sec_totals.items():
            if tot > sector_cap + 1e-6:
                sec_tickers = [c.ticker for c in active if c.sector == sec]
                # Keep min_w floor while scaling excess above min_w
                floor_sum = len(sec_tickers) * min_w
                if sector_cap <= floor_sum:
                    for t in sec_tickers:
                        w[t] = sector_cap / len(sec_tickers)
                else:
                    excess_target = sector_cap - floor_sum
                    excess_cur = sum(max(0.0, w[t] - min_w) for t in sec_tickers)
                    if excess_cur > 0:
                        scale = excess_target / excess_cur
                        for t in sec_tickers:
                            w[t] = min_w + max(0.0, w[t] - min_w) * scale

        # 3. Redistribute deficit/surplus to reach exact equity_budget
        cur_sum = sum(w.values())
        diff = equity_budget - cur_sum
        if abs(diff) < 1e-5:
            break

        # Refresh sector totals for headroom check
        sec_totals = {}
        for c in active:
            sec_totals[c.sector] = sec_totals.get(c.sector, 0.0) + w[c.ticker]

        if diff > 0:
            # Find tickers with both single-stock and sector headroom
            headroom: dict[str, float] = {}
            for c in active:
                stock_hr = max(0.0, max_w - w[c.ticker])
                sec_hr = max(0.0, sector_cap - sec_totals[c.sector])
                hr = min(stock_hr, sec_hr)
                if hr > 1e-6:
                    headroom[c.ticker] = hr * raw[c.ticker]
            hr_sum = sum(headroom.values())
            if hr_sum <= 1e-9:
                # No headroom left -> add excess to cash buffer cleanly
                eff_cash_pct = round(100.0 - cur_sum, 2)
                break
            for t, hr_weight in headroom.items():
                add_amt = diff * (hr_weight / hr_sum)
                w[t] = min(max_w, w[t] + add_amt)
        else:
            # Reduce proportionally from tickers above min_w
            reducible = {t: max(0.0, w[t] - min_w) for t in w if w[t] > min_w + 1e-6}
            red_sum = sum(reducible.values())
            if red_sum <= 1e-9:
                break
            for t, red in reducible.items():
                w[t] = max(min_w, w[t] + diff * (red / red_sum))

    # Clean rounding to 2 decimals with exact sum reconciliation
    for t, val in w.items():
        weights[t] = round(val, 2)

    rounded_sum = sum(weights.values())
    residual = round((100.0 - eff_cash_pct) - rounded_sum, 2)
    if abs(residual) > 0 and active:
        top_ticker = max(active, key=lambda c: weights[c.ticker]).ticker
        weights[top_ticker] = round(max(0.0, weights[top_ticker] + residual), 2)

    return weights, round(eff_cash_pct, 2)
