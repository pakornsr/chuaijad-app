import type {
  ActionSignal,
  StockScoreCard,
  StrategySettings,
  ValuationRegime,
} from "../types";
import { DEFAULT_STRATEGY_SETTINGS, type StockFundamentals } from "./seedUniverse";

function clamp(val: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, val));
}

function round(val: number, digits = 2): number {
  const factor = Math.pow(10, digits);
  return Math.round((val + Number.EPSILON) * factor) / factor;
}

function piecewise(val: number, points: [number, number][]): number {
  if (val <= points[0][0]) return points[0][1];
  if (val >= points[points.length - 1][0]) return points[points.length - 1][1];
  for (let i = 0; i < points.length - 1; i++) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[i + 1];
    if (val >= x0 && val <= x1) {
      if (x1 === x0) return y1;
      const ratio = (val - x0) / (x1 - x0);
      return y0 + ratio * (y1 - y0);
    }
  }
  return points[points.length - 1][1];
}

const SECTOR_PE_CAPS: Record<string, [number, number]> = {
  Utilities: [11.0, 20.0],
  Energy: [10.0, 20.0],
  Financials: [11.0, 26.0],
  "Consumer Staples": [13.0, 26.0],
  Industrials: [12.0, 26.0],
  Healthcare: [13.0, 28.0],
  "Consumer Discretionary": [13.0, 29.0],
  "Consumer Cyclical": [13.0, 29.0],
  "Communication Services": [13.0, 27.0],
  Semiconductors: [12.0, 26.0],
  Technology: [14.0, 31.0],
};

export interface IntrinsicValueResult {
  fair_value_usd: number;
  dcf_fair_value_usd: number;
  garp_pe_fair_value_usd: number;
  analyst_target_usd: number | null;
  analyst_upside_pct: number | null;
  margin_of_safety_pct: number;
  g_sustainable_pct: number;
  valuation_method_note: string;
}

