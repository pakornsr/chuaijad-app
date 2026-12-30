import type {
  BacktestMetrics,
  BacktestPoint,
  BacktestResult,
  RebalanceMode,
  StrategySettings,
} from "../types";
import {
  DIME_MIN_ORDER_THB,
  DIME_SMART_COMM_RATE,
  DIME_VAT_RATE,
  type StockFundamentals,
} from "./seedUniverse";
import { computeTargetWeights, scoreStock } from "./scoringEngine";

function round(v: number, d = 2): number {
  const f = Math.pow(10, d);
  return Math.round((v + Number.EPSILON) * f) / f;
}

function computeMetrics(
  label: string,
  valuesThb: number[],
  monthlyCashflowsThb: number[],
  totalFeesThb: number,
  totalTrades: number
): BacktestMetrics {
  const finalVal = valuesThb.length > 0 ? valuesThb[valuesThb.length - 1] : 0;
  const totalInvested = monthlyCashflowsThb.reduce((a, b) => a + b, 0);
  const totalRetPct = totalInvested > 0 ? ((finalVal - totalInvested) / totalInvested) * 100.0 : 0;

  const twrMonthly: number[] = [];
  for (let i = 1; i < valuesThb.length; i++) {
    const prevV = valuesThb[i - 1];
    const cf = monthlyCashflowsThb[i];
    const curV = valuesThb[i];
    const denom = prevV + cf;
    twrMonthly.push(denom > 0 ? (curV - denom) / denom : 0);
  }

  const nMonths = Math.max(1, twrMonthly.length);
  let compFactor = 1.0;
  for (const r of twrMonthly) compFactor *= Math.max(0.05, 1.0 + r);
  const cagr = (Math.pow(compFactor, 12.0 / nMonths) - 1.0) * 100.0;

  const meanR = twrMonthly.reduce((a, b) => a + b, 0) / nMonths;
  const varR =
    twrMonthly.reduce((s, r) => s + Math.pow(r - meanR, 2), 0) / Math.max(1, nMonths - 1);
  const annVol = Math.sqrt(varR) * Math.sqrt(12.0) * 100.0;

  const rfMonthly = 0.04 / 12.0;
  const excess = twrMonthly.map((r) => r - rfMonthly);
  const meanEx = excess.reduce((a, b) => a + b, 0) / nMonths;
  const stdR = Math.sqrt(varR);
  const sharpe = stdR > 1e-9 ? (meanEx / stdR) * Math.sqrt(12.0) : 0;

  const downside = twrMonthly.map((r) => Math.min(0, r - rfMonthly));
  const downDev = Math.sqrt(downside.reduce((s, d) => s + d * d, 0) / nMonths);
  const sortino = downDev > 1e-9 ? (meanEx / downDev) * Math.sqrt(12.0) : 0;

  let idx = 1.0;
  let peak = 1.0;
  let maxDd = 0;
  for (const r of twrMonthly) {
    idx *= 1.0 + r;
    if (idx > peak) peak = idx;
    const dd = ((idx - peak) / peak) * 100.0;
    if (dd < maxDd) maxDd = dd;
  }

  return {
    label,
    final_value_thb: round(finalVal, 2),
    total_invested_thb: round(totalInvested, 2),
    total_return_pct: round(totalRetPct, 2),
    cagr_pct: round(cagr, 2),
    annualized_volatility_pct: round(annVol, 2),
    sharpe_ratio: round(sharpe, 2),
    sortino_ratio: round(sortino, 2),
    max_drawdown_pct: round(maxDd, 2),
    total_fees_thb: round(totalFeesThb, 2),
    total_trades: totalTrades,
  };
}

export interface BacktestPayload {
  tickers?: string[];
  years: number;
  initial_capital_thb: number;
  monthly_dca_thb: number;
  rebalance_frequency: "monthly" | "quarterly" | "drift_only";
  rebalance_mode: RebalanceMode;
  growth_weight: number;
  value_weight: number;
  quality_weight: number;
  drift_threshold_pct: number;
  free_trades_per_month: number;
  benchmark: "QQQ" | "SPY";
}

