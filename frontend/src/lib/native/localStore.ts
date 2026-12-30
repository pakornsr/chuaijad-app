import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import type {
  AlertRecord,
  BacktestResult,
  EnrichedHolding,
  ImapSyncResponse,
  ImportPreviewResult,
  ParsedImportRow,
  PortfolioConnectionStatus,
  PortfolioSnapshot,
  RebalancePlan,
  ResearchArticle,
  RotationCandidate,
  SchedulerStatus,
  StockScoreCard,
  StockThesis,
  StrategySettings,
  TransactionRecord,
} from "../types";
import {
  DEFAULT_STRATEGY_SETTINGS,
  DEFAULT_USD_THB_RATE,
  DEFAULT_US_GROWTH_UNIVERSE,
  OFFLINE_FUNDAMENTALS,
  QUOTE_CACHE_TTL_MS,
  SAMPLE_STARTER_HOLDINGS,
  STRATEGY_PRESETS,
  THESIS_CACHE_TTL_MS,
  fromOfflineSeed,
  generateSyntheticMonthlySeries,
  type RawHoldingRecord,
  type StockFundamentals,
  type UniverseItem,
} from "./seedUniverse";
import { computeTargetWeights, scoreStock } from "./scoringEngine";
import { computeLifetimePerformance } from "./performanceEngine";
import { generateRebalancePlan, type RebalanceRequestPayload } from "./rebalancerEngine";
import { runBacktestSimulation, type BacktestPayload } from "./backtestEngine";
import {
  buildTransactionsCsv,
  dedupeImportRows,
  generateSampleCsvTemplate,
  parseCsvText,
  parseDimePastedText,
  parseDimePdfText,
  parseDimeScreenshotWithGemini,
} from "./importers";
import { composeThesis } from "./thesisEngine";
import {
  nativeExtractEmlText,
  nativeExtractPdfText,
  nativeFetchMonthlyHistory,
  nativeFetchRssNews,
  nativeFetchUsdThb,
  nativeFetchYahooFundamentals,
  nativeSyncImapEmails,
} from "./nativeBridge";

const STORAGE_KEY = "dime_copilot_native_db_v1";

interface SavedImapConfig extends PortfolioConnectionStatus {
  imap_app_password: string;
  pdf_password: string;
}

interface StoredPlanEntry {
  plan_id: string;
  created_at: string;
  status: "DRAFT" | "EXECUTED";
  plan: RebalancePlan;
}

interface StoredThesisCache {
  articles: ResearchArticle[];
  scrape_status: string;
  scraped_at: string;
}

interface ImapSyncState {
  sync_schema_version?: number;
  synced_message_ids: string[];
  last_sync_epoch_ms: number;
  latest_statement_date: string;
  latest_statement_holdings: RawHoldingRecord[];
}

interface NativeDbState {
  holdings: RawHoldingRecord[];
  cash: { thb_balance: number; usd_fcd_balance: number; updated_at: string };
  transactions: TransactionRecord[];
  next_tx_id: number;
  settings: StrategySettings;
  universe: UniverseItem[];
  rebalance_plans: StoredPlanEntry[];
  alerts: AlertRecord[];
  next_alert_id: number;
  fx_cache: { rate: number; data_source: string; fetched_at: string } | null;
  market_cache: Record<string, StockFundamentals>;
  thesis_cache: Record<string, StoredThesisCache>;
  connection: SavedImapConfig;
  imap_sync_state: ImapSyncState;
  recent_runs: {
    id: number;
    started_at: string;
    finished_at: string;
    job_name: string;
    status: string;
    summary: string;
  }[];
  next_run_id: number;
}

function round(v: number, d = 2): number {
  const f = Math.pow(10, d);
  return Math.round((v + Number.EPSILON) * f) / f;
}

function createInitialState(): NativeDbState {
  const now = new Date().toISOString();
  return {
    holdings: SAMPLE_STARTER_HOLDINGS.map((h) => ({ ...h })),
    cash: { thb_balance: 15000.0, usd_fcd_balance: 150.0, updated_at: now },
    transactions: [],
    next_tx_id: 1,
    settings: { ...DEFAULT_STRATEGY_SETTINGS },
    universe: DEFAULT_US_GROWTH_UNIVERSE.map((u) => ({ ...u, enabled: true })),
    rebalance_plans: [],
    alerts: [],
    next_alert_id: 1,
    fx_cache: null,
    market_cache: {},
    thesis_cache: {},
    connection: {
      is_sample: true,
      connection_method: "sample",
      last_synced_at: "",
      imap_email: "",
      imap_host: "imap.gmail.com",
      imap_auto_sync: false,
      has_imap_password: false,
      has_pdf_password: false,
      imap_app_password: "",
      pdf_password: "",
    },
    imap_sync_state: {
      sync_schema_version: 8,
      synced_message_ids: [],
      last_sync_epoch_ms: 0,
      latest_statement_date: "",
      latest_statement_holdings: [],
    },
    recent_runs: [],
    next_run_id: 1,
  };
}

let cachedState: NativeDbState | null = null;

function loadState(): NativeDbState {
  if (cachedState) return cachedState;
  if (typeof window === "undefined") {
    cachedState = createInitialState();
    return cachedState;
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<NativeDbState>;
      const base = createInitialState();
      const storedSyncVer = parsed.imap_sync_state?.sync_schema_version ?? 0;
      cachedState = {
        ...base,
        ...parsed,
        settings: { ...base.settings, ...(parsed.settings || {}) },
        cash: { ...base.cash, ...(parsed.cash || {}) },
        connection: { ...base.connection, ...(parsed.connection || {}) },
        imap_sync_state: {
          ...base.imap_sync_state,
          ...(parsed.imap_sync_state || {}),
          sync_schema_version: storedSyncVer,
        },
      };
      return cachedState;
    }
  } catch {
    // ignore corrupt storage
  }
  cachedState = createInitialState();
  saveState(cachedState);
  return cachedState;
}

function saveState(state: NativeDbState): void {
  cachedState = state;
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // storage quota fallback: trim caches
    state.thesis_cache = {};
    state.rebalance_plans = state.rebalance_plans.slice(0, 10);
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // ignore
    }
  }
}

function isFreshIso(iso: string | undefined, ttlMs: number): boolean {
  if (!iso) return false;
  const t = Date.parse(iso);
  return Number.isFinite(t) && Date.now() - t < ttlMs;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || "");
      const idx = res.indexOf(",");
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = () => reject(reader.error || new Error("อ่านไฟล์ไม่สำเร็จ"));
    reader.readAsDataURL(file);
  });
}

function mergeFundamentals(
  ticker: string,
  livePartial: Partial<StockFundamentals>
): StockFundamentals {
  const seed = fromOfflineSeed(ticker);
  const price =
    typeof livePartial.price_usd === "number" && livePartial.price_usd > 0
      ? livePartial.price_usd
      : seed.price_usd;
  const prev =
    typeof livePartial.prev_close_usd === "number" && livePartial.prev_close_usd > 0
      ? livePartial.prev_close_usd
      : seed.prev_close_usd || price;
  const dayChg = prev > 0 ? round(((price - prev) / prev) * 100.0, 2) : 0;

  return {
    ...seed,
    ...Object.fromEntries(
      Object.entries(livePartial).filter(([, v]) => v !== null && v !== undefined && v !== "")
    ),
    ticker: ticker.toUpperCase(),
    price_usd: round(price, 2),
    prev_close_usd: round(prev, 2),
    day_change_pct:
      typeof livePartial.day_change_pct === "number" ? round(livePartial.day_change_pct, 2) : dayChg,
    analyst_target_mean:
      livePartial.analyst_target_mean ?? seed.analyst_target_mean ?? null,
    analyst_target_high:
      livePartial.analyst_target_high ?? seed.analyst_target_high ?? null,
    analyst_target_low:
      livePartial.analyst_target_low ?? seed.analyst_target_low ?? null,
    analyst_count:
      livePartial.analyst_count && livePartial.analyst_count > 0
        ? livePartial.analyst_count
        : seed.analyst_count,
    data_source: "live_yfinance",
    fetched_at: new Date().toISOString(),
  };
}