export function estimateIntrinsicValueUsd(f: StockFundamentals): IntrinsicValueResult {
  const price = Math.max(0.01, f.price_usd);

  let fwdEps = f.forward_eps;
  if ((fwdEps === null || fwdEps <= 0) && f.forward_pe && f.forward_pe > 0) {
    fwdEps = price / f.forward_pe;
  }
  let fcfPs = f.fcf_per_share;
  if (fcfPs === null && f.fcf_yield && f.fcf_yield > 0) {
    fcfPs = price * f.fcf_yield;
  }

  const cyclicalSectors = new Set([
    "Semiconductors",
    "Energy",
    "Utilities",
    "Industrials",
    "Basic Materials",
  ]);
  const isCyclicalPeak = Boolean(
    f.forward_pe &&
      f.forward_pe < 8.5 &&
      (f.revenue_growth_yoy > 0.6 || f.eps_growth_yoy > 0.8) &&
      cyclicalSectors.has(f.sector)
  );

  let baseEps: number;
  if (fwdEps && fwdEps > 0) {
    if (fcfPs && fcfPs > 0) {
      const cappedFcf = clamp(fcfPs, fwdEps * 0.55, fwdEps * 1.25);
      baseEps = 0.7 * fwdEps + 0.3 * cappedFcf;
    } else if (f.operating_margin >= 0.12) {
      baseEps = fwdEps * 0.9;
    } else {
      baseEps = fwdEps * 0.75;
    }
  } else if (fcfPs && fcfPs > 0) {
    baseEps = fcfPs;
  } else {
    baseEps = price * 0.025;
  }

  const notes: string[] = [];
  let dcfEps = baseEps;
  if (isCyclicalPeak && f.forward_pe) {
    const cycleHaircut = clamp(f.forward_pe / 9.5, 0.38, 0.85);
    dcfEps = baseEps * cycleHaircut;
    notes.push(`Cycle-adjusted peak EPS (${Math.round(cycleHaircut * 100)}%)`);
  }

  let effFwdG = f.forward_eps_growth;
  if (effFwdG <= 0.02 && f.revenue_growth_yoy >= 0.08 && f.operating_margin >= 0.1) {
    if (f.peg_ratio && f.peg_ratio >= 0.25 && f.peg_ratio <= 4.0 && f.forward_pe && f.forward_pe > 0) {
      effFwdG = clamp(f.forward_pe / f.peg_ratio / 100.0, f.revenue_growth_yoy, 0.24);
    } else {
      effFwdG = f.revenue_growth_yoy;
    }
  }

  let sizeCapG = f.market_cap_b >= 1500 ? 0.17 : f.market_cap_b >= 400 ? 0.2 : 0.24;
  if (isCyclicalPeak) {
    sizeCapG = Math.min(sizeCapG, 0.11);
  } else if (f.revenue_growth_yoy < 0) {
    sizeCapG = Math.min(sizeCapG, 0.09);
    notes.push("Rev contraction growth cap");
  }

  const rawG = 0.55 * effFwdG + 0.45 * Math.max(0.0, f.revenue_growth_yoy);
  const gSustainable = clamp(rawG, 0.03, sizeCapG);

  // Model 1: CAPM 5-Year DCF
  const effBeta = clamp(f.beta, 0.7, 1.95);
  const discountRate = clamp(0.043 + effBeta * 0.05, 0.085, 0.142);
  const terminalG = 0.032;

  let pvCf = 0.0;
  let cf = dcfEps;
  for (let yr = 1; yr <= 5; yr++) {
    const mult = yr <= 2 ? 1.0 : yr === 3 ? 0.85 : yr === 4 ? 0.7 : 0.55;
    cf *= 1.0 + gSustainable * mult;
    pvCf += cf / Math.pow(1.0 + discountRate, yr);
  }

  const gordonMult = (1.0 + terminalG) / Math.max(0.055, discountRate - terminalG);
  const termMult = Math.min(16.0, gordonMult);
  const pvTerm = (cf * termMult) / Math.pow(1.0 + discountRate, 5);
  const dcfValue = Math.max(1.0, pvCf + pvTerm);

  // Model 2: Sector-Capped GARP Fair P/E
  let [basePe, maxPe] = SECTOR_PE_CAPS[f.sector] ?? [12.0, 28.0];
  let garpPeValue: number;
  if (isCyclicalPeak) {
    const justifiedPe = clamp(5.5 + gSustainable * 100.0 * 0.15, 5.5, 8.5);
    garpPeValue = (fwdEps && fwdEps > 0 ? fwdEps : baseEps) * justifiedPe;
  } else {
    if (f.sector === "Semiconductors" && f.beta >= 1.8 && f.market_cap_b >= 1000) {
      maxPe = Math.min(maxPe, 20.0);
    }
    const qualityBonus =
      f.operating_margin >= 0.3 && f.roe >= 0.25
        ? 2.0
        : f.operating_margin >= 0.15
        ? 0.5
        : -2.0;
    const debtPenalty = f.debt_to_equity !== null && f.debt_to_equity > 1.8 ? -2.0 : 0.0;
    const justifiedPe = clamp(
      basePe + qualityBonus + debtPenalty + gSustainable * 100.0 * 0.72,
      10.0,
      maxPe
    );
    garpPeValue = baseEps * justifiedPe;
  }

  // Model 3: Wall Street Consensus Target
  const analystTgt =
    f.analyst_target_mean && f.analyst_target_mean > 0 ? f.analyst_target_mean : null;

  let fairValue: number;
  let methodNote: string;
  if (analystTgt !== null) {
    fairValue = 0.35 * dcfValue + 0.35 * garpPeValue + 0.3 * analystTgt;
    methodNote = "3-Model Blend: 35% DCF · 35% GARP P/E · 30% Wall St. Target";
  } else {
    fairValue = 0.5 * dcfValue + 0.5 * garpPeValue;
    methodNote = "2-Model Blend: 50% DCF · 50% Sector GARP P/E";
  }
  if (notes.length > 0) {
    methodNote += ` (${notes.join("; ")})`;
  }

  const upperSanity = Math.max(price * 2.1, analystTgt ? analystTgt * 1.15 : price * 2.1);
  fairValue = clamp(fairValue, 1.0, upperSanity);

  const mosPct = clamp(((fairValue - price) / fairValue) * 100.0, -120.0, 75.0);
  const analystUpside =
    analystTgt !== null ? round(((analystTgt - price) / price) * 100.0, 1) : null;

  return {
    fair_value_usd: round(fairValue, 2),
    dcf_fair_value_usd: round(dcfValue, 2),
    garp_pe_fair_value_usd: round(garpPeValue, 2),
    analyst_target_usd: analystTgt !== null ? round(analystTgt, 2) : null,
    analyst_upside_pct: analystUpside,
    margin_of_safety_pct: round(mosPct, 1),
    g_sustainable_pct: round(gSustainable * 100.0, 2),
    valuation_method_note: methodNote,
  };
}