export function runBacktestSimulation(
  request: BacktestPayload,
  defaultTickers: string[],
  baseSettings: StrategySettings,
  usdThb: number,
  priceMap: Record<string, [string, number][]>,
  dataSource: string,
  fundamentals: Record<string, StockFundamentals>
): BacktestResult {
  let tickers = Array.from(
    new Set((request.tickers?.length ? request.tickers : defaultTickers).map((t) => t.trim().toUpperCase()).filter(Boolean))
  ).sort();
  if (tickers.length === 0) {
    tickers = ["NVDA", "MSFT", "GOOGL", "META", "AMZN", "MELI", "LLY", "CRWD"].sort();
  }

  const bench = request.benchmark;
  const allSyms = [...tickers, bench];

  // Align common timeline
  let commonDates: string[] = [];
  const dateSets = allSyms.map((t) => new Set((priceMap[t] || []).map(([d]) => d)));
  if (dateSets.length > 0) {
    commonDates = Array.from(dateSets[0])
      .filter((d) => dateSets.every((s) => s.has(d)))
      .sort();
  }

  const alignedPrices: Record<string, number[]> = {};
  if (commonDates.length < 6) {
    const minLen = Math.min(...allSyms.map((t) => (priceMap[t] || []).length));
    const benchSeries = priceMap[bench] || [];
    commonDates = benchSeries.slice(benchSeries.length - minLen).map(([d]) => d);
    for (const t of allSyms) {
      const s = priceMap[t] || [];
      alignedPrices[t] = s.slice(s.length - minLen).map(([, p]) => p);
    }
  } else {
    for (const t of allSyms) {
      const lookup = new Map(priceMap[t] || []);
      alignedPrices[t] = commonDates.map((d) => lookup.get(d) ?? 100);
    }
  }

  const simSettings: StrategySettings = {
    ...baseSettings,
    growth_weight: request.growth_weight,
    value_weight: request.value_weight,
    quality_weight: request.quality_weight,
    drift_threshold_pct: request.drift_threshold_pct,
    free_trades_per_month: request.free_trades_per_month,
  };

  const n = commonDates.length;
  const initUsd = request.initial_capital_thb / usdThb;
  const dcaUsd = request.monthly_dca_thb / usdThb;
  const effCommRate = DIME_SMART_COMM_RATE * (1.0 + DIME_VAT_RATE);
  const minOrderUsd = Math.max(DIME_MIN_ORDER_THB, simSettings.min_order_thb) / usdThb;

  const stratShares: Record<string, number> = {};
  const bhShares: Record<string, number> = {};
  for (const t of tickers) {
    stratShares[t] = 0;
    bhShares[t] = 0;
  }

  let stratCashUsd = initUsd;
  let stratFeesUsd = 0;
  let stratTrades = 0;
  let rebalEvents = 0;

  let bhFeesUsd = 0;
  let bhTrades = 0;

  let benchShares = 0;
  let benchFeesUsd = 0;
  let benchTrades = 0;

  const stratValsThb: number[] = [];
  const bhValsThb: number[] = [];
  const benchValsThb: number[] = [];
  const cashflowsThb: number[] = [];
  const cashPcts: number[] = [];
  let finalWeights: Record<string, number> = {};

  for (let step = 0; step < n; step++) {
    const pricesNow: Record<string, number> = {};
    for (const t of tickers) pricesNow[t] = alignedPrices[t][step];
    const benchPx = alignedPrices[bench][step];

    const cfThb = step === 0 ? request.initial_capital_thb : request.monthly_dca_thb;
    const cfUsd = step === 0 ? initUsd : dcaUsd;
    cashflowsThb.push(cfThb);

    // 1. Benchmark
    if (cfUsd > 0 && benchPx > 0) {
      const fee = request.free_trades_per_month >= 1 ? 0 : cfUsd * effCommRate;
      benchShares += Math.max(0, cfUsd - fee) / benchPx;
      benchFeesUsd += fee;
      benchTrades += 1;
    }

    // 2. Equal-Weight Buy & Hold
    if (cfUsd > 0) {
      const perStock = cfUsd / tickers.length;
      let freeLeft = request.free_trades_per_month;
      for (const t of tickers) {
        const px = pricesNow[t];
        const fee = freeLeft > 0 ? 0 : perStock * effCommRate;
        if (freeLeft > 0) freeLeft -= 1;
        bhShares[t] += Math.max(0, perStock - fee) / px;
        bhFeesUsd += fee;
        bhTrades += 1;
      }
    }

    // 3. Value + Growth Auto-Adjusting
    if (step > 0) stratCashUsd += cfUsd;

    const stepCards = tickers.map((t) => {
      const baseF = fundamentals[t];
      const px = pricesNow[t];
      const winStart = Math.max(0, step - 11);
      const win = alignedPrices[t].slice(winStart, step + 1);
      const ma12 = win.reduce((a, b) => a + b, 0) / Math.max(1, win.length);
      const relHeat = px / Math.max(0.01, ma12);

      const adjFpe = baseF.forward_pe ? baseF.forward_pe * relHeat : null;
      const adjPeg = baseF.peg_ratio ? baseF.peg_ratio * relHeat : null;
      const adjEv = baseF.ev_to_ebitda ? baseF.ev_to_ebitda * relHeat : null;
      const adjFcfY = baseF.fcf_yield ? baseF.fcf_yield / relHeat : null;
      const adjFwdEps = adjFpe && adjFpe > 0 ? px / adjFpe : baseF.forward_eps;
      const adjFcfPs = adjFcfY && adjFcfY > 0 ? px * adjFcfY : baseF.fcf_per_share;

      return scoreStock(
        {
          ...baseF,
          price_usd: px,
          forward_pe: adjFpe,
          peg_ratio: adjPeg,
          ev_to_ebitda: adjEv,
          fcf_yield: adjFcfY,
          forward_eps: adjFwdEps,
          fcf_per_share: adjFcfPs,
        },
        simSettings
      );
    });

    const { weights: targetWPct, effCashPct } = computeTargetWeights(stepCards, simSettings);
    const eqVal = tickers.reduce((s, t) => s + stratShares[t] * pricesNow[t], 0);
    const totVal = eqVal + stratCashUsd;

    let maxDrift = 0;
    for (const t of tickers) {
      const curW = ((stratShares[t] * pricesNow[t]) / Math.max(1e-6, totVal)) * 100.0;
      maxDrift = Math.max(maxDrift, Math.abs(curW - (targetWPct[t] ?? 0)));
    }

    const shouldRebalance =
      step === 0 ||
      request.rebalance_frequency === "monthly" ||
      (request.rebalance_frequency === "quarterly" && step % 3 === 0) ||
      maxDrift >= request.drift_threshold_pct;

    if (shouldRebalance && totVal > 0) {
      rebalEvents += 1;
      const tradesToRun: ["SELL" | "BUY", string, number][] = [];

      if (step > 0 && request.rebalance_mode !== "cash_flow_only") {
        for (const t of tickers) {
          const curV = stratShares[t] * pricesNow[t];
          const tgtV = totVal * ((targetWPct[t] ?? 0) / 100.0);
          const curW = (curV / totVal) * 100.0;
          const excess = curV - tgtV;
          const overweight = curW - (targetWPct[t] ?? 0);
          if (request.rebalance_mode === "full_precision") {
            if (excess >= minOrderUsd) tradesToRun.push(["SELL", t, excess]);
          } else if (
            (overweight >= request.drift_threshold_pct ||
              curW > simSettings.max_position_weight_pct) &&
            excess >= minOrderUsd
          ) {
            tradesToRun.push(["SELL", t, excess]);
          }
        }
      }

      const sellSum = tradesToRun.reduce((s, x) => (x[0] === "SELL" ? s + x[2] : s), 0);
      const buyBudgetEst = Math.max(0, stratCashUsd + sellSum - totVal * (effCashPct / 100.0));

      const soldSet = new Set(tradesToRun.filter((x) => x[0] === "SELL").map((x) => x[1]));
      const deficits: Record<string, number> = {};
      for (const t of tickers) {
        if (soldSet.has(t)) continue;
        const d = totVal * ((targetWPct[t] ?? 0) / 100.0) - stratShares[t] * pricesNow[t];
        if (d >= minOrderUsd * 0.5) deficits[t] = d;
      }

      const dSum = Object.values(deficits).reduce((a, b) => a + b, 0);
      if (buyBudgetEst >= minOrderUsd && dSum > 0) {
        for (const [t, d] of Object.entries(deficits)) {
          const amt = buyBudgetEst >= dSum ? d : buyBudgetEst * (d / dSum);
          if (amt >= minOrderUsd) tradesToRun.push(["BUY", t, amt]);
        }
      }

      const rankedOrder = tradesToRun
        .map((_, idx) => idx)
        .sort((a, b) => tradesToRun[b][2] - tradesToRun[a][2]);
      const freeSet = new Set(rankedOrder.slice(0, Math.max(0, request.free_trades_per_month)));

      tradesToRun.forEach(([act, t, amt], idx) => {
        if (act !== "SELL") return;
        const px = pricesNow[t];
        const fee = freeSet.has(idx) ? 0 : amt * effCommRate;
        const shSell = Math.min(stratShares[t], amt / px);
        const actualAmt = shSell * px;
        stratShares[t] -= shSell;
        stratCashUsd += Math.max(0, actualAmt - fee);
        stratFeesUsd += fee;
        stratTrades += 1;
      });

      tradesToRun.forEach(([act, t, amt], idx) => {
        if (act !== "BUY") return;
        const px = pricesNow[t];
        const fee = freeSet.has(idx) ? 0 : amt * effCommRate;
        const spend = Math.min(stratCashUsd, amt);
        if (spend < minOrderUsd * 0.5) return;
        const netBuy = Math.max(0, spend - fee);
        stratShares[t] += netBuy / px;
        stratCashUsd = Math.max(0, stratCashUsd - spend);
        stratFeesUsd += fee;
        stratTrades += 1;
      });
    }

    const sEq = tickers.reduce((s, t) => s + stratShares[t] * pricesNow[t], 0);
    const sTot = sEq + stratCashUsd;
    const bTot = tickers.reduce((s, t) => s + bhShares[t] * pricesNow[t], 0);
    const mTot = benchShares * benchPx;

    stratValsThb.push(sTot * usdThb);
    bhValsThb.push(bTot * usdThb);
    benchValsThb.push(mTot * usdThb);
    cashPcts.push(sTot > 0 ? (stratCashUsd / sTot) * 100.0 : 0);

    if (step === n - 1 && sTot > 0) {
      finalWeights = {};
      for (const t of tickers) {
        finalWeights[t] = round(((stratShares[t] * pricesNow[t]) / sTot) * 100.0, 2);
      }
      finalWeights["CASH"] = round((stratCashUsd / sTot) * 100.0, 2);
    }
  }

  const twrDdSeries = (vals: number[], cfs: number[]): number[] => {
    let idxV = 1.0;
    let peak = 1.0;
    const dds = [0];
    for (let i = 1; i < vals.length; i++) {
      const denom = vals[i - 1] + cfs[i];
      const ret = denom > 0 ? (vals[i] - denom) / denom : 0;
      idxV *= Math.max(0.05, 1.0 + ret);
      peak = Math.max(peak, idxV);
      dds.push(round(((idxV - peak) / peak) * 100.0, 2));
    }
    return dds;
  };

  const stratDds = twrDdSeries(stratValsThb, cashflowsThb);
  const benchDds = twrDdSeries(benchValsThb, cashflowsThb);

  let cumInvested = 0;
  const curve: BacktestPoint[] = commonDates.map((d, i) => {
    cumInvested += cashflowsThb[i];
    return {
      date: d,
      strategy_thb: round(stratValsThb[i], 2),
      buy_hold_thb: round(bhValsThb[i], 2),
      benchmark_thb: round(benchValsThb[i], 2),
      invested_thb: round(cumInvested, 2),
      strategy_drawdown_pct: stratDds[i],
      benchmark_drawdown_pct: benchDds[i],
      cash_pct: round(cashPcts[i], 2),
    };
  });

  return {
    tickers,
    years: request.years,
    data_source: dataSource,
    usd_thb_rate: round(usdThb, 4),
    strategy_metrics: computeMetrics(
      "Auto Value+Growth (Dime!)",
      stratValsThb,
      cashflowsThb,
      stratFeesUsd * usdThb,
      stratTrades
    ),
    buy_hold_metrics: computeMetrics(
      "Equal-Weight Buy & Hold",
      bhValsThb,
      cashflowsThb,
      bhFeesUsd * usdThb,
      bhTrades
    ),
    benchmark_metrics: computeMetrics(
      `${bench} Benchmark`,
      benchValsThb,
      cashflowsThb,
      benchFeesUsd * usdThb,
      benchTrades
    ),
    equity_curve: curve,
    final_weights: finalWeights,
    rebalance_events_count: rebalEvents,
  };
}