async function getUsdThbRate(forceRefresh = false): Promise<{ rate: number; source: string }> {
  const st = loadState();
  if (!forceRefresh && st.fx_cache && isFreshIso(st.fx_cache.fetched_at, 30 * 60 * 1000)) {
    return { rate: st.fx_cache.rate, source: st.fx_cache.data_source };
  }

  if (st.settings.prefer_live_market_data) {
    const live = await nativeFetchUsdThb();
    if (live) {
      st.fx_cache = {
        rate: round(live.rate, 4),
        data_source: live.source || "live_yfinance",
        fetched_at: new Date().toISOString(),
      };
      saveState(st);
      return { rate: st.fx_cache.rate, source: st.fx_cache.data_source };
    }
  }

  if (st.fx_cache) {
    return { rate: st.fx_cache.rate, source: `cached_${st.fx_cache.data_source}` };
  }
  return { rate: DEFAULT_USD_THB_RATE, source: "offline_snapshot" };
}

async function getBatchFundamentals(
  tickers: string[],
  forceRefresh = false
): Promise<Record<string, StockFundamentals>> {
  const st = loadState();
  const unique = Array.from(new Set(tickers.map((t) => t.trim().toUpperCase()).filter(Boolean))).sort();
  const out: Record<string, StockFundamentals> = {};
  const toFetch: string[] = [];

  for (const t of unique) {
    const cached = st.market_cache[t];
    if (
      !forceRefresh &&
      cached &&
      cached.data_source === "live_yfinance" &&
      isFreshIso(cached.fetched_at, QUOTE_CACHE_TTL_MS)
    ) {
      out[t] = { ...cached, data_source: "cached_yfinance" };
    } else {
      toFetch.push(t);
    }
  }

  if (toFetch.length > 0 && st.settings.prefer_live_market_data) {
    const liveItems = await nativeFetchYahooFundamentals(toFetch);
    let dirty = false;
    for (const t of toFetch) {
      const item = liveItems[t];
      if (item && typeof item.price_usd === "number" && item.price_usd > 0) {
        const merged = mergeFundamentals(t, item);
        st.market_cache[t] = merged;
        out[t] = merged;
        if (!st.universe.some((u) => u.ticker === t)) {
          st.universe.push({ ticker: t, name: merged.name, sector: merged.sector, enabled: true });
        }
        dirty = true;
      }
    }
    if (dirty) saveState(st);
  }

  for (const t of unique) {
    if (!out[t]) {
      const cached = st.market_cache[t];
      if (cached && cached.data_source === "live_yfinance") {
        out[t] = { ...cached, data_source: "cached_yfinance" };
      } else {
        out[t] = fromOfflineSeed(t);
      }
    }
  }

  return out;
}

function getPublicConnection(st: NativeDbState): PortfolioConnectionStatus {
  return {
    is_sample: st.connection.is_sample,
    connection_method: st.connection.connection_method,
    last_synced_at: st.connection.last_synced_at,
    imap_email: st.connection.imap_email,
    imap_host: st.connection.imap_host,
    imap_auto_sync: st.connection.imap_auto_sync,
    has_imap_password: Boolean(st.connection.imap_app_password),
    has_pdf_password: Boolean(st.connection.pdf_password),
  };
}

function recordTxInternal(
  st: NativeDbState,
  payload: {
    timestamp?: string;
    ticker: string;
    action: "BUY" | "SELL" | "DEPOSIT_THB" | "WITHDRAW_THB" | "FX_CONVERT" | "DIVIDEND";
    shares?: number;
    price_usd?: number;
    amount_usd?: number;
    amount_thb?: number;
    fx_rate: number;
    fee_usd?: number;
    used_free_trade?: boolean;
    source?: string;
    notes?: string;
  },
  updateCash = true
): TransactionRecord {
  const ticker = payload.ticker.trim().toUpperCase().replace("$", "") || "CASH";
  const ts = payload.timestamp || new Date().toISOString();
  const shares = Number(payload.shares) || 0;
  const priceUsd = Number(payload.price_usd) || 0;
  const fx = Number(payload.fx_rate) || DEFAULT_USD_THB_RATE;
  const feeUsd = Number(payload.fee_usd) || 0;
  const amountUsd =
    Number(payload.amount_usd) > 0 ? Number(payload.amount_usd) : round(shares * priceUsd, 2);
  const amountThb =
    Number(payload.amount_thb) > 0 ? Number(payload.amount_thb) : round(amountUsd * fx, 2);

  const rec: TransactionRecord = {
    id: st.next_tx_id++,
    timestamp: ts,
    ticker,
    action: payload.action,
    shares: round(shares, 7),
    price_usd: round(priceUsd, 4),
    amount_usd: round(amountUsd, 2),
    amount_thb: round(amountThb, 2),
    fx_rate: round(fx, 4),
    fee_usd: round(feeUsd, 4),
    used_free_trade: Boolean(payload.used_free_trade),
    source: payload.source || "manual",
    notes: payload.notes || "",
  };
  st.transactions.unshift(rec);

  if (payload.action === "BUY" && shares > 0) {
    const existing = st.holdings.find((h) => h.ticker === ticker);
    if (existing) {
      const oldCostUsd = existing.shares * existing.avg_cost_usd;
      const newCostUsd = shares * priceUsd;
      const totShares = existing.shares + shares;
      const newAvgCost = totShares > 0 ? (oldCostUsd + newCostUsd) / totShares : priceUsd;
      const oldCostThb = oldCostUsd * existing.avg_fx_rate;
      const newCostThb = newCostUsd * fx;
      const newAvgFx =
        oldCostUsd + newCostUsd > 0
          ? (oldCostThb + newCostThb) / (oldCostUsd + newCostUsd)
          : fx;
      existing.shares = round(totShares, 7);
      existing.avg_cost_usd = round(newAvgCost, 4);
      existing.avg_fx_rate = round(newAvgFx, 4);
    } else {
      st.holdings.push({
        ticker,
        shares: round(shares, 7),
        avg_cost_usd: round(priceUsd, 4),
        avg_fx_rate: round(fx, 4),
        notes: payload.notes || "",
      });
    }
    if (updateCash) {
      const needUsd = amountUsd + feeUsd;
      if (st.cash.usd_fcd_balance >= needUsd) {
        st.cash.usd_fcd_balance = round(st.cash.usd_fcd_balance - needUsd, 2);
      } else {
        const remUsd = needUsd - st.cash.usd_fcd_balance;
        st.cash.usd_fcd_balance = 0;
        st.cash.thb_balance = round(Math.max(0, st.cash.thb_balance - remUsd * fx), 2);
      }
    }
    if (payload.used_free_trade && st.settings.free_trades_remaining > 0) {
      st.settings.free_trades_remaining -= 1;
    }
  } else if (payload.action === "SELL" && shares > 0) {
    const existing = st.holdings.find((h) => h.ticker === ticker);
    if (existing) {
      existing.shares = round(Math.max(0, existing.shares - shares), 7);
      if (existing.shares < 1e-6) {
        st.holdings = st.holdings.filter((h) => h.ticker !== ticker);
      }
    }
    if (updateCash) {
      st.cash.usd_fcd_balance = round(
        st.cash.usd_fcd_balance + Math.max(0, amountUsd - feeUsd),
        2
      );
    }
    if (payload.used_free_trade && st.settings.free_trades_remaining > 0) {
      st.settings.free_trades_remaining -= 1;
    }
  } else if (payload.action === "DEPOSIT_THB") {
    if (updateCash) st.cash.thb_balance = round(st.cash.thb_balance + amountThb, 2);
  } else if (payload.action === "WITHDRAW_THB") {
    if (updateCash) st.cash.thb_balance = round(Math.max(0, st.cash.thb_balance - amountThb), 2);
  } else if (payload.action === "DIVIDEND") {
    if (updateCash) st.cash.usd_fcd_balance = round(st.cash.usd_fcd_balance + amountUsd, 2);
  }

  return rec;
}