export function scoreStock(
  f: StockFundamentals,
  settings?: StrategySettings
): StockScoreCard {
  const st = settings ?? DEFAULT_STRATEGY_SETTINGS;

  // 1. Growth Pillar
  const revGPct = f.revenue_growth_yoy * 100.0;
  let effFwdEpsG = f.forward_eps_growth;
  if (effFwdEpsG <= 0.02 && f.revenue_growth_yoy >= 0.08 && f.operating_margin >= 0.1) {
    if (f.peg_ratio && f.peg_ratio >= 0.25 && f.peg_ratio <= 4.0 && f.forward_pe && f.forward_pe > 0) {
      effFwdEpsG = clamp(f.forward_pe / f.peg_ratio / 100.0, f.revenue_growth_yoy, 0.32);
    } else {
      effFwdEpsG = f.revenue_growth_yoy;
    }
  }
  const effTrlEpsG =
    f.eps_growth_yoy < 0 && f.revenue_growth_yoy >= 0.1 && f.operating_margin >= 0.12
      ? Math.max(f.eps_growth_yoy, f.revenue_growth_yoy * 0.6)
      : f.eps_growth_yoy;
  const epsGPct = (0.4 * effTrlEpsG + 0.6 * effFwdEpsG) * 100.0;
  const effMarginPct = Math.max(f.fcf_margin, f.operating_margin) * 100.0;
  const ruleOf40 = revGPct + effMarginPct;
  const roePct = f.roe * 100.0;
  const grossMarginPct = f.gross_margin * 100.0;
  const opMarginPct = f.operating_margin * 100.0;

  const sRev = piecewise(revGPct, [
    [-10, 4],
    [0, 20],
    [8, 44],
    [15, 68],
    [24, 86],
    [38, 96],
    [55, 100],
  ]);
  const sEps = piecewise(epsGPct, [
    [-15, 4],
    [0, 22],
    [10, 48],
    [18, 70],
    [28, 88],
    [42, 97],
    [60, 100],
  ]);
  const sR40 = piecewise(ruleOf40, [
    [0, 8],
    [15, 30],
    [28, 52],
    [40, 74],
    [55, 90],
    [75, 100],
  ]);
  const sRoe = piecewise(roePct, [
    [-5, 5],
    [5, 28],
    [15, 55],
    [25, 76],
    [38, 92],
    [55, 100],
  ]);
  const sGm = piecewise(grossMarginPct, [
    [15, 18],
    [35, 45],
    [50, 68],
    [65, 86],
    [80, 98],
    [95, 100],
  ]);

  const growthScore = round(
    0.28 * sRev + 0.26 * sEps + 0.22 * sR40 + 0.14 * sRoe + 0.1 * sGm,
    1
  );

  // 2. Value Pillar
  const valInfo = estimateIntrinsicValueUsd(f);
  const fairValueUsd = valInfo.fair_value_usd;
  const mosPct = valInfo.margin_of_safety_pct;
  const gSustainablePct = Math.max(4.0, valInfo.g_sustainable_pct);

  let computedPeg: number | null = null;
  if (f.forward_pe && f.forward_pe > 0) {
    const inferredPeg = f.forward_pe / gSustainablePct;
    const rawPeg = f.peg_ratio;
    if (
      rawPeg !== null &&
      rawPeg >= 0.4 &&
      rawPeg >= 0.55 * inferredPeg &&
      rawPeg <= 1.8 * inferredPeg
    ) {
      computedPeg = round(0.35 * rawPeg + 0.65 * inferredPeg, 2);
    } else {
      computedPeg = round(inferredPeg, 2);
    }
  } else if (f.peg_ratio && f.peg_ratio > 0 && f.peg_ratio <= 25) {
    computedPeg = round(f.peg_ratio, 2);
  }

  const sPeg =
    computedPeg !== null && computedPeg > 0
      ? piecewise(computedPeg, [
          [0.65, 100],
          [1.0, 88],
          [1.35, 72],
          [1.8, 54],
          [2.4, 36],
          [3.2, 18],
          [4.5, 8],
          [6.0, 3],
        ])
      : 40.0;

  const fairPeForGrowth = clamp(11.0 + 0.95 * gSustainablePct, 13.0, 32.0);
  const sFpe =
    f.forward_pe && f.forward_pe > 0
      ? piecewise(f.forward_pe / fairPeForGrowth, [
          [0.55, 100],
          [0.8, 86],
          [1.0, 68],
          [1.25, 46],
          [1.6, 26],
          [2.1, 12],
          [2.8, 4],
        ])
      : 40.0;

  const fcfYieldPct = f.fcf_yield !== null ? round(f.fcf_yield * 100.0, 2) : null;
  let effYieldPct = fcfYieldPct;
  if (
    effYieldPct !== null &&
    effYieldPct < 0.5 &&
    f.operating_margin >= 0.12 &&
    f.forward_pe &&
    f.forward_pe > 0
  ) {
    const eyPct = 100.0 / f.forward_pe;
    effYieldPct = round(0.35 * Math.max(0.0, effYieldPct) + 0.65 * eyPct, 2);
  }

  const sFcf =
    effYieldPct !== null
      ? piecewise(effYieldPct, [
          [-1.0, 5],
          [0.0, 15],
          [1.0, 32],
          [2.0, 54],
          [3.0, 74],
          [4.2, 90],
          [6.0, 100],
        ])
      : 45.0;

  const sEv =
    f.ev_to_ebitda !== null && f.ev_to_ebitda > 0
      ? piecewise(f.ev_to_ebitda, [
          [10, 98],
          [16, 86],
          [22, 70],
          [30, 52],
          [42, 34],
          [58, 18],
          [80, 6],
        ])
      : 45.0;

  const sMos = piecewise(mosPct, [
    [-50, 4],
    [-25, 16],
    [-12, 28],
    [-5, 42],
    [0, 56],
    [10, 74],
    [20, 88],
    [35, 100],
  ]);

  const valueScore = round(
    0.3 * sMos + 0.24 * sPeg + 0.18 * sFpe + 0.16 * sFcf + 0.12 * sEv,
    1
  );

  // 3. Quality & Risk Guardrail
  const dte = f.debt_to_equity !== null ? f.debt_to_equity : 0.5;
  const sDebt = piecewise(dte, [
    [0.1, 100],
    [0.4, 88],
    [0.8, 72],
    [1.4, 52],
    [2.2, 32],
    [3.5, 12],
  ]);
  const cr = f.current_ratio !== null ? f.current_ratio : 1.4;
  const sLiq = piecewise(cr, [
    [0.6, 20],
    [1.0, 52],
    [1.4, 76],
    [2.0, 92],
    [3.0, 100],
  ]);
  const sProf = piecewise(opMarginPct, [
    [-10, 5],
    [0, 28],
    [10, 55],
    [20, 75],
    [32, 90],
    [45, 100],
  ]);
  const sBeta = piecewise(f.beta, [
    [0.7, 92],
    [1.0, 86],
    [1.3, 72],
    [1.65, 52],
    [2.1, 30],
  ]);
  const qualityScore = round(0.32 * sDebt + 0.2 * sLiq + 0.33 * sProf + 0.15 * sBeta, 1);

  // 4. Composite Score
  const wSum = Math.max(1e-6, st.growth_weight + st.value_weight + st.quality_weight);
  const wg = st.growth_weight / wSum;
  const wv = st.value_weight / wSum;
  const wq = st.quality_weight / wSum;
  const compositeScore = round(wg * growthScore + wv * valueScore + wq * qualityScore, 1);

  // 5. Breakdown & Valuation Regime
  const breakdownReasons: string[] = [];
  if (growthScore < st.breakdown_growth_floor) {
    breakdownReasons.push(
      `Growth score collapsed (${growthScore.toFixed(1)} < ${st.breakdown_growth_floor.toFixed(0)})`
    );
  }
  if (revGPct < -3.0 && opMarginPct < 12.0) {
    breakdownReasons.push(
      `Negative revenue growth (${revGPct.toFixed(1)}%) with weak margins (${opMarginPct.toFixed(1)}%)`
    );
  }
  if (qualityScore < st.breakdown_quality_floor) {
    breakdownReasons.push(
      `Balance sheet/quality deterioration (${qualityScore.toFixed(1)} < ${st.breakdown_quality_floor.toFixed(0)})`
    );
  }
  if (f.operating_margin < -0.05 && f.fcf_margin < -0.05) {
    breakdownReasons.push("Simultaneous negative operating margin and cash burn");
  }

  const fundamentalBreakdown = breakdownReasons.length > 0;

  let regime: ValuationRegime;
  let tilt: number;
  if (valueScore < st.overheated_value_floor || mosPct <= -35.0) {
    regime = "OVERHEATED";
    tilt = 0.52;
  } else if (valueScore < 42 || mosPct <= -10.0) {
    regime = "STRETCHED";
    tilt = 0.76;
  } else if (mosPct < 0.0) {
    regime = "FAIR_VALUE";
    tilt = 0.9;
  } else if (valueScore >= 72 && growthScore >= 60 && mosPct >= 10.0) {
    regime = "DEEP_GARP_VALUE";
    tilt = 1.28;
  } else if (valueScore >= 58 && growthScore >= 55 && mosPct >= 0.0) {
    regime = "ATTRACTIVE_GROWTH";
    tilt = 1.12;
  } else {
    regime = "FAIR_VALUE";
    tilt = 1.0;
  }

  let action: ActionSignal;
  if (fundamentalBreakdown) {
    action = "EXIT_RISK";
    tilt = 0.0;
  } else if (regime === "DEEP_GARP_VALUE" && compositeScore >= 72 && mosPct >= 10.0) {
    action = "STRONG_BUY";
  } else if (
    (regime === "DEEP_GARP_VALUE" || regime === "ATTRACTIVE_GROWTH") &&
    compositeScore >= 64 &&
    mosPct >= 0.0
  ) {
    action = "ACCUMULATE";
  } else if (regime === "OVERHEATED" || (regime === "STRETCHED" && compositeScore < 56)) {
    action = "TRIM";
  } else {
    action = "HOLD";
  }

  const pctFrom52wHigh =
    f.fifty_two_week_high && f.fifty_two_week_high > 0
      ? round(((f.price_usd - f.fifty_two_week_high) / f.fifty_two_week_high) * 100.0, 1)
      : null;

  const rationale: string[] = [];
  if (revGPct >= 20) {
    rationale.push(
      `Strong top-line compounding: Rev +${revGPct.toFixed(1)}% YoY, Rule of 40 = ${ruleOf40.toFixed(0)}`
    );
  } else if (revGPct >= 12) {
    rationale.push(
      `Steady compounding: Rev +${revGPct.toFixed(1)}% YoY, EPS +${epsGPct.toFixed(1)}%`
    );
  } else {
    rationale.push(
      `Moderating growth: Rev ${revGPct >= 0 ? "+" : ""}${revGPct.toFixed(1)}% YoY (watch deceleration)`
    );
  }

  if (computedPeg !== null) {
    const fpeLabel = (f.forward_pe ?? 0).toFixed(1);
    if (computedPeg <= 1.25) {
      rationale.push(`Attractive GARP valuation: PEG ${computedPeg.toFixed(2)}, Fwd P/E ${fpeLabel}x`);
    } else if (computedPeg <= 2.1) {
      rationale.push(`Reasonable multiple: PEG ${computedPeg.toFixed(2)}, Fwd P/E ${fpeLabel}x`);
    } else {
      rationale.push(`Rich valuation multiple: PEG ${computedPeg.toFixed(2)}, Fwd P/E ${fpeLabel}x`);
    }
  }

  if (mosPct >= 10) {
    rationale.push(
      `Trading below 3-Model Fair Value ($${fairValueUsd.toFixed(2)}, MoS +${mosPct.toFixed(1)}%)`
    );
  } else if (mosPct >= 0) {
    rationale.push(
      `Trading near/below 3-Model Fair Value ($${fairValueUsd.toFixed(2)}, MoS +${mosPct.toFixed(1)}%)`
    );
  } else if (mosPct <= -10) {
    rationale.push(
      `Above 3-Model Fair Value ($${fairValueUsd.toFixed(2)}, MoS ${mosPct.toFixed(1)}%) — new buys paused`
    );
  } else {
    rationale.push(
      `Slightly above 3-Model Fair Value ($${fairValueUsd.toFixed(2)}, MoS ${mosPct.toFixed(1)}%) — hold / wait for pullback`
    );
  }

  if (fundamentalBreakdown) {
    for (const r of breakdownReasons) rationale.push(`ALERT: ${r}`);
  }

  return {
    ticker: f.ticker,
    name: f.name,
    sector: f.sector,
    price_usd: f.price_usd,
    day_change_pct: f.day_change_pct,
    market_cap_b: f.market_cap_b,
    growth_score: growthScore,
    value_score: valueScore,
    quality_score: qualityScore,
    composite_score: compositeScore,
    revenue_growth_pct: round(revGPct, 1),
    eps_growth_pct: round(epsGPct, 1),
    rule_of_40: round(ruleOf40, 1),
    roe_pct: round(roePct, 1),
    gross_margin_pct: round(grossMarginPct, 1),
    operating_margin_pct: round(opMarginPct, 1),
    forward_pe: f.forward_pe ? round(f.forward_pe, 1) : null,
    computed_peg: computedPeg !== null ? round(computedPeg, 2) : null,
    ev_to_ebitda: f.ev_to_ebitda ? round(f.ev_to_ebitda, 1) : null,
    fcf_yield_pct: fcfYieldPct,
    debt_to_equity: round(dte, 2),
    fair_value_usd: fairValueUsd,
    dcf_fair_value_usd: valInfo.dcf_fair_value_usd,
    garp_pe_fair_value_usd: valInfo.garp_pe_fair_value_usd,
    analyst_target_usd: valInfo.analyst_target_usd,
    analyst_target_low_usd: f.analyst_target_low ? round(f.analyst_target_low, 2) : null,
    analyst_target_high_usd: f.analyst_target_high ? round(f.analyst_target_high, 2) : null,
    analyst_count: f.analyst_count,
    analyst_upside_pct: valInfo.analyst_upside_pct,
    valuation_method_note: valInfo.valuation_method_note,
    margin_of_safety_pct: mosPct,
    pct_from_52w_high: pctFrom52wHigh,
    valuation_regime: regime,
    action_signal: action,
    valuation_tilt_multiplier: tilt,
    fundamental_breakdown: fundamentalBreakdown,
    breakdown_reasons: breakdownReasons,
    rationale,
    data_source: f.data_source,
  };
}

