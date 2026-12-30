import type {
  EnrichedHolding,
  OrderTicket,
  PortfolioSnapshot,
  RebalanceMode,
  RebalancePlan,
  StockScoreCard,
  StrategySettings,
} from "../types";
import {
  DIME_MIN_ORDER_THB,
  DIME_SEC_FEE_RATE,
  DIME_SMART_COMM_LARGE_THRESHOLD_USD,
  DIME_SMART_COMM_PER_SHARE_USD,
  DIME_SMART_COMM_RATE,
  DIME_TAF_MAX_USD,
  DIME_TAF_MIN_USD,
  DIME_TAF_PER_SHARE_USD,
  DIME_VAT_RATE,
} from "./seedUniverse";
import { computeTargetWeights } from "./scoringEngine";

function round(v: number, d = 2): number {
  const f = Math.pow(10, d);
  return Math.round((v + Number.EPSILON) * f) / f;
}

export function calculateDimeFees(
  action: "BUY" | "SELL",
  amountUsd: number,
  shares: number,
  usdThbRate: number,
  usedFreeTrade: boolean,
  settings: StrategySettings,
  needsFxConversion = false
) {
  let rawCommUsd =
    amountUsd >= DIME_SMART_COMM_LARGE_THRESHOLD_USD
      ? Math.min(amountUsd * DIME_SMART_COMM_RATE, Math.max(0, shares) * DIME_SMART_COMM_PER_SHARE_USD)
      : amountUsd * DIME_SMART_COMM_RATE;

  if (settings.include_vat_on_commission) {
    rawCommUsd *= 1.0 + DIME_VAT_RATE;
  }

  const potentialCommThb = rawCommUsd * usdThbRate;
  const commUsd = usedFreeTrade ? 0.0 : rawCommUsd;
  const commThb = commUsd * usdThbRate;
  const feeSavedThb = usedFreeTrade ? potentialCommThb : 0.0;

  let regFeeUsd = 0.0;
  if (action === "SELL") {
    const secFee = amountUsd * DIME_SEC_FEE_RATE;
    const tafFee = Math.min(
      DIME_TAF_MAX_USD,
      Math.max(DIME_TAF_MIN_USD, Math.max(0, shares) * DIME_TAF_PER_SHARE_USD)
    );
    regFeeUsd = secFee + tafFee;
  }
  const regFeeThb = regFeeUsd * usdThbRate;
  const fxSpreadThb =
    action === "BUY" && needsFxConversion ? amountUsd * usdThbRate * settings.fx_spread_pct : 0.0;

  return {
    commission_usd: round(commUsd, 4),
    commission_thb: round(commThb, 2),
    regulatory_fee_usd: round(regFeeUsd, 4),
    regulatory_fee_thb: round(regFeeThb, 2),
    fx_spread_thb: round(fxSpreadThb, 2),
    total_cost_thb: round(commThb + regFeeThb + fxSpreadThb, 2),
    fee_saved_thb: round(feeSavedThb, 2),
  };
}

function buyReason(
  sc: StockScoreCard,
  curUsd: number,
  totalPostUsd: number,
  tgtWPct: number
): string {
  const curW = totalPostUsd > 0 ? (curUsd / totalPostUsd) * 100.0 : 0.0;
  const gap = tgtWPct - curW;
  const pegStr = sc.computed_peg ? `PEG ${sc.computed_peg.toFixed(2)}` : "GARP";
  const mosSign = sc.margin_of_safety_pct >= 0 ? "+" : "";
  return `Underweight -${gap.toFixed(1)}% vs ${tgtWPct.toFixed(1)}% target | ${sc.valuation_regime.replaceAll(
    "_",
    " "
  )} (${pegStr}, Rev +${sc.revenue_growth_pct.toFixed(0)}%, MoS ${mosSign}${sc.margin_of_safety_pct.toFixed(
    0
  )}%)`;
}

export interface RebalanceRequestPayload {
  mode: RebalanceMode;
  new_deposit_thb: number;
  use_existing_cash: boolean;
  free_trades_available?: number;
  allow_rotation_adds: boolean;
  rotation_tickers: string[];
  override_growth_weight?: number;
  override_value_weight?: number;
  override_quality_weight?: number;
}

function shortPlanId(): string {
  return `dime-${Math.random().toString(16).slice(2, 10)}`;
}