async function buildSnapshotInternal(
  forceRefresh = false
): Promise<{ snapshot: PortfolioSnapshot; allCards: Record<string, StockScoreCard> }> {
  const st = loadState();
  const { rate: usdThbRate, source: fxSource } = await getUsdThbRate(forceRefresh);

  const heldTickers = st.holdings.map((h) => h.ticker);
  const uniTickers = st.universe.filter((u) => u.enabled !== false).map((u) => u.ticker);
  const allTickers = Array.from(new Set([...heldTickers, ...uniTickers])).sort();

  const fundamentalsMap = await getBatchFundamentals(allTickers, forceRefresh);
  const allCards: Record<string, StockScoreCard> = {};
  for (const [t, f] of Object.entries(fundamentalsMap)) {
    allCards[t] = scoreStock(f, st.settings);
  }

  const heldCards = heldTickers.map((t) => allCards[t]).filter(Boolean);
  const { weights: targetWeights, effCashPct } = computeTargetWeights(heldCards, st.settings);

  let totalEquityUsd = 0;
  let totalCostBasisUsd = 0;
  let totalCostBasisThb = 0;
  const mvByTicker: Record<string, number> = {};

  for (const h of st.holdings) {
    const price = allCards[h.ticker]?.price_usd ?? h.avg_cost_usd;
    const mvUsd = h.shares * price;
    const cbUsd = h.shares * h.avg_cost_usd;
    const cbThb = cbUsd * h.avg_fx_rate;
    mvByTicker[h.ticker] = mvUsd;
    totalEquityUsd += mvUsd;
    totalCostBasisUsd += cbUsd;
    totalCostBasisThb += cbThb;
  }

  const totalCashUsd = st.cash.usd_fcd_balance + st.cash.thb_balance / usdThbRate;
  const totalCashThb = st.cash.thb_balance + st.cash.usd_fcd_balance * usdThbRate;
  const totalPortfolioUsd = totalEquityUsd + totalCashUsd;
  const totalPortfolioThb = totalPortfolioUsd * usdThbRate;
  const totalEquityThb = totalEquityUsd * usdThbRate;

  const enriched: EnrichedHolding[] = [];
  const sectorExposure: Record<string, { current_pct: number; target_pct: number }> = {};
  let wGrowth = 0;
  let wValue = 0;
  let wQuality = 0;
  let wComp = 0;
  let maxAbsDrift = 0;
  let totalAbsDrift = 0;
  const breakdownTickers: string[] = [];
  const overheatedTickers: string[] = [];

  for (const h of st.holdings) {
    const sc = allCards[h.ticker];
    if (!sc) continue;
    const mvUsd = mvByTicker[h.ticker];
    const mvThb = mvUsd * usdThbRate;
    const cbUsd = h.shares * h.avg_cost_usd;
    const cbThb = cbUsd * h.avg_fx_rate;
    const pnlUsd = mvUsd - cbUsd;
    const pnlThb = mvThb - cbThb;
    const pnlPct = cbUsd > 0 ? (pnlUsd / cbUsd) * 100.0 : 0;

    const curW = totalPortfolioUsd > 0 ? (mvUsd / totalPortfolioUsd) * 100.0 : 0;
    const tgtW = targetWeights[h.ticker] ?? 0;
    const drift = curW - tgtW;
    maxAbsDrift = Math.max(maxAbsDrift, Math.abs(drift));
    totalAbsDrift += Math.abs(drift);

    const eqShare = totalEquityUsd > 0 ? mvUsd / totalEquityUsd : 0;
    wGrowth += eqShare * sc.growth_score;
    wValue += eqShare * sc.value_score;
    wQuality += eqShare * sc.quality_score;
    wComp += eqShare * sc.composite_score;

    if (sc.fundamental_breakdown) breakdownTickers.push(h.ticker);
    if (sc.valuation_regime === "OVERHEATED" && drift > 1.5) overheatedTickers.push(h.ticker);

    if (!sectorExposure[sc.sector]) {
      sectorExposure[sc.sector] = { current_pct: 0, target_pct: 0 };
    }
    sectorExposure[sc.sector].current_pct = round(sectorExposure[sc.sector].current_pct + curW, 2);
    sectorExposure[sc.sector].target_pct = round(sectorExposure[sc.sector].target_pct + tgtW, 2);

    enriched.push({
      ticker: h.ticker,
      name: sc.name,
      sector: sc.sector,
      shares: round(h.shares, 6),
      avg_cost_usd: round(h.avg_cost_usd, 4),
      avg_fx_rate: round(h.avg_fx_rate, 4),
      price_usd: sc.price_usd,
      market_value_usd: round(mvUsd, 2),
      market_value_thb: round(mvThb, 2),
      cost_basis_usd: round(cbUsd, 2),
      cost_basis_thb: round(cbThb, 2),
      unrealized_pnl_usd: round(pnlUsd, 2),
      unrealized_pnl_thb: round(pnlThb, 2),
      unrealized_pnl_pct: round(pnlPct, 2),
      current_weight_pct: round(curW, 2),
      target_weight_pct: round(tgtW, 2),
      drift_pct: round(drift, 2),
      scorecard: sc,
      notes: h.notes || "",
    });
  }

  enriched.sort((a, b) => b.market_value_usd - a.market_value_usd);

  const currentCashPct = totalPortfolioUsd > 0 ? (totalCashUsd / totalPortfolioUsd) * 100.0 : 100.0;

  const heldSet = new Set(heldTickers);
  const rotationCandidates: RotationCandidate[] = [];
  if (enriched.length > 0) {
    const weakest = enriched.reduce((a, b) =>
      a.scorecard.composite_score <= b.scorecard.composite_score ? a : b
    );
    const watchlistCards = Object.values(allCards)
      .filter(
        (sc) =>
          !heldSet.has(sc.ticker) &&
          !sc.fundamental_breakdown &&
          (sc.action_signal === "STRONG_BUY" || sc.action_signal === "ACCUMULATE")
      )
      .sort((a, b) => b.composite_score - a.composite_score);

    for (const cand of watchlistCards.slice(0, 4)) {
      const adv = round(cand.composite_score - weakest.scorecard.composite_score, 1);
      if (adv >= 6.0) {
        rotationCandidates.push({
          buy_ticker: cand.ticker,
          buy_name: cand.name,
          buy_composite_score: cand.composite_score,
          buy_value_score: cand.value_score,
          buy_growth_score: cand.growth_score,
          buy_margin_of_safety_pct: cand.margin_of_safety_pct,
          replace_ticker: weakest.ticker,
          replace_composite_score: weakest.scorecard.composite_score,
          score_advantage: adv,
          reason: `${cand.ticker} scores +${adv.toFixed(1)} pts higher than ${weakest.ticker} (Value ${cand.value_score.toFixed(
            0
          )}, Growth ${cand.growth_score.toFixed(0)}, PEG ${(cand.computed_peg ?? 0).toFixed(2)}, MoS ${
            cand.margin_of_safety_pct >= 0 ? "+" : ""
          }${cand.margin_of_safety_pct.toFixed(1)}%)`,
        });
      }
    }
  }

  const reasons: string[] = [];
  if (breakdownTickers.length > 0) {
    reasons.push(`Fundamental breakdown alert on ${breakdownTickers.join(", ")}`);
  }
  if (maxAbsDrift >= st.settings.drift_threshold_pct) {
    reasons.push(
      `Max drift ${maxAbsDrift.toFixed(1)}% exceeds ±${st.settings.drift_threshold_pct.toFixed(1)}% guardrail`
    );
  }
  if (overheatedTickers.length > 0) {
    reasons.push(`Overheated valuation trim zone on ${overheatedTickers.join(", ")}`);
  }
  if (currentCashPct > effCashPct + 4.0 && totalCashThb >= st.settings.min_order_thb) {
    reasons.push(
      `Idle cash (${currentCashPct.toFixed(1)}%) exceeds target buffer (${effCashPct.toFixed(1)}%)`
    );
  }

  const sources = new Set(heldTickers.map((t) => allCards[t]?.data_source).filter(Boolean));
  let srcSummary = "offline_snapshot";
  if (sources.size === 1 && sources.has("live_yfinance")) srcSummary = "live_yfinance";
  else if (sources.has("live_yfinance") || sources.has("cached_yfinance")) srcSummary = "cached_yfinance";

  const totalPnlUsd = totalEquityUsd - totalCostBasisUsd;
  const totalPnlThb = totalEquityThb - totalCostBasisThb;
  const totalPnlPct = totalCostBasisUsd > 0 ? (totalPnlUsd / totalCostBasisUsd) * 100.0 : 0;

  const lifetime = computeLifetimePerformance(st.transactions, enriched, usdThbRate);

  // Seed one initial alert on first run if empty
  if (st.alerts.length === 0 && enriched.length > 0) {
    runAlertEvaluation(st, enriched, maxAbsDrift, reasons);
    saveState(st);
  }

  const snapshot: PortfolioSnapshot = {
    as_of: new Date().toISOString(),
    connection: getPublicConnection(st),
    lifetime,
    usd_thb_rate: round(usdThbRate, 4),
    fx_source: fxSource,
    data_source_summary: srcSummary,
    total_equity_usd: round(totalEquityUsd, 2),
    total_equity_thb: round(totalEquityThb, 2),
    cash_thb: round(st.cash.thb_balance, 2),
    cash_usd_fcd: round(st.cash.usd_fcd_balance, 2),
    total_cash_usd: round(totalCashUsd, 2),
    total_cash_thb: round(totalCashThb, 2),
    total_portfolio_usd: round(totalPortfolioUsd, 2),
    total_portfolio_thb: round(totalPortfolioThb, 2),
    total_cost_basis_usd: round(totalCostBasisUsd, 2),
    total_cost_basis_thb: round(totalCostBasisThb, 2),
    total_unrealized_pnl_usd: round(totalPnlUsd, 2),
    total_unrealized_pnl_thb: round(totalPnlThb, 2),
    total_unrealized_pnl_pct: round(totalPnlPct, 2),
    current_cash_pct: round(currentCashPct, 2),
    effective_target_cash_pct: round(effCashPct, 2),
    weighted_growth_score: round(wGrowth, 1),
    weighted_value_score: round(wValue, 1),
    weighted_quality_score: round(wQuality, 1),
    weighted_composite_score: round(wComp, 1),
    max_abs_drift_pct: round(maxAbsDrift, 2),
    total_abs_drift_pct: round(totalAbsDrift, 2),
    rebalance_recommended: reasons.length > 0,
    rebalance_reason:
      reasons.length > 0 ? reasons.join("; ") : "Portfolio is cleanly aligned within guardrails.",
    sector_exposure: sectorExposure,
    holdings: enriched,
    rotation_candidates: rotationCandidates,
    settings: { ...st.settings },
  };

  return { snapshot, allCards };
}