export function computeDynamicCashTargetPct(
  scorecards: StockScoreCard[],
  settings: StrategySettings
): number {
  const base = settings.target_cash_pct;
  if (!settings.dynamic_cash_enabled) return round(base, 2);

  const cards = scorecards.filter((c) => !c.fundamental_breakdown);
  if (cards.length === 0) return round(base, 2);

  const avgVal = cards.reduce((sum, c) => sum + c.value_score, 0) / cards.length;
  let adj = 0.0;
  if (avgVal >= 68.0) {
    adj = -Math.min(3.0, (avgVal - 68.0) * 0.25);
  } else if (avgVal <= 45.0) {
    adj = Math.min(6.0, (45.0 - avgVal) * 0.3);
  }
  return round(clamp(base + adj, 0.0, 20.0), 2);
}

export function computeTargetWeights(
  scorecards: StockScoreCard[],
  settings: StrategySettings
): { weights: Record<string, number>; effCashPct: number } {
  if (scorecards.length === 0) return { weights: {}, effCashPct: 100.0 };

  let effCashPct = computeDynamicCashTargetPct(scorecards, settings);
  const equityBudget = Math.max(0.0, 100.0 - effCashPct);

  const active = scorecards.filter((c) => !c.fundamental_breakdown);
  const weights: Record<string, number> = {};
  for (const c of scorecards) weights[c.ticker] = 0.0;

  if (active.length === 0 || equityBudget <= 0) {
    return { weights, effCashPct: 100.0 };
  }

  const n = active.length;
  const minW = Math.min(settings.min_position_weight_pct, equityBudget / n);
  const maxW = Math.max(settings.max_position_weight_pct, equityBudget / n);

  const sectors = Array.from(new Set(active.map((c) => c.sector))).sort();
  let sectorCap = settings.max_sector_weight_pct;
  let maxAchievableSum = 0;
  for (const sec of sectors) {
    const countSec = active.filter((c) => c.sector === sec).length;
    maxAchievableSum += Math.min(sectorCap, countSec * maxW);
  }
  if (maxAchievableSum < equityBudget - 1e-6) {
    sectorCap = Math.max(sectorCap, equityBudget / Math.max(1, sectors.length) + 1.0);
    if (sectors.length === 1) sectorCap = equityBudget;
  }

  const raw: Record<string, number> = {};
  let rawSum = 0;
  for (const c of active) {
    const scoreFactor = Math.pow(Math.max(10.0, c.composite_score), 1.6);
    raw[c.ticker] = scoreFactor * Math.max(0.25, c.valuation_tilt_multiplier);
    rawSum += raw[c.ticker];
  }

  const w: Record<string, number> = {};
  for (const c of active) {
    w[c.ticker] = (raw[c.ticker] / rawSum) * equityBudget;
  }

  for (let iter = 0; iter < 60; iter++) {
    for (const c of active) {
      w[c.ticker] = clamp(w[c.ticker], minW, maxW);
    }

    const secTotals: Record<string, number> = {};
    for (const c of active) {
      secTotals[c.sector] = (secTotals[c.sector] ?? 0) + w[c.ticker];
    }

    for (const [sec, tot] of Object.entries(secTotals)) {
      if (tot > sectorCap + 1e-6) {
        const secTickers = active.filter((c) => c.sector === sec).map((c) => c.ticker);
        const floorSum = secTickers.length * minW;
        if (sectorCap <= floorSum) {
          for (const t of secTickers) w[t] = sectorCap / secTickers.length;
        } else {
          const excessTarget = sectorCap - floorSum;
          const excessCur = secTickers.reduce((s, t) => s + Math.max(0, w[t] - minW), 0);
          if (excessCur > 0) {
            const scale = excessTarget / excessCur;
            for (const t of secTickers) w[t] = minW + Math.max(0, w[t] - minW) * scale;
          }
        }
      }
    }

    const curSum = Object.values(w).reduce((a, b) => a + b, 0);
    const diff = equityBudget - curSum;
    if (Math.abs(diff) < 1e-5) break;

    const refreshedSecTotals: Record<string, number> = {};
    for (const c of active) {
      refreshedSecTotals[c.sector] = (refreshedSecTotals[c.sector] ?? 0) + w[c.ticker];
    }

    if (diff > 0) {
      const headroom: Record<string, number> = {};
      let hrSum = 0;
      for (const c of active) {
        const stockHr = Math.max(0, maxW - w[c.ticker]);
        const secHr = Math.max(0, sectorCap - refreshedSecTotals[c.sector]);
        const hr = Math.min(stockHr, secHr);
        if (hr > 1e-6) {
          headroom[c.ticker] = hr * raw[c.ticker];
          hrSum += headroom[c.ticker];
        }
      }
      if (hrSum <= 1e-9) {
        effCashPct = round(100.0 - curSum, 2);
        break;
      }
      for (const [t, hrWeight] of Object.entries(headroom)) {
        w[t] = Math.min(maxW, w[t] + diff * (hrWeight / hrSum));
      }
    } else {
      const reducible: Record<string, number> = {};
      let redSum = 0;
      for (const c of active) {
        if (w[c.ticker] > minW + 1e-6) {
          reducible[c.ticker] = Math.max(0, w[c.ticker] - minW);
          redSum += reducible[c.ticker];
        }
      }
      if (redSum <= 1e-9) break;
      for (const [t, red] of Object.entries(reducible)) {
        w[t] = Math.max(minW, w[t] + diff * (red / redSum));
      }
    }
  }

  let roundedSum = 0;
  for (const [t, val] of Object.entries(w)) {
    weights[t] = round(val, 2);
    roundedSum += weights[t];
  }

  const residual = round(100.0 - effCashPct - roundedSum, 2);
  if (Math.abs(residual) > 0 && active.length > 0) {
    let topTicker = active[0].ticker;
    for (const c of active) {
      if (weights[c.ticker] > weights[topTicker]) topTicker = c.ticker;
    }
    weights[topTicker] = round(Math.max(0, weights[topTicker] + residual), 2);
  }

  return { weights, effCashPct: round(effCashPct, 2) };
}
