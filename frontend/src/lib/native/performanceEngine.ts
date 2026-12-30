import type {
  EnrichedHolding,
  LifetimePerformance,
  RealizedTickerPnL,
  TransactionRecord,
} from "../types";

function round(v: number, d = 2): number {
  const f = Math.pow(10, d);
  return Math.round((v + Number.EPSILON) * f) / f;
}

function parseDateMs(ts: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ts || "");
  if (!m) return Date.now();
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

const DAY_MS = 86400 * 1000;

function solveXirr(cashflows: [number, number][]): number {
  if (cashflows.length < 2) return 0;
  const hasNeg = cashflows.some(([, a]) => a < 0);
  const hasPos = cashflows.some(([, a]) => a > 0);
  if (!hasNeg || !hasPos) return 0;

  let d0 = cashflows[0][0];
  let dMax = cashflows[0][0];
  for (const [d] of cashflows) {
    if (d < d0) d0 = d;
    if (d > dMax) dMax = d;
  }
  if ((dMax - d0) / DAY_MS < 7) return 0;

  const npv = (rate: number) => {
    let total = 0;
    for (const [dt, amt] of cashflows) {
      const yrs = (dt - d0) / DAY_MS / 365.0;
      total += amt / Math.pow(1.0 + rate, yrs);
    }
    return total;
  };

  let lo = -0.95;
  let hi = 5.0;
  if (npv(lo) * npv(hi) > 0) return 0;

  for (let i = 0; i < 100; i++) {
    const mid = (lo + hi) / 2.0;
    if (npv(mid) > 0) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2.0;
}

export function computeLifetimePerformance(
  transactionsDesc: TransactionRecord[],
  holdings: EnrichedHolding[],
  usdThbRate: number
): LifetimePerformance {
  const tradeTxs = transactionsDesc
    .filter((t) => t.action === "BUY" || t.action === "SELL" || t.action === "DIVIDEND")
    .sort((a, b) => {
      const da = String(a.timestamp || "").slice(0, 10);
      const db = String(b.timestamp || "").slice(0, 10);
      if (da !== db) return da.localeCompare(db);
      const rank = (act: string) => (act === "BUY" ? 0 : act === "DIVIDEND" ? 1 : 2);
      const ra = rank(a.action);
      const rb = rank(b.action);
      if (ra !== rb) return ra - rb;
      return a.id - b.id;
    });

  const totalMktUsd = holdings.reduce((s, h) => s + h.market_value_usd, 0);
  const totalMktThb = totalMktUsd * usdThbRate;
  const openCostUsd = holdings.reduce((s, h) => s + h.cost_basis_usd, 0);
  const openCostThb = holdings.reduce((s, h) => s + h.cost_basis_thb, 0);
  const unrealizedUsd = totalMktUsd - openCostUsd;
  const unrealizedThb = holdings.reduce((s, h) => s + h.unrealized_pnl_thb, 0);
  const unrealizedPct = openCostUsd > 0 ? (unrealizedUsd / openCostUsd) * 100.0 : 0.0;
  const nowIso = new Date().toISOString();

  if (tradeTxs.length === 0) {
    return {
      first_trade_date: "",
      days_invested: 0,
      total_trades: 0,
      total_buys_usd: 0,
      total_sells_usd: 0,
      total_buys_thb: 0,
      total_sells_thb: 0,
      peak_capital_usd: 0,
      peak_capital_thb: 0,
      net_capital_usd: 0,
      net_capital_thb: 0,
      realized_pnl_usd: 0,
      realized_pnl_thb: 0,
      unrealized_pnl_usd: round(unrealizedUsd, 2),
      unrealized_pnl_thb: round(unrealizedThb, 2),
      unrealized_pnl_pct: round(unrealizedPct, 2),
      dividends_usd: 0,
      dividends_thb: 0,
      total_fees_usd: 0,
      total_fees_thb: 0,
      total_profit_usd: round(unrealizedUsd, 2),
      total_profit_thb: round(unrealizedThb, 2),
      cumulative_return_peak_usd_pct: 0,
      cumulative_return_peak_thb_pct: 0,
      cumulative_return_net_usd_pct: 0,
      cumulative_return_net_thb_pct: 0,
      xirr_pct: 0,
      closed_winners_count: 0,
      closed_positions_count: 0,
      win_rate_pct: 0,
      realized_by_ticker: [],
      updated_at: nowIso,
    };
  }

  const pos: Record<string, { shares: number; cost_usd: number }> = {};
  const realizedMap: Record<
    string,
    { realized_usd: number; cost_sold: number; proceeds: number; sells: number }
  > = {};

  let totalRealizedUsd = 0;
  let totalBuysUsd = 0;
  let totalSellsUsd = 0;
  let totalBuysThb = 0;
  let totalSellsThb = 0;
  let buyFeesUsd = 0;
  let sellFeesUsd = 0;
  let dividendsUsd = 0;
  let dividendsThb = 0;
  let tradeCount = 0;
  let replayCashUsd = 0;
  let peakCapitalUsd = 0;
  let peakCapitalThb = 0;
  const extCfsUsd: [number, number][] = [];
  let firstDateStr = "";

  for (const t of tradeTxs) {
    const act = t.action;
    const tk = String(t.ticker).toUpperCase();
    const dtStr = String(t.timestamp || "").slice(0, 10);
    const dtMs = parseDateMs(dtStr);
    const fx = Number(t.fx_rate) || usdThbRate;
    const fee = Number(t.fee_usd) || 0;
    const sh = Number(t.shares) || 0;
    const grossUsd = Number(t.amount_usd) || 0;
    const amtThb = Number(t.amount_thb) || grossUsd * fx;

    if (act === "DIVIDEND") {
      dividendsUsd += grossUsd;
      dividendsThb += amtThb > 0 ? amtThb : grossUsd * fx;
      continue;
    }

    if (!firstDateStr) firstDateStr = dtStr;
    tradeCount += 1;

    if (act === "BUY") {
      buyFeesUsd += fee;
      const outflowUsd = grossUsd + fee;
      totalBuysUsd += outflowUsd;
      totalBuysThb += amtThb > 0 ? amtThb : outflowUsd * fx;

      if (replayCashUsd >= outflowUsd) {
        replayCashUsd -= outflowUsd;
      } else {
        const depUsd = outflowUsd - replayCashUsd;
        replayCashUsd = 0;
        peakCapitalUsd += depUsd;
        peakCapitalThb += depUsd * fx;
        extCfsUsd.push([dtMs, -depUsd]);
      }

      if (!pos[tk]) pos[tk] = { shares: 0, cost_usd: 0 };
      pos[tk].shares += sh;
      pos[tk].cost_usd += grossUsd;
    } else if (act === "SELL") {
      sellFeesUsd += fee;
      const proceedsUsd = Math.max(0, grossUsd - fee);
      totalSellsUsd += proceedsUsd;
      totalSellsThb += amtThb > 0 ? amtThb : proceedsUsd * fx;
      replayCashUsd += proceedsUsd;

      if (!pos[tk]) pos[tk] = { shares: 0, cost_usd: 0 };
      const p = pos[tk];
      const avgCost = p.shares > 1e-9 ? p.cost_usd / p.shares : 0;
      const sellSh = Math.min(sh, p.shares);
      const costSold = sellSh * avgCost;
      // Only attribute realized P&L for shares whose purchase cost is known in the ledger
      const matchedProceeds = sh > 1e-9 ? proceedsUsd * (sellSh / sh) : 0;
      const pnl = sellSh > 1e-9 ? matchedProceeds - costSold : 0;
      totalRealizedUsd += pnl;

      if (sellSh > 1e-9) {
        if (!realizedMap[tk]) {
          realizedMap[tk] = { realized_usd: 0, cost_sold: 0, proceeds: 0, sells: 0 };
        }
        realizedMap[tk].realized_usd += pnl;
        realizedMap[tk].cost_sold += costSold;
        realizedMap[tk].proceeds += matchedProceeds;
        realizedMap[tk].sells += 1;
      }

      p.shares = Math.max(0, p.shares - sh);
      p.cost_usd = Math.max(0, p.cost_usd - costSold);
      if (p.shares < 1e-5) {
        p.shares = 0;
        p.cost_usd = 0;
      }
    }
  }

  const replayOpenCostUsd = Object.values(pos).reduce((s, p) => s + p.cost_usd, 0);
  const historyLooksComplete =
    openCostUsd <= 1.0 || Math.abs(replayOpenCostUsd - openCostUsd) / Math.max(1, openCostUsd) <= 0.08;

  let totalProfitUsd: number;
  let totalProfitThb: number;
  if (historyLooksComplete) {
    totalProfitUsd = totalMktUsd + totalSellsUsd + dividendsUsd - totalBuysUsd;
    totalProfitThb = totalMktThb + totalSellsThb + dividendsThb - totalBuysThb;
  } else {
    // Partial trade window + Statement anchor: combine exact unrealized + matched realized + dividends
    totalProfitUsd = unrealizedUsd + totalRealizedUsd + dividendsUsd - buyFeesUsd;
    totalProfitThb = unrealizedThb + totalRealizedUsd * usdThbRate + dividendsThb - buyFeesUsd * usdThbRate;
    peakCapitalUsd = Math.max(peakCapitalUsd, openCostUsd);
    peakCapitalThb = Math.max(peakCapitalThb, openCostThb);
  }

  if (peakCapitalUsd < 1.0 && openCostUsd > 0) {
    peakCapitalUsd = openCostUsd;
    peakCapitalThb = openCostThb;
    totalProfitUsd = unrealizedUsd + dividendsUsd;
    totalProfitThb = unrealizedThb + dividendsThb;
  }

  const netCapitalUsd = Math.max(0, totalBuysUsd - totalSellsUsd);
  const netCapitalThb = Math.max(0, totalBuysThb - totalSellsThb);

  const cumPeakUsdPct = peakCapitalUsd > 0 ? (totalProfitUsd / peakCapitalUsd) * 100.0 : 0;
  const cumPeakThbPct = peakCapitalThb > 0 ? (totalProfitThb / peakCapitalThb) * 100.0 : 0;
  const cumNetUsdPct = netCapitalUsd > 0 ? (totalProfitUsd / netCapitalUsd) * 100.0 : cumPeakUsdPct;
  const cumNetThbPct = netCapitalThb > 0 ? (totalProfitThb / netCapitalThb) * 100.0 : cumPeakThbPct;

  const todayMs = Date.now();
  const daysInvested = firstDateStr
    ? Math.max(0, Math.floor((todayMs - parseDateMs(firstDateStr)) / DAY_MS))
    : 0;

  const xirrCfs: [number, number][] = [
    ...extCfsUsd,
    [todayMs, totalMktUsd + replayCashUsd + dividendsUsd],
  ];
  const xirrPct = solveXirr(xirrCfs) * 100.0;

  const realizedList: RealizedTickerPnL[] = [];
  let wins = 0;
  for (const [tk, info] of Object.entries(realizedMap).sort(
    (a, b) => b[1].realized_usd - a[1].realized_usd
  )) {
    const rpct = info.cost_sold > 0 ? (info.realized_usd / info.cost_sold) * 100.0 : 0;
    if (info.realized_usd > 0) wins += 1;
    realizedList.push({
      ticker: tk,
      realized_pnl_usd: round(info.realized_usd, 2),
      realized_pnl_thb: round(info.realized_usd * usdThbRate, 2),
      return_pct: round(rpct, 1),
      cost_sold_usd: round(info.cost_sold, 2),
      proceeds_usd: round(info.proceeds, 2),
    });
  }

  const winRatePct = realizedList.length > 0 ? (wins / realizedList.length) * 100.0 : 0;

  return {
    first_trade_date: firstDateStr,
    days_invested: daysInvested,
    total_trades: tradeCount,
    total_buys_usd: round(totalBuysUsd, 2),
    total_sells_usd: round(totalSellsUsd, 2),
    total_buys_thb: round(totalBuysThb, 2),
    total_sells_thb: round(totalSellsThb, 2),
    peak_capital_usd: round(peakCapitalUsd, 2),
    peak_capital_thb: round(peakCapitalThb, 2),
    net_capital_usd: round(netCapitalUsd, 2),
    net_capital_thb: round(netCapitalThb, 2),
    realized_pnl_usd: round(totalRealizedUsd, 2),
    realized_pnl_thb: round(totalRealizedUsd * usdThbRate, 2),
    unrealized_pnl_usd: round(unrealizedUsd, 2),
    unrealized_pnl_thb: round(unrealizedThb, 2),
    unrealized_pnl_pct: round(unrealizedPct, 2),
    dividends_usd: round(dividendsUsd, 2),
    dividends_thb: round(dividendsThb, 2),
    total_fees_usd: round(buyFeesUsd + sellFeesUsd, 2),
    total_fees_thb: round((buyFeesUsd + sellFeesUsd) * usdThbRate, 2),
    total_profit_usd: round(totalProfitUsd, 2),
    total_profit_thb: round(totalProfitThb, 2),
    cumulative_return_peak_usd_pct: round(cumPeakUsdPct, 2),
    cumulative_return_peak_thb_pct: round(cumPeakThbPct, 2),
    cumulative_return_net_usd_pct: round(cumNetUsdPct, 2),
    cumulative_return_net_thb_pct: round(cumNetThbPct, 2),
    xirr_pct: round(xirrPct, 2),
    closed_winners_count: wins,
    closed_positions_count: realizedList.length,
    win_rate_pct: round(winRatePct, 1),
    realized_by_ticker: realizedList,
    updated_at: nowIso,
  };
}