function runAlertEvaluation(
  st: NativeDbState,
  holdings: EnrichedHolding[],
  maxAbsDrift: number,
  reasons: string[]
): number {
  let triggered = 0;
  const now = new Date().toISOString();
  const pushAlert = (
    severity: "INFO" | "WARNING" | "CRITICAL",
    alertType: string,
    ticker: string,
    title: string,
    message: string
  ) => {
    const exists = st.alerts.some(
      (a) => !a.acknowledged && a.alert_type === alertType && a.ticker === ticker
    );
    if (exists) return;
    st.alerts.unshift({
      id: st.next_alert_id++,
      created_at: now,
      severity,
      alert_type: alertType,
      ticker,
      title,
      message,
      acknowledged: false,
    });
    triggered += 1;
  };

  for (const h of holdings) {
    const sc = h.scorecard;
    if (sc.fundamental_breakdown) {
      pushAlert(
        "CRITICAL",
        "FUNDAMENTAL_BREAKDOWN",
        h.ticker,
        `Breakdown: ${h.ticker}`,
        sc.breakdown_reasons.join("; ")
      );
    } else if (sc.valuation_regime === "OVERHEATED" && h.drift_pct > 1.5) {
      pushAlert(
        "WARNING",
        "OVERHEATED_TRIM",
        h.ticker,
        `ราคาตึงตัว: ${h.ticker} (MoS ${sc.margin_of_safety_pct.toFixed(1)}%)`,
        `สัดส่วนเกินเป้า +${h.drift_pct.toFixed(1)}% และเข้าโซน Overheated ควรพิจารณาแบ่งขายทำกำไร`
      );
    } else if (Math.abs(h.drift_pct) >= st.settings.drift_threshold_pct) {
      pushAlert(
        "WARNING",
        "DRIFT_BREACH",
        h.ticker,
        `Drift เกินกรอบ: ${h.ticker} (${h.drift_pct > 0 ? "+" : ""}${h.drift_pct.toFixed(1)}%)`,
        `สัดส่วนปัจจุบัน ${h.current_weight_pct.toFixed(1)}% เทียบเป้าหมาย ${h.target_weight_pct.toFixed(1)}%`
      );
    } else if (sc.valuation_regime === "DEEP_GARP_VALUE" && h.drift_pct < -1.5) {
      pushAlert(
        "INFO",
        "DEEP_GARP_BUY",
        h.ticker,
        `โอกาสสะสม GARP: ${h.ticker}`,
        `Margin of Safety +${sc.margin_of_safety_pct.toFixed(1)}% และสัดส่วนยังต่ำกว่าเป้า ${Math.abs(
          h.drift_pct
        ).toFixed(1)}%`
      );
    }
  }

  if (triggered === 0 && reasons.length === 0 && maxAbsDrift < st.settings.drift_threshold_pct) {
    pushAlert(
      "INFO",
      "PORTFOLIO_HEALTHY",
      "PORTFOLIO",
      "พอร์ตอยู่ในกรอบสมดุล",
      `Max Drift ${maxAbsDrift.toFixed(1)}% (กรอบ ±${st.settings.drift_threshold_pct}%)`
    );
  }
  st.alerts = st.alerts.slice(0, 60);
  return triggered;
}