export function generateRebalancePlan(
  snapshot: PortfolioSnapshot,
  request: RebalanceRequestPayload,
  allScorecards: Record<string, StockScoreCard>
): RebalancePlan {
  const settings: StrategySettings = { ...snapshot.settings };

  if (
    request.override_growth_weight !== undefined ||
    request.override_value_weight !== undefined ||
    request.override_quality_weight !== undefined
  ) {
    const g = request.override_growth_weight ?? settings.growth_weight;
    const v = request.override_value_weight ?? settings.value_weight;
    const q = request.override_quality_weight ?? settings.quality_weight;
    const tot = Math.max(1e-6, g + v + q);
    settings.growth_weight = g / tot;
    settings.value_weight = v / tot;
    settings.quality_weight = q / tot;
  }

  const fx = snapshot.usd_thb_rate;
  const minOrderThb = Math.max(DIME_MIN_ORDER_THB, settings.min_order_thb);
  const minOrderUsd = minOrderThb / fx;
  const freeTrades = request.free_trades_available ?? settings.free_trades_remaining;

  const heldMap: Record<string, EnrichedHolding> = {};
  for (const h of snapshot.holdings) heldMap[h.ticker] = h;
  const workingTickers = Object.keys(heldMap);

  if (request.allow_rotation_adds) {
    for (const rt of request.rotation_tickers) {
      const tUp = rt.trim().toUpperCase();
      if (tUp && !heldMap[tUp] && allScorecards[tUp]) {
        workingTickers.push(tUp);
      }
    }
  }

  const hasOverrides =
    request.override_growth_weight !== undefined ||
    request.override_value_weight !== undefined ||
    request.override_quality_weight !== undefined;

  const workingCards: StockScoreCard[] = workingTickers.map((t) => {
    if (heldMap[t] && !hasOverrides) return heldMap[t].scorecard;
    const baseSc = allScorecards[t];
    const comp = round(
      settings.growth_weight * baseSc.growth_score +
        settings.value_weight * baseSc.value_score +
        settings.quality_weight * baseSc.quality_score,
      1
    );
    return { ...baseSc, composite_score: comp };
  });

  const { weights: targetWPct, effCashPct } = computeTargetWeights(workingCards, settings);
  const cardsByTicker: Record<string, StockScoreCard> = {};
  for (const c of workingCards) cardsByTicker[c.ticker] = c;

  const newDepositUsd = request.new_deposit_thb / fx;
  const totalPostUsd = snapshot.total_portfolio_usd + newDepositUsd;

  if (totalPostUsd <= 0 || workingCards.length === 0) {
    return {
      plan_id: shortPlanId(),
      created_at: new Date().toISOString(),
      mode: request.mode,
      usd_thb_rate: fx,
      new_deposit_thb: round(request.new_deposit_thb, 2),
      deployable_cash_thb: round(request.new_deposit_thb, 2),
      total_sell_usd: 0,
      total_sell_thb: 0,
      total_buy_usd: 0,
      total_buy_thb: 0,
      net_cash_used_thb: 0,
      post_trade_cash_thb: round(snapshot.total_cash_thb + request.new_deposit_thb, 2),
      post_trade_cash_pct: 100.0,
      drift_before_l1_pct: 0,
      drift_after_l1_pct: 0,
      drift_reduction_pct: 0,
      free_trades_used: 0,
      total_commission_thb: 0,
      total_reg_fees_thb: 0,
      total_fx_spread_thb: 0,
      total_fees_thb: 0,
      fee_drag_bps: 0,
      total_fee_saved_by_free_trades_thb: 0,
      tickets: [],
      summary_notes: ["เพิ่มหุ้นในพอร์ตหรือเลือกหุ้นจาก Watchlist อย่างน้อย 1 ตัวเพื่อสร้างแผนปรับพอร์ต Dime!"],
      status: "DRAFT",
    };
  }

  const curValUsd: Record<string, number> = {};
  const tgtValUsd: Record<string, number> = {};
  let driftBeforeL1 = 0;

  for (const t of workingTickers) {
    curValUsd[t] = heldMap[t] ? heldMap[t].market_value_usd : 0;
    tgtValUsd[t] = totalPostUsd * ((targetWPct[t] ?? 0) / 100.0);
    driftBeforeL1 += Math.abs((curValUsd[t] / totalPostUsd) * 100.0 - (targetWPct[t] ?? 0));
  }

  // Step 1: SELL candidates
  const plannedSells: Record<
    string,
    { amtUsd: number; prio: "CRITICAL_EXIT" | "HIGH" | "MEDIUM"; reason: string }
  > = {};

  for (const t of workingTickers) {
    const mv = curValUsd[t];
    if (mv <= 0) continue;
    const sc = cardsByTicker[t];
    const curW = (mv / totalPostUsd) * 100.0;
    const tgtW = targetWPct[t] ?? 0;
    const overweightPct = curW - tgtW;
    const excessUsd = mv - tgtValUsd[t];

    if (sc.fundamental_breakdown) {
      plannedSells[t] = {
        amtUsd: mv,
        prio: "CRITICAL_EXIT",
        reason: `Fundamental breakdown triggered (${sc.breakdown_reasons.slice(0, 2).join("; ")})`,
      };
      continue;
    }

    if (request.mode === "cash_flow_only") continue;

    if (request.mode === "full_precision") {
      if (excessUsd >= minOrderUsd) {
        plannedSells[t] = {
          amtUsd: excessUsd,
          prio: overweightPct >= settings.drift_threshold_pct ? "HIGH" : "MEDIUM",
          reason: `Precision rebalance trim (${overweightPct >= 0 ? "+" : ""}${overweightPct.toFixed(
            1
          )}% vs ${tgtW.toFixed(1)}% target; Val ${sc.value_score.toFixed(0)}, Grw ${sc.growth_score.toFixed(
            0
          )})`,
        };
      }
    } else {
      const hitDrift = overweightPct >= settings.drift_threshold_pct;
      const hitCap = curW > settings.max_position_weight_pct + 0.5;
      const hitOverheated = sc.valuation_regime === "OVERHEATED" && overweightPct >= 2.0;

      if ((hitDrift || hitCap || hitOverheated) && excessUsd >= minOrderUsd) {
        const reasons: string[] = [];
        if (hitCap) reasons.push(`exceeds ${settings.max_position_weight_pct.toFixed(0)}% stock cap`);
        if (hitOverheated) {
          reasons.push(
            `overheated valuation (Val ${sc.value_score.toFixed(0)}, PEG ${(sc.computed_peg ?? 0).toFixed(2)})`
          );
        }
        if (hitDrift) {
          reasons.push(
            `drift +${overweightPct.toFixed(1)}% > +${settings.drift_threshold_pct.toFixed(1)}% band`
          );
        }
        plannedSells[t] = {
          amtUsd: excessUsd,
          prio: "HIGH",
          reason: `Smart trim: ${reasons.join("; ")}`,
        };
      }
    }
  }

  const totalSellUsd = Object.values(plannedSells).reduce((s, x) => s + x.amtUsd, 0);

  // Step 2: Deployable cash budget
  const targetCashUsd = totalPostUsd * (effCashPct / 100.0);
  const existingCashUsd = request.use_existing_cash ? snapshot.total_cash_usd : 0;
  const availableCashUsd = existingCashUsd + newDepositUsd + totalSellUsd;

  const deployableBuyUsd =
    request.mode === "cash_flow_only"
      ? newDepositUsd + Math.max(0, existingCashUsd - targetCashUsd) + totalSellUsd
      : Math.max(0, availableCashUsd - targetCashUsd);

  // Step 3: BUY candidates (Approach-aware Value Guardrail)
  const minBuyMos =
    settings.preset === "deep_vi"
      ? 5.0
      : settings.preset === "hyper_growth"
      ? -15.0
      : 0.0;
  const deficits: Record<string, number> = {};
  const skippedNegativeMos: [string, number, number][] = [];

  for (const t of workingTickers) {
    if (plannedSells[t]) continue;
    const sc = cardsByTicker[t];
    if (sc.fundamental_breakdown) continue;
    const deficit = tgtValUsd[t] - curValUsd[t];
    if (deficit > 1.0) {
      const passesGrowthException =
        settings.preset === "hyper_growth" && sc.growth_score >= 75 && sc.margin_of_safety_pct >= -15.0;
      if (sc.margin_of_safety_pct < minBuyMos && !passesGrowthException) {
        if (deficit >= minOrderUsd) {
          const gapPct = (targetWPct[t] ?? 0) - (curValUsd[t] / totalPostUsd) * 100.0;
          skippedNegativeMos.push([t, sc.margin_of_safety_pct, gapPct]);
        }
        continue;
      }
      deficits[t] = deficit;
    }
  }

  const plannedBuys: Record<
    string,
    { amtUsd: number; prio: "HIGH" | "MEDIUM" | "DCA"; reason: string }
  > = {};

  const deficitKeys = Object.keys(deficits);
  if (deployableBuyUsd >= minOrderUsd && deficitKeys.length > 0) {
    const totalDeficit = deficitKeys.reduce((s, t) => s + deficits[t], 0);
    if (deployableBuyUsd >= totalDeficit) {
      for (const t of deficitKeys) {
        const dUsd = deficits[t];
        if (dUsd >= minOrderUsd) {
          const sc = cardsByTicker[t];
          plannedBuys[t] = {
            amtUsd: dUsd,
            prio: sc.action_signal === "STRONG_BUY" || sc.action_signal === "ACCUMULATE" ? "HIGH" : "MEDIUM",
            reason: buyReason(sc, curValUsd[t], totalPostUsd, targetWPct[t]),
          };
        }
      }
    } else {
      const weightedScores: Record<string, number> = {};
      let wSum = 0;
      for (const t of deficitKeys) {
        weightedScores[t] =
          deficits[t] * (0.65 + (cardsByTicker[t].composite_score / 100.0) * 0.7);
        wSum += weightedScores[t];
      }
      const rawAlloc: Record<string, number> = {};
      for (const t of deficitKeys) {
        rawAlloc[t] = Math.min(deficits[t], deployableBuyUsd * (weightedScores[t] / wSum));
      }

      const kept: Record<string, number> = {};
      for (const t of deficitKeys) {
        if (rawAlloc[t] >= minOrderUsd) kept[t] = rawAlloc[t];
      }
      let droppedCash =
        deployableBuyUsd - Object.values(kept).reduce((a, b) => a + b, 0);

      if (Object.keys(kept).length === 0) {
        const bestT = deficitKeys.reduce((a, b) =>
          weightedScores[a] >= weightedScores[b] ? a : b
        );
        kept[bestT] = Math.min(deployableBuyUsd, Math.max(deficits[bestT], minOrderUsd));
      } else if (droppedCash > 1.0) {
        const keptSorted = Object.keys(kept).sort((a, b) => weightedScores[b] - weightedScores[a]);
        for (const t of keptSorted) {
          const room = Math.max(0, deficits[t] - kept[t]);
          const add = Math.min(room, droppedCash);
          kept[t] += add;
          droppedCash -= add;
          if (droppedCash <= 0.5) break;
        }
        if (droppedCash >= minOrderUsd * 0.25 && request.mode === "cash_flow_only") {
          const topT = Object.keys(kept).reduce((a, b) =>
            cardsByTicker[a].composite_score >= cardsByTicker[b].composite_score ? a : b
          );
          kept[topT] += droppedCash;
        }
      }

      for (const [t, amt] of Object.entries(kept)) {
        const sc = cardsByTicker[t];
        const prio: "HIGH" | "MEDIUM" | "DCA" =
          request.mode === "cash_flow_only"
            ? "DCA"
            : sc.action_signal === "STRONG_BUY" || sc.action_signal === "ACCUMULATE"
            ? "HIGH"
            : "MEDIUM";
        plannedBuys[t] = {
          amtUsd: amt,
          prio,
          reason: buyReason(sc, curValUsd[t], totalPostUsd, targetWPct[t]),
        };
      }
    }
  }

  // Step 4: Optimal Dime! Free-Trade Assignment
  const allRawOrders: {
    action: "SELL" | "BUY";
    ticker: string;
    amount_usd: number;
    priority: "CRITICAL_EXIT" | "HIGH" | "MEDIUM" | "DCA";
    reason: string;
  }[] = [];

  for (const [t, s] of Object.entries(plannedSells)) {
    allRawOrders.push({
      action: "SELL",
      ticker: t,
      amount_usd: s.amtUsd,
      priority: s.prio,
      reason: s.reason,
    });
  }
  for (const [t, b] of Object.entries(plannedBuys)) {
    allRawOrders.push({
      action: "BUY",
      ticker: t,
      amount_usd: b.amtUsd,
      priority: b.prio,
      reason: b.reason,
    });
  }

  const rankedIndices = allRawOrders
    .map((_, i) => i)
    .sort((a, b) => allRawOrders[b].amount_usd - allRawOrders[a].amount_usd);
  const freeTradeIndices = new Set(rankedIndices.slice(0, Math.max(0, freeTrades)));

  let usdFcdPool = (request.use_existing_cash ? snapshot.cash_usd_fcd : 0) + totalSellUsd;

  const orderedIndices = allRawOrders
    .map((_, i) => i)
    .sort((a, b) => {
      const oa = allRawOrders[a];
      const ob = allRawOrders[b];
      if (oa.action !== ob.action) return oa.action === "SELL" ? -1 : 1;
      return ob.amount_usd - oa.amount_usd;
    });

  const tickets: OrderTicket[] = [];
  const postValUsd: Record<string, number> = { ...curValUsd };
  let totalBuyUsd = 0;
  let totalCommThb = 0;
  let totalRegThb = 0;
  let totalFxThb = 0;
  let totalSavedThb = 0;
  let freeUsed = 0;

  orderedIndices.forEach((idx, i) => {
    const stepNum = i + 1;
    const order = allRawOrders[idx];
    const t = order.ticker;
    const amtUsd = round(order.amount_usd, 2);
    const amtThb = round(amtUsd * fx, 2);
    const sc = cardsByTicker[t];
    const shares = round(amtUsd / Math.max(0.01, sc.price_usd), 6);
    const usedFree = freeTradeIndices.has(idx);
    if (usedFree) freeUsed += 1;

    let needsFx = false;
    if (order.action === "BUY") {
      if (usdFcdPool >= amtUsd) {
        usdFcdPool -= amtUsd;
      } else {
        needsFx = true;
        usdFcdPool = 0;
      }
      totalBuyUsd += amtUsd;
      postValUsd[t] = (postValUsd[t] ?? 0) + amtUsd;
    } else {
      postValUsd[t] = Math.max(0, (postValUsd[t] ?? 0) - amtUsd);
    }

    const fees = calculateDimeFees(
      order.action,
      amtUsd,
      shares,
      fx,
      usedFree,
      settings,
      needsFx
    );
    totalCommThb += fees.commission_thb;
    totalRegThb += fees.regulatory_fee_thb;
    totalFxThb += fees.fx_spread_thb;
    totalSavedThb += fees.fee_saved_thb;

    const curW = (curValUsd[t] / totalPostUsd) * 100.0;
    const tgtW = targetWPct[t] ?? 0;
    const postW = (postValUsd[t] / totalPostUsd) * 100.0;

    const freeTag = usedFree ? " [Use Free Trade]" : "";
    const instr =
      order.action === "SELL"
        ? `In Dime! → ${t} → Sell $${amtUsd.toLocaleString("en-US", {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          })} (~${shares.toFixed(4)} sh / ฿${Math.round(amtThb).toLocaleString("en-US")})${freeTag}`
        : `In Dime! → ${t} → Buy ฿${Math.round(amtThb).toLocaleString("en-US")} (~$${amtUsd.toLocaleString(
            "en-US",
            { minimumFractionDigits: 2, maximumFractionDigits: 2 }
          )} / ${shares.toFixed(4)} sh, ${needsFx ? "from THB wallet" : "from USD FCD"})${freeTag}`;

    tickets.push({
      step: stepNum,
      action: order.action,
      ticker: t,
      name: sc.name,
      sector: sc.sector,
      price_usd: sc.price_usd,
      amount_usd: amtUsd,
      amount_thb: amtThb,
      estimated_shares: shares,
      current_weight_pct: round(curW, 2),
      target_weight_pct: round(tgtW, 2),
      post_trade_weight_pct: round(postW, 2),
      drift_before_pct: round(curW - tgtW, 2),
      used_free_trade: usedFree,
      commission_usd: fees.commission_usd,
      commission_thb: fees.commission_thb,
      regulatory_fee_usd: fees.regulatory_fee_usd,
      fx_spread_thb: fees.fx_spread_thb,
      total_cost_thb: fees.total_cost_thb,
      fee_saved_thb: fees.fee_saved_thb,
      priority: order.priority,
      reason: order.reason,
      dime_instruction: instr,
    });
  });

  const driftAfterL1 = workingTickers.reduce(
    (s, t) => s + Math.abs((postValUsd[t] / totalPostUsd) * 100.0 - (targetWPct[t] ?? 0)),
    0
  );
  const driftReduction =
    driftBeforeL1 > 0.01 ? ((driftBeforeL1 - driftAfterL1) / driftBeforeL1) * 100.0 : 0.0;

  const totalFeesThb = totalCommThb + totalRegThb + totalFxThb;
  const totalTradedThb = (totalSellUsd + totalBuyUsd) * fx;
  const feeDragBps = totalTradedThb > 0 ? (totalFeesThb / totalTradedThb) * 10000.0 : 0.0;

  const netCashUsedUsd = totalBuyUsd - totalSellUsd;
  const postCashUsd = Math.max(
    0,
    snapshot.total_cash_usd + newDepositUsd - netCashUsedUsd - totalFeesThb / fx
  );
  const postCashThb = postCashUsd * fx;
  const postCashPct = totalPostUsd > 0 ? (postCashUsd / totalPostUsd) * 100.0 : 0;

  const notes: string[] = [];
  if (skippedNegativeMos.length > 0) {
    const skippedStr = [...skippedNegativeMos]
      .sort((a, b) => a[1] - b[1])
      .map(([tk, mos]) => `${tk} (MoS ${mos >= 0 ? "+" : ""}${mos.toFixed(1)}%)`)
      .join(", ");
    notes.push(
      `Value Guardrail: งดซื้อเพิ่มหุ้นที่ราคาสูงกว่า 3-Model Fair Value (MoS < 0%) ได้แก่ ${skippedStr} — โยกงบไปลงหุ้นที่ MoS เป็นบวกหรือพักเป็นเงินสดรอจังหวะย่อตัว`
    );
  }
  if (tickets.length === 0) {
    if (skippedNegativeMos.length > 0) {
      notes.push(
        `ไม่มีคำสั่งซื้อรอบนี้เนื่องจากหุ้นที่สัดส่วนต่ำมี MoS ติดลบทั้งหมด เงินสดคงเหลือ ฿${Math.round(
          postCashThb
        ).toLocaleString("en-US")} (${postCashPct.toFixed(1)}%) ถูกพักไว้รอจังหวะราคาต่ำกว่า Fair Value`
      );
    } else {
      notes.push(
        `No trades needed right now — all holdings are within ±${settings.drift_threshold_pct.toFixed(
          1
        )}% bands or below the ฿${Math.round(minOrderThb).toLocaleString("en-US")} minimum order.`
      );
    }
  } else {
    if (totalSellUsd > 0) {
      notes.push(
        `Execute SELL ticket(s) first so $${totalSellUsd.toLocaleString("en-US", {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })} settles into your Dime! USD buying power before placing BUY tickets.`
      );
    }
    if (freeUsed > 0) {
      notes.push(
        `Auto-assigned ${freeUsed} Dime! Free Trade(s) to your largest order(s), saving ฿${totalSavedThb.toFixed(
          2
        )} in commission.`
      );
    }
    notes.push(
      `Total portfolio L1 drift drops from ${driftBeforeL1.toFixed(1)}% → ${driftAfterL1.toFixed(
        1
      )}% (${driftReduction.toFixed(0)}% tighter) at ${feeDragBps.toFixed(1)} bps all-in cost.`
    );
    if (skippedNegativeMos.length > 0 && postCashPct > effCashPct + 2.0) {
      notes.push(
        `Dry Powder Cash เพิ่มเป็น ฿${Math.round(postCashThb).toLocaleString("en-US")} (${postCashPct.toFixed(
          1
        )}%) เพราะไม่ฝืนไล่ซื้อหุ้นที่ MoS ติดลบ`
      );
    }
    if (request.mode === "cash_flow_only" && totalSellUsd === 0) {
      notes.push(
        "Zero-sell DCA mode preserved: no taxable capital gains or sell commissions triggered."
      );
    }
  }

  return {
    plan_id: shortPlanId(),
    created_at: new Date().toISOString(),
    mode: request.mode,
    usd_thb_rate: round(fx, 4),
    new_deposit_thb: round(request.new_deposit_thb, 2),
    deployable_cash_thb: round(deployableBuyUsd * fx, 2),
    total_sell_usd: round(totalSellUsd, 2),
    total_sell_thb: round(totalSellUsd * fx, 2),
    total_buy_usd: round(totalBuyUsd, 2),
    total_buy_thb: round(totalBuyUsd * fx, 2),
    net_cash_used_thb: round(netCashUsedUsd * fx, 2),
    post_trade_cash_thb: round(postCashThb, 2),
    post_trade_cash_pct: round(postCashPct, 2),
    drift_before_l1_pct: round(driftBeforeL1, 2),
    drift_after_l1_pct: round(driftAfterL1, 2),
    drift_reduction_pct: round(driftReduction, 1),
    free_trades_used: freeUsed,
    total_commission_thb: round(totalCommThb, 2),
    total_reg_fees_thb: round(totalRegThb, 2),
    total_fx_spread_thb: round(totalFxThb, 2),
    total_fees_thb: round(totalFeesThb, 2),
    fee_drag_bps: round(feeDragBps, 1),
    total_fee_saved_by_free_trades_thb: round(totalSavedThb, 2),
    tickets,
    summary_notes: notes,
    status: "DRAFT",
  };
}