export const localStore = {
  async getSnapshot(refresh = false): Promise<PortfolioSnapshot> {
    const { snapshot } = await buildSnapshotInternal(refresh);
    return snapshot;
  },

  async updateCash(thbBalance: number, usdFcdBalance: number) {
    const st = loadState();
    st.cash = {
      thb_balance: Math.max(0, round(thbBalance, 2)),
      usd_fcd_balance: Math.max(0, round(usdFcdBalance, 2)),
      updated_at: new Date().toISOString(),
    };
    saveState(st);
    return st.cash;
  },

  async upsertHolding(payload: {
    ticker: string;
    shares: number;
    avg_cost_usd: number;
    avg_fx_rate: number;
    notes?: string;
  }) {
    const st = loadState();
    const tk = payload.ticker.trim().toUpperCase().replace("$", "");
    const idx = st.holdings.findIndex((h) => h.ticker === tk);
    const rec: RawHoldingRecord = {
      ticker: tk,
      shares: round(payload.shares, 6),
      avg_cost_usd: round(payload.avg_cost_usd, 4),
      avg_fx_rate: round(payload.avg_fx_rate, 4),
      notes: payload.notes || "",
    };
    if (idx >= 0) st.holdings[idx] = rec;
    else st.holdings.push(rec);
    st.connection.is_sample = false;
    st.connection.last_synced_at = new Date().toISOString();
    saveState(st);
    return rec;
  },

  async bulkSaveDimeHoldings(payload: {
    holdings: {
      ticker: string;
      shares: number;
      avg_cost_usd: number;
      avg_fx_rate: number;
      notes?: string;
    }[];
    thb_balance?: number;
    usd_fcd_balance?: number;
    connection_method?: string;
  }) {
    const st = loadState();
    st.holdings = payload.holdings.map((h) => ({
      ticker: h.ticker.trim().toUpperCase().replace("$", ""),
      shares: round(h.shares, 6),
      avg_cost_usd: round(h.avg_cost_usd, 4),
      avg_fx_rate: round(h.avg_fx_rate, 4),
      notes: h.notes || "",
    }));
    if (payload.thb_balance !== undefined) st.cash.thb_balance = Math.max(0, round(payload.thb_balance, 2));
    if (payload.usd_fcd_balance !== undefined) {
      st.cash.usd_fcd_balance = Math.max(0, round(payload.usd_fcd_balance, 2));
    }
    st.connection.is_sample = false;
    st.connection.connection_method = payload.connection_method || "direct_dime_us";
    st.connection.last_synced_at = new Date().toISOString();
    saveState(st);
    // Warm cache
    await getBatchFundamentals(st.holdings.map((h) => h.ticker), false);
    return { status: "synced", holdings_saved: st.holdings.length };
  },

  async smartPasteDime(rawText: string): Promise<ImportPreviewResult> {
    const st = loadState();
    const { rate: fx } = await getUsdThbRate(false);
    const priceLookup: Record<string, number> = {};
    for (const [k, v] of Object.entries(OFFLINE_FUNDAMENTALS)) priceLookup[k] = v.price_usd;
    for (const [k, v] of Object.entries(st.market_cache)) priceLookup[k] = v.price_usd;
    return parseDimePastedText(rawText, fx, priceLookup);
  },

  async parseDimeScreenshot(file: File, geminiApiKey = ""): Promise<ImportPreviewResult> {
    const { rate: fx } = await getUsdThbRate(false);
    const b64 = await fileToBase64(file);
    return parseDimeScreenshotWithGemini(b64, file.name, geminiApiKey, fx);
  },

  async previewImport(file: File, password = ""): Promise<ImportPreviewResult> {
    const { rate: fx } = await getUsdThbRate(false);
    const lower = file.name.toLowerCase();
    if (lower.endsWith(".pdf")) {
      const b64 = await fileToBase64(file);
      const res = await nativeExtractPdfText(b64, password);
      if (!res.ok) {
        return {
          filename: file.name,
          format_detected: "dime_pdf",
          rows: [],
          warnings: [
            res.error ||
              "PDF ล็อกรหัสผ่าน (KKP Dime! ใช้วันเดือนปีเกิด 8 หลัก DDMMYYYY ค.ศ. หรือ พ.ศ. ก็ได้ ระบบแปลงให้อัตโนมัติ)",
          ],
          raw_text_sample: "",
        };
      }
      return parseDimePdfText(res.text, file.name, fx);
    }
    if (lower.endsWith(".eml")) {
      const b64 = await fileToBase64(file);
      const res = await nativeExtractEmlText(b64, password);
      const rows: ParsedImportRow[] = [];
      const warnings = [...(res.warnings || [])];
      const samples: string[] = [];
      for (const item of res.texts || []) {
        const parsed = parseDimePdfText(item.text, item.filename || file.name, fx);
        rows.push(...parsed.rows);
        if (parsed.raw_text_sample) samples.push(parsed.raw_text_sample);
      }
      return {
        filename: file.name,
        format_detected: "dime_pdf",
        rows: dedupeImportRows(rows),
        warnings,
        raw_text_sample: samples.join("\n").slice(0, 1000),
      };
    }
    const text = await file.text();
    return parseCsvText(text, file.name, fx);
  },

  async commitImport(
    rows: ParsedImportRow[],
    replaceExisting: boolean,
    updateCash: boolean,
    opts?: { connection_method?: string; cash_thb?: number | null; cash_usd_fcd?: number | null }
  ) {
    const st = loadState();
    if (replaceExisting) {
      st.holdings = [];
      st.transactions = [];
    }
    let imported = 0;
    for (const r of rows) {
      if (r.action === "HOLDING") {
        const tk = r.ticker.trim().toUpperCase();
        const idx = st.holdings.findIndex((h) => h.ticker === tk);
        const rec: RawHoldingRecord = {
          ticker: tk,
          shares: round(r.shares, 6),
          avg_cost_usd: round(r.price_usd, 4),
          avg_fx_rate: round(r.fx_rate || DEFAULT_USD_THB_RATE, 4),
          notes: r.notes || "",
        };
        if (idx >= 0) st.holdings[idx] = rec;
        else st.holdings.push(rec);
      } else {
        recordTxInternal(
          st,
          {
            timestamp: `${r.date}T14:30:00+00:00`,
            ticker: r.ticker,
            action: r.action,
            shares: r.shares,
            price_usd: r.price_usd,
            amount_usd: r.amount_usd,
            amount_thb: r.amount_thb,
            fx_rate: r.fx_rate,
            fee_usd: r.fee_usd,
            used_free_trade: r.fee_usd === 0,
            source: "dime_import",
            notes: r.notes,
          },
          updateCash
        );
      }
      imported += 1;
    }

    if (opts?.cash_thb !== null && opts?.cash_thb !== undefined) {
      st.cash.thb_balance = Math.max(0, round(opts.cash_thb, 2));
    }
    if (opts?.cash_usd_fcd !== null && opts?.cash_usd_fcd !== undefined) {
      st.cash.usd_fcd_balance = Math.max(0, round(opts.cash_usd_fcd, 2));
    }
    st.connection.is_sample = false;
    st.connection.connection_method = opts?.connection_method || "pdf_csv";
    st.connection.last_synced_at = new Date().toISOString();
    saveState(st);
    return { status: "committed", rows_imported: imported };
  },

  async imapPreview(
    payload: {
      email_address: string;
      app_password: string;
      imap_host: string;
      pdf_password: string;
      lookback_days: number;
    },
    internalOpts?: {
      incremental?: boolean;
      knownMessageIds?: string[];
      sinceEpochMs?: number;
    }
  ): Promise<
    ImapSyncResponse & {
      _new_message_ids?: string[];
      _max_email_epoch_ms?: number;
      _partial_aborted?: boolean;
    }
  > {
    const st = loadState();
    const email = payload.email_address.trim() || st.connection.imap_email;
    const appPassword = (payload.app_password || st.connection.imap_app_password).replace(/\s+/g, "");
    const pdfPassword = payload.pdf_password.trim() || st.connection.pdf_password;
    const imapHost = payload.imap_host.trim() || st.connection.imap_host || "imap.gmail.com";

    if (!email || !appPassword) {
      throw new Error("กรุณาระบุอีเมลและ App Password เพื่อเชื่อมต่อกล่องจดหมาย Dime!");
    }

    const { rate: fx } = await getUsdThbRate(false);
    const nativeRes = await nativeSyncImapEmails({
      email,
      appPassword,
      imapHost,
      imapPort: 993,
      pdfPassword,
      lookbackDays: payload.lookback_days,
      knownMessageIds: internalOpts?.incremental ? internalOpts.knownMessageIds || [] : [],
      sinceEpochMs: internalOpts?.incremental ? internalOpts.sinceEpochMs || 0 : 0,
    });

    const rows: ParsedImportRow[] = [];
    const warnings = [...(nativeRes.warnings || [])];
    const pdfWarnings: string[] = [];

    // Parse ONLY official US Offshore PDF attachments from IMAP (never Thai SET/THB or HTML prose!)
    for (const item of nativeRes.extracted_texts || []) {
      if (!item.is_pdf) continue;
      const parsed = parseDimePdfText(item.text, item.filename, fx, {
        fallbackDate: item.received_date,
        allowLooseFallback: false,
      });
      rows.push(...parsed.rows);
      if (parsed.format_detected !== "non_us_skipped" && parsed.rows.length === 0) {
        for (const w of parsed.warnings) {
          if (!pdfWarnings.includes(w)) pdfWarnings.push(w);
        }
      }
    }
    if (rows.length === 0 && (nativeRes.emails_scanned || 0) > 0) {
      for (const w of pdfWarnings) {
        if (!warnings.includes(w)) warnings.push(w);
      }
    }

    const deduped = dedupeImportRows(rows).sort((a, b) => {
      if (a.date !== b.date) return a.date.localeCompare(b.date);
      const rank = (act: string) => (act === "HOLDING" ? 0 : act === "BUY" ? 1 : 2);
      return rank(a.action) - rank(b.action);
    });

    const holdingDates = deduped
      .filter((r) => r.action === "HOLDING")
      .map((r) => r.date)
      .sort();
    const latestStmtDate = holdingDates.length > 0 ? holdingDates[holdingDates.length - 1] : null;

    return {
      status: nativeRes.status,
      emails_scanned: nativeRes.emails_scanned,
      skipped_already_synced: nativeRes.skipped_already_synced || 0,
      statement_anchor_date: latestStmtDate,
      matched_subjects: nativeRes.matched_subjects,
      rows: deduped,
      warnings: warnings.slice(0, 10),
      _new_message_ids: nativeRes.new_message_ids || [],
      _max_email_epoch_ms: nativeRes.max_email_epoch_ms || 0,
      _partial_aborted: Boolean(nativeRes.partial_aborted),
    };
  },

  async imapSync(payload: {
    email_address: string;
    app_password: string;
    imap_host: string;
    pdf_password: string;
    lookback_days: number;
    save_credentials: boolean;
    enable_auto_sync: boolean;
    replace_existing: boolean;
  }): Promise<ImapSyncResponse> {
    const st = loadState();
    const email = payload.email_address.trim() || st.connection.imap_email;
    const appPassword = (payload.app_password || st.connection.imap_app_password).replace(/\s+/g, "");
    const pdfPassword = payload.pdf_password.trim() || st.connection.pdf_password;
    const imapHost = payload.imap_host.trim() || st.connection.imap_host || "imap.gmail.com";

    // Incremental fast sync whenever we already have synced IDs and user did NOT request full reset
    const syncMeta = st.imap_sync_state || {
      sync_schema_version: 0,
      synced_message_ids: [],
      last_sync_epoch_ms: 0,
      latest_statement_date: "",
      latest_statement_holdings: [],
    };
    const needsCleanRebuild =
      payload.replace_existing || (syncMeta.sync_schema_version || 0) < 8;
    const canIncremental =
      !needsCleanRebuild &&
      !st.connection.is_sample &&
      syncMeta.synced_message_ids.length > 0 &&
      syncMeta.last_sync_epoch_ms > 0;
    const safetyOverlapMs = 7 * 24 * 60 * 60 * 1000; // 7-day overlap for late-delivered statements

    const res = await this.imapPreview(
      {
        email_address: email,
        app_password: appPassword,
        imap_host: imapHost,
        pdf_password: pdfPassword,
        lookback_days: payload.lookback_days,
      },
      canIncremental
        ? {
            incremental: true,
            knownMessageIds: syncMeta.synced_message_ids,
            sinceEpochMs: Math.max(0, syncMeta.last_sync_epoch_ms - safetyOverlapMs),
          }
        : { incremental: false }
    );

    if (res.status !== "ok") return res;

    // Reload fresh state after imapPreview (which may update FX cache)
    const freshSt = loadState();
    if (!freshSt.imap_sync_state) {
      freshSt.imap_sync_state = {
        synced_message_ids: [],
        last_sync_epoch_ms: 0,
        latest_statement_date: "",
        latest_statement_holdings: [],
      };
    }

    if (payload.save_credentials) {
      freshSt.connection.imap_email = email;
      freshSt.connection.imap_host = imapHost;
      freshSt.connection.imap_app_password = appPassword;
      freshSt.connection.pdf_password = pdfPassword;
      freshSt.connection.has_imap_password = Boolean(appPassword);
      freshSt.connection.has_pdf_password = Boolean(pdfPassword);
      freshSt.connection.imap_auto_sync = payload.enable_auto_sync;
    }

    if (needsCleanRebuild) {
      if (
        freshSt.connection.is_sample ||
        (freshSt.cash.thb_balance === 15000 && freshSt.cash.usd_fcd_balance === 150)
      ) {
        freshSt.cash.thb_balance = 0;
        freshSt.cash.usd_fcd_balance = 0;
        freshSt.cash.updated_at = new Date().toISOString();
      }
      freshSt.holdings = [];
      freshSt.transactions = [];
      freshSt.imap_sync_state.synced_message_ids = [];
      freshSt.imap_sync_state.latest_statement_date = "";
      freshSt.imap_sync_state.latest_statement_holdings = [];
    }

    const tradeRows = res.rows.filter((r) => r.action === "BUY" || r.action === "SELL");
    const holdingRows = res.rows.filter((r) => r.action === "HOLDING");
    const dividendRows = res.rows.filter((r) => r.action === "DIVIDEND");
    let committed = 0;

    // 1. Always merge all unique BUY/SELL confirmations into transaction ledger (for Lifetime P&L)
    const existingKeys = new Set(
      freshSt.transactions.map((t) => {
        const refMatch = /#(\S+)/.exec(t.notes || "");
        const refPart = refMatch ? `|ref:${refMatch[1]}` : "";
        return `${t.timestamp.slice(0, 10)}|${t.ticker}|${t.action}|${Number(t.shares).toFixed(6)}${refPart}`;
      })
    );

    const sortedTrades = [...tradeRows].sort((a, b) => {
      if (a.date !== b.date) return a.date.localeCompare(b.date);
      if (a.action !== b.action) return a.action === "BUY" ? -1 : 1;
      return (a.ref_id || "").localeCompare(b.ref_id || "");
    });

    for (const r of sortedTrades) {
      const refMatch = /#(\S+)/.exec(r.notes || "");
      const refPart = refMatch ? `|ref:${refMatch[1]}` : "";
      const key = `${r.date}|${r.ticker}|${r.action}|${r.shares.toFixed(6)}${refPart}`;
      if (existingKeys.has(key)) continue;
      freshSt.transactions.unshift({
        id: freshSt.next_tx_id++,
        timestamp: `${r.date}T14:30:00+00:00`,
        ticker: r.ticker,
        action: r.action === "SELL" ? "SELL" : "BUY",
        shares: round(r.shares, 7),
        price_usd: round(r.price_usd, 4),
        amount_usd: round(r.amount_usd, 2),
        amount_thb: round(r.amount_thb, 2),
        fx_rate: round(r.fx_rate, 4),
        fee_usd: round(r.fee_usd, 4),
        used_free_trade: r.fee_usd === 0,
        source: "dime_gmail_imap",
        notes: r.notes,
      });
      existingKeys.add(key);
      committed += 1;
    }

    // 2. If any Monthly Statement PDFs arrived, anchor to the LATEST official Monthly Statement date
    let updatedStatement = false;
    if (holdingRows.length > 0) {
      const latestDate = holdingRows
        .map((r) => r.date)
        .sort()
        .slice(-1)[0];
      if (!freshSt.imap_sync_state.latest_statement_date || latestDate >= freshSt.imap_sync_state.latest_statement_date) {
        const latestRows = holdingRows.filter((r) => r.date === latestDate);
        const byTk = new Map<string, RawHoldingRecord>();
        for (const r of latestRows) {
          byTk.set(r.ticker, {
            ticker: r.ticker,
            shares: round(r.shares, 7),
            avg_cost_usd: round(r.price_usd, 4),
            avg_fx_rate: round(r.fx_rate, 4),
            notes: r.notes,
          });
        }
        freshSt.imap_sync_state.latest_statement_date = latestDate;
        freshSt.imap_sync_state.latest_statement_holdings = Array.from(byTk.values());
        updatedStatement = true;
        if (committed === 0) committed = byTk.size;

        // Also record cumulative US dividends from this latest Monthly Statement (replacing any older cumulative snapshot)
        const latestDiv = dividendRows.find((r) => r.date === latestDate && r.amount_usd > 0);
        if (latestDiv) {
          freshSt.transactions = freshSt.transactions.filter(
            (t) => !(t.action === "DIVIDEND" && t.source === "dime_stmt_dividend")
          );
          freshSt.transactions.unshift({
            id: freshSt.next_tx_id++,
            timestamp: `${latestDate}T21:00:00+00:00`,
            ticker: "DIVIDENDS",
            action: "DIVIDEND",
            shares: 0,
            price_usd: 0,
            amount_usd: round(latestDiv.amount_usd, 2),
            amount_thb: round(latestDiv.amount_thb, 2),
            fx_rate: round(latestDiv.fx_rate, 4),
            fee_usd: 0,
            used_free_trade: true,
            source: "dime_stmt_dividend",
            notes: latestDiv.notes,
          });
        }
      }
    }

    // 3. Reconcile exact current holdings: Official Latest Statement + strictly post-statement BUY/SELL trades
    if (committed > 0 || updatedStatement || needsCleanRebuild) {
      const stmtDate = freshSt.imap_sync_state.latest_statement_date;
      const stmtHoldings = freshSt.imap_sync_state.latest_statement_holdings || [];
      const allChronoTrades = freshSt.transactions
        .filter((t) => t.action === "BUY" || t.action === "SELL")
        .sort((a, b) => {
          const da = a.timestamp.slice(0, 10);
          const db = b.timestamp.slice(0, 10);
          if (da !== db) return da.localeCompare(db);
          if (a.action !== b.action) return a.action === "BUY" ? -1 : 1;
          return a.id - b.id;
        });

      const working = new Map<string, RawHoldingRecord>();
      if (stmtHoldings.length > 0 && stmtDate) {
        for (const h of stmtHoldings) {
          working.set(h.ticker, { ...h });
        }
      }

      const tradesToApply =
        stmtHoldings.length > 0 && stmtDate
          ? allChronoTrades.filter((t) => t.timestamp.slice(0, 10) > stmtDate)
          : allChronoTrades;

      for (const t of tradesToApply) {
        const tk = t.ticker.trim().toUpperCase();
        const sh = Number(t.shares) || 0;
        const px = Number(t.price_usd) || 0;
        const fx = Number(t.fx_rate) || DEFAULT_USD_THB_RATE;
        if (sh <= 0) continue;

        if (t.action === "BUY") {
          const cur = working.get(tk);
          if (cur) {
            const oldCostUsd = cur.shares * cur.avg_cost_usd;
            const newCostUsd = sh * px;
            const totSh = cur.shares + sh;
            const newAvg = totSh > 0 ? (oldCostUsd + newCostUsd) / totSh : px;
            const oldCostThb = oldCostUsd * cur.avg_fx_rate;
            const newCostThb = newCostUsd * fx;
            const newFx =
              oldCostUsd + newCostUsd > 0 ? (oldCostThb + newCostThb) / (oldCostUsd + newCostUsd) : fx;
            cur.shares = round(totSh, 7);
            cur.avg_cost_usd = round(newAvg, 4);
            cur.avg_fx_rate = round(newFx, 4);
          } else {
            working.set(tk, {
              ticker: tk,
              shares: round(sh, 7),
              avg_cost_usd: round(px, 4),
              avg_fx_rate: round(fx, 4),
              notes: t.notes || "",
            });
          }
        } else if (t.action === "SELL") {
          const cur = working.get(tk);
          if (cur) {
            const rem = round(Math.max(0, cur.shares - sh), 7);
            if (rem < 1e-6) working.delete(tk);
            else cur.shares = rem;
          }
        }
      }

      if (working.size > 0 || stmtHoldings.length > 0 || allChronoTrades.length > 0) {
        freshSt.holdings = Array.from(working.values()).filter((h) => h.shares >= 1e-6);
        freshSt.connection.is_sample = false;
        freshSt.connection.connection_method = "gmail_imap";
      }
    }

    // 4. Persist synced email Message-IDs + IMAP server max received timestamp (immune to phone clock skew!)
    const mergedIds = new Set<string>(freshSt.imap_sync_state.synced_message_ids || []);
    for (const nid of res._new_message_ids || []) {
      if (nid) mergedIds.add(nid);
    }
    freshSt.imap_sync_state.sync_schema_version = res._partial_aborted ? 7 : 8;
    freshSt.imap_sync_state.synced_message_ids = Array.from(mergedIds).slice(-2500);
    if ((res._max_email_epoch_ms || 0) > (freshSt.imap_sync_state.last_sync_epoch_ms || 0)) {
      freshSt.imap_sync_state.last_sync_epoch_ms = res._max_email_epoch_ms || 0;
    } else if (!freshSt.imap_sync_state.last_sync_epoch_ms) {
      freshSt.imap_sync_state.last_sync_epoch_ms = Date.now();
    }
    freshSt.connection.last_synced_at = new Date().toISOString();
    console.warn(
      `[ChuaiJadSync] emails=${res.emails_scanned} skipped=${res.skipped_already_synced || 0} trades=${tradeRows.length} stmtHoldings=${holdingRows.length} anchor=${freshSt.imap_sync_state.latest_statement_date || "none"} finalHoldings=${freshSt.holdings.length} tickers=${freshSt.holdings.map((h) => `${h.ticker}(${h.shares})`).join(",")}`
    );

    saveState(freshSt);
    return {
      status: res.status,
      emails_scanned: res.emails_scanned,
      skipped_already_synced: res.skipped_already_synced || 0,
      statement_anchor_date: freshSt.imap_sync_state.latest_statement_date || null,
      matched_subjects: res.matched_subjects,
      rows: res.rows,
      warnings: res.warnings,
      committed,
    };
  },

  async syncDimeNow(lookbackDays = 60) {
    const st = loadState();
    let emailsScanned = 0;
    let skippedAlreadySynced = 0;
    let newTradesAdded = 0;
    let anchorDate: string | null = null;
    let emailStatus = "needs_email_setup";
    const warnings: string[] = [];

    if (st.connection.imap_email && st.connection.imap_app_password) {
      try {
        // First time upgrading to v5 (no false THB-header cutoff + Thai statement date + widened confirmation regex)
        const needsInitialAnchor =
          (st.imap_sync_state?.sync_schema_version || 0) < 8 ||
          (st.imap_sync_state?.synced_message_ids?.length || 0) === 0;
        const res = await this.imapSync({
          email_address: st.connection.imap_email,
          app_password: st.connection.imap_app_password,
          imap_host: st.connection.imap_host || "imap.gmail.com",
          pdf_password: st.connection.pdf_password || "",
          lookback_days: needsInitialAnchor ? 1825 : lookbackDays,
          save_credentials: false,
          enable_auto_sync: st.connection.imap_auto_sync,
          replace_existing: needsInitialAnchor,
        });
        emailsScanned = res.emails_scanned;
        skippedAlreadySynced = res.skipped_already_synced || 0;
        newTradesAdded = res.committed || 0;
        anchorDate = res.statement_anchor_date || null;
        emailStatus = res.status === "ok" ? "synced_imap" : res.status;
        warnings.push(...(res.warnings || []));
      } catch (e) {
        emailStatus = "imap_error";
        warnings.push(e instanceof Error ? e.message : "ซิงก์อีเมลไม่สำเร็จ");
      }
    }

    const { snapshot } = await buildSnapshotInternal(true);
    let message: string;
    if (emailStatus === "needs_email_setup") {
      message = `อัปเดตราคาสดแล้ว (FX ฿${snapshot.usd_thb_rate.toFixed(
        2
      )}) · กดตั้งค่าอีเมลครั้งเดียวเพื่อซิงก์ Dime! อัตโนมัติ`;
    } else if (emailStatus === "synced_imap") {
      const skipTxt = skippedAlreadySynced > 0 ? ` · ข้าม ${skippedAlreadySynced} ฉบับเดิม` : "";
      const stmtTxt = anchorDate ? ` · Statement ${anchorDate}` : "";
      if (emailsScanned === 0 && skippedAlreadySynced > 0) {
        message = `อัปเดตล่าสุดแล้ว ไม่มีเมลใหม่ (ข้าม ${skippedAlreadySynced} ฉบับเดิม · FX ฿${snapshot.usd_thb_rate.toFixed(2)})`;
      } else {
        message = `ซิงก์เมลใหม่ ${emailsScanned} ฉบับ (+${newTradesAdded} รายการ${skipTxt}${stmtTxt})`;
      }
    } else {
      message = warnings[0] || "ซิงก์อีเมลไม่สำเร็จ แต่อัปเดตราคาตลาดล่าสุดให้แล้ว";
    }

    return {
      status: emailStatus,
      emails_scanned: emailsScanned,
      new_trades_added: newTradesAdded,
      warnings,
      message,
      usd_thb_rate: snapshot.usd_thb_rate,
    };
  },

  async deleteHolding(ticker: string) {
    const st = loadState();
    const tk = ticker.trim().toUpperCase();
    st.holdings = st.holdings.filter((h) => h.ticker !== tk);
    saveState(st);
    return { deleted: true, ticker: tk };
  },

  async resetPortfolio(action: "clear" | "sample", resetCash = false) {
    const st = loadState();
    if (action === "clear") {
      st.holdings = [];
      st.transactions = [];
      if (resetCash) {
        st.cash.thb_balance = 0;
        st.cash.usd_fcd_balance = 0;
      }
      st.connection.is_sample = false;
      st.connection.connection_method = "manual";
      saveState(st);
      return { status: "cleared" };
    }
    st.holdings = SAMPLE_STARTER_HOLDINGS.map((h) => ({ ...h }));
    st.transactions = [];
    st.cash = { thb_balance: 15000.0, usd_fcd_balance: 150.0, updated_at: new Date().toISOString() };
    st.connection.is_sample = true;
    st.connection.connection_method = "sample";
    saveState(st);
    return { status: "sample_restored" };
  },

  async getTransactions(limit = 100) {
    const st = loadState();
    return { transactions: st.transactions.slice(0, limit) };
  },

  async recordTransaction(payload: {
    ticker: string;
    action: "BUY" | "SELL" | "DEPOSIT_THB" | "WITHDRAW_THB" | "DIVIDEND";
    shares?: number;
    price_usd?: number;
    amount_usd?: number;
    amount_thb?: number;
    fx_rate: number;
    fee_usd?: number;
    used_free_trade?: boolean;
    notes?: string;
  }) {
    const st = loadState();
    const rec = recordTxInternal(st, payload, true);
    st.connection.is_sample = false;
    st.connection.last_synced_at = new Date().toISOString();
    saveState(st);
    return rec;
  },

  async generateRebalancePlan(payload: RebalanceRequestPayload): Promise<RebalancePlan> {
    const { snapshot, allCards } = await buildSnapshotInternal(false);
    const st = loadState();

    const missingRotations = payload.rotation_tickers
      .map((t) => t.trim().toUpperCase())
      .filter((t) => t && !allCards[t]);
    if (missingRotations.length > 0) {
      const extraF = await getBatchFundamentals(missingRotations, false);
      for (const [t, f] of Object.entries(extraF)) {
        allCards[t] = scoreStock(f, st.settings);
      }
    }

    const plan = generateRebalancePlan(snapshot, payload, allCards);
    st.rebalance_plans.unshift({
      plan_id: plan.plan_id,
      created_at: plan.created_at,
      status: "DRAFT",
      plan,
    });
    st.rebalance_plans = st.rebalance_plans.slice(0, 20);
    saveState(st);
    return plan;
  },

  async listPlans() {
    const st = loadState();
    return { plans: st.rebalance_plans.slice(0, 15) };
  },

  async executePlan(planId: string, recordDeposit = true) {
    const st = loadState();
    const entry = st.rebalance_plans.find((p) => p.plan_id === planId);
    if (!entry) throw new Error("ไม่พบแผนปรับพอร์ตนี้");
    if (entry.status === "EXECUTED") throw new Error("แผนนี้ถูกบันทึกไปแล้ว");

    const plan = entry.plan;
    if (recordDeposit && plan.new_deposit_thb > 0) {
      recordTxInternal(
        st,
        {
          ticker: "THB",
          action: "DEPOSIT_THB",
          amount_thb: plan.new_deposit_thb,
          amount_usd: round(plan.new_deposit_thb / plan.usd_thb_rate, 2),
          fx_rate: plan.usd_thb_rate,
          source: "rebalance_plan",
          notes: `Deposit for Dime! plan ${plan.plan_id}`,
        },
        true
      );
    }

    let count = 0;
    for (const tk of plan.tickets) {
      recordTxInternal(
        st,
        {
          ticker: tk.ticker,
          action: tk.action,
          shares: tk.estimated_shares,
          price_usd: tk.price_usd,
          amount_usd: tk.amount_usd,
          amount_thb: tk.amount_thb,
          fx_rate: plan.usd_thb_rate,
          fee_usd: round(tk.commission_usd + tk.regulatory_fee_usd, 4),
          used_free_trade: tk.used_free_trade,
          source: "rebalance_plan",
          notes: `Executed from plan ${plan.plan_id}: ${tk.reason.slice(0, 120)}`,
        },
        true
      );
      count += 1;
    }

    entry.status = "EXECUTED";
    entry.plan.status = "EXECUTED";
    st.connection.is_sample = false;
    st.connection.last_synced_at = new Date().toISOString();
    saveState(st);
    return { status: "EXECUTED", transactions_recorded: count };
  },

  async getScreener(refresh = false) {
    const st = loadState();
    const heldSet = new Set(st.holdings.map((h) => h.ticker));
    const uniTickers = Array.from(
      new Set([...st.universe.map((u) => u.ticker), ...Array.from(heldSet)])
    ).sort();
    const fmap = await getBatchFundamentals(uniTickers, refresh);
    const items: StockScoreCard[] = Object.values(fmap)
      .map((f) => ({
        ...scoreStock(f, st.settings),
        is_held: heldSet.has(f.ticker),
      }))
      .sort((a, b) => b.composite_score - a.composite_score);
    return { count: items.length, stocks: items };
  },

  async addTickerToUniverse(ticker: string) {
    const st = loadState();
    const t = ticker.trim().toUpperCase().replace("$", "");
    if (!t || t.length > 10) throw new Error("ชื่อหุ้นไม่ถูกต้อง");
    const fmap = await getBatchFundamentals([t], true);
    const f = fmap[t];
    if (!st.universe.some((u) => u.ticker === t)) {
      st.universe.push({ ticker: t, name: f.name, sector: f.sector, enabled: true });
      saveState(st);
    }
    return { added: t, scorecard: scoreStock(f, st.settings) };
  },

  async removeTickerFromUniverse(ticker: string) {
    const st = loadState();
    const t = ticker.trim().toUpperCase();
    if (st.holdings.some((h) => h.ticker === t)) {
      throw new Error(`${t} ยังอยู่ในพอร์ตของคุณ กรุณาลบออกจากพอร์ตก่อน`);
    }
    st.universe = st.universe.filter((u) => u.ticker !== t);
    saveState(st);
    return { deleted: true, ticker: t };
  },

  async runBacktest(payload: BacktestPayload): Promise<BacktestResult> {
    const st = loadState();
    const held = st.holdings.map((h) => h.ticker);
    const tickers = Array.from(
      new Set(
        (payload.tickers?.length ? payload.tickers : held.length ? held : [
          "NVDA", "MSFT", "GOOGL", "META", "AMZN", "MELI", "LLY", "CRWD",
        ]).map((t) => t.trim().toUpperCase())
      )
    ).sort();

    const { rate: usdThb } = await getUsdThbRate(false);
    const allSyms = [...tickers, payload.benchmark];
    const fundamentals = await getBatchFundamentals(tickers, false);

    let liveHistory: Record<string, [string, number][]> = {};
    if (st.settings.prefer_live_market_data) {
      liveHistory = await nativeFetchMonthlyHistory(allSyms, payload.years);
    }

    const months = payload.years * 12;
    const priceMap: Record<string, [string, number][]> = {};
    let liveHits = 0;
    for (const sym of allSyms) {
      const s = liveHistory[sym];
      if (Array.isArray(s) && s.length >= Math.max(6, Math.floor(months / 2))) {
        priceMap[sym] = s;
        liveHits += 1;
      } else {
        const anchor = fundamentals[sym]?.price_usd;
        priceMap[sym] = generateSyntheticMonthlySeries(sym, months, anchor);
      }
    }

    const dataSource =
      liveHits === allSyms.length && liveHits > 0
        ? "live_yfinance"
        : liveHits > 0
        ? "mixed_live_and_synthetic"
        : "offline_synthetic_model";

    return runBacktestSimulation(
      payload,
      held,
      st.settings,
      usdThb,
      priceMap,
      dataSource,
      fundamentals
    );
  },

  async getSettings() {
    const st = loadState();
    return { settings: { ...st.settings }, presets: STRATEGY_PRESETS };
  },

  async updateSettings(next: StrategySettings) {
    const st = loadState();
    st.settings = { ...st.settings, ...next };
    saveState(st);
    return { settings: { ...st.settings } };
  },

  async getAlerts() {
    const st = loadState();
    return { alerts: st.alerts };
  },

  async ackAlert(id: number) {
    const st = loadState();
    const target = st.alerts.find((a) => a.id === id);
    if (target) target.acknowledged = true;
    saveState(st);
    return { acknowledged: true, id };
  },

  async getSchedulerStatus(): Promise<SchedulerStatus> {
    const st = loadState();
    return {
      running: true,
      timezone: "Asia/Bangkok (On-Device)",
      jobs: [{ id: "on_device_scan", next_run_time: null }],
      recent_runs: st.recent_runs.slice(0, 10),
    };
  },

  async runScanNow(refresh = false) {
    const started = new Date().toISOString();
    const { snapshot } = await buildSnapshotInternal(refresh);
    const st = loadState();
    const triggered = runAlertEvaluation(
      st,
      snapshot.holdings,
      snapshot.max_abs_drift_pct,
      snapshot.rebalance_recommended ? [snapshot.rebalance_reason] : []
    );
    const summary = `สแกน ${snapshot.holdings.length} หุ้นเสร็จสิ้น · Max Drift ${snapshot.max_abs_drift_pct.toFixed(
      1
    )}% · แจ้งเตือนใหม่ ${triggered} รายการ`;
    st.recent_runs.unshift({
      id: st.next_run_id++,
      started_at: started,
      finished_at: new Date().toISOString(),
      job_name: "manual_scan",
      status: "ok",
      summary,
    });
    st.recent_runs = st.recent_runs.slice(0, 20);
    saveState(st);
    return { status: "ok", summary, alerts_triggered: triggered };
  },

  async getThesis(ticker: string, refresh = false): Promise<StockThesis> {
    const st = loadState();
    const tk = ticker.trim().toUpperCase().replace("$", "");
    const fmap = await getBatchFundamentals([tk], false);
    const sc = scoreStock(fmap[tk], st.settings);

    const cached = st.thesis_cache[tk];
    if (!refresh && cached && isFreshIso(cached.scraped_at, THESIS_CACHE_TTL_MS)) {
      return composeThesis(sc, cached.articles, cached.scrape_status, cached.scraped_at);
    }

    let articles: ResearchArticle[] = [];
    let status = "offline_fallback";
    if (st.settings.prefer_live_market_data) {
      articles = await nativeFetchRssNews(tk, sc.name);
      status = articles.length > 0 ? "live_scraped" : "offline_fallback";
    }
    const now = new Date().toISOString();
    st.thesis_cache[tk] = { articles, scrape_status: status, scraped_at: now };
    saveState(st);
    return composeThesis(sc, articles, status, now);
  },

  async getBatchTheses(tickers: string[], refresh = false) {
    const unique = Array.from(new Set(tickers.map((t) => t.trim().toUpperCase()).filter(Boolean))).slice(
      0,
      12
    );
    const theses: Record<string, StockThesis> = {};
    await Promise.all(
      unique.map(async (tk) => {
        theses[tk] = await this.getThesis(tk, refresh);
      })
    );
    return { theses };
  },

  async shareOrDownloadCsv(kind: "template" | "transactions") {
    const st = loadState();
    const filename =
      kind === "template" ? "dime_import_template.csv" : "dime_transactions_export.csv";
    const content =
      kind === "template" ? generateSampleCsvTemplate() : buildTransactionsCsv(st.transactions);
    const writeRes = await Filesystem.writeFile({
      path: filename,
      data: content,
      directory: Directory.Cache,
      encoding: Encoding.UTF8,
    });
    await Share.share({
      title: filename,
      url: writeRes.uri,
      dialogTitle: kind === "template" ? "บันทึกไฟล์ CSV Template" : "ส่งออกประวัติการเทรด Dime!",
    });
  },
};
