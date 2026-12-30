import { Capacitor } from "@capacitor/core";
import type {
  AlertRecord,
  BacktestResult,
  ImapSyncResponse,
  ImportPreviewResult,
  ParsedImportRow,
  PortfolioSnapshot,
  RebalanceMode,
  RebalancePlan,
  SchedulerStatus,
  StockScoreCard,
  StockThesis,
  StrategySettings,
  TransactionRecord,
} from "./types";
import { localStore } from "./native/localStore";
import { nativeOpenExternalUrl } from "./native/nativeBridge";

export const IS_NATIVE = Capacitor.isNativePlatform();

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
      ...(init?.headers || {}),
    },
  });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const err = await res.json();
      detail = err.detail || JSON.stringify(err);
    } catch {
      // ignore non-json error
    }
    throw new Error(detail);
  }
  return res.json() as Promise<T>;
}

export function openExternalLink(url: string): void {
  void nativeOpenExternalUrl(url);
}

export const api = {
  isNativeAndroid: () => IS_NATIVE,

  getSnapshot: (refresh = false) =>
    IS_NATIVE
      ? localStore.getSnapshot(refresh)
      : apiFetch<PortfolioSnapshot>(`/api/portfolio/snapshot?refresh=${refresh}`),

  updateCash: (thb_balance: number, usd_fcd_balance: number) =>
    IS_NATIVE
      ? localStore.updateCash(thb_balance, usd_fcd_balance)
      : apiFetch("/api/portfolio/cash", {
          method: "PUT",
          body: JSON.stringify({ thb_balance, usd_fcd_balance }),
        }),

  upsertHolding: (payload: {
    ticker: string;
    shares: number;
    avg_cost_usd: number;
    avg_fx_rate: number;
    notes?: string;
  }) =>
    IS_NATIVE
      ? localStore.upsertHolding(payload)
      : apiFetch("/api/portfolio/holdings", {
          method: "POST",
          body: JSON.stringify(payload),
        }),

  bulkSaveDimeHoldings: (payload: {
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
  }) =>
    IS_NATIVE
      ? localStore.bulkSaveDimeHoldings(payload)
      : apiFetch<{ status: string; holdings_saved: number }>("/api/dime/holdings/bulk", {
          method: "PUT",
          body: JSON.stringify(payload),
        }),

  smartPasteDime: (raw_text: string) =>
    IS_NATIVE
      ? localStore.smartPasteDime(raw_text)
      : apiFetch<ImportPreviewResult>("/api/dime/smart-paste", {
          method: "POST",
          body: JSON.stringify({ raw_text }),
        }),

  parseDimeScreenshot: (file: File, gemini_api_key = "") => {
    if (IS_NATIVE) return localStore.parseDimeScreenshot(file, gemini_api_key);
    const fd = new FormData();
    fd.append("file", file);
    fd.append("gemini_api_key", gemini_api_key);
    return apiFetch<ImportPreviewResult>("/api/dime/screenshot", {
      method: "POST",
      body: fd,
    });
  },

  imapPreview: (payload: {
    email_address: string;
    app_password: string;
    imap_host: string;
    pdf_password: string;
    lookback_days: number;
  }) =>
    IS_NATIVE
      ? localStore.imapPreview(payload)
      : apiFetch<ImapSyncResponse>("/api/dime/imap/preview", {
          method: "POST",
          body: JSON.stringify(payload),
        }),

  imapSync: (payload: {
    email_address: string;
    app_password: string;
    imap_host: string;
    pdf_password: string;
    lookback_days: number;
    save_credentials: boolean;
    enable_auto_sync: boolean;
    replace_existing: boolean;
  }) =>
    IS_NATIVE
      ? localStore.imapSync(payload)
      : apiFetch<ImapSyncResponse>("/api/dime/imap/sync", {
          method: "POST",
          body: JSON.stringify(payload),
        }),

  deleteHolding: (ticker: string) =>
    IS_NATIVE
      ? localStore.deleteHolding(ticker)
      : apiFetch(`/api/portfolio/holdings/${encodeURIComponent(ticker)}`, {
          method: "DELETE",
        }),

  resetPortfolio: (action: "clear" | "sample", reset_cash = false) =>
    IS_NATIVE
      ? localStore.resetPortfolio(action, reset_cash)
      : apiFetch("/api/portfolio/reset", {
          method: "POST",
          body: JSON.stringify({ action, reset_cash }),
        }),

  getTransactions: (limit = 100) =>
    IS_NATIVE
      ? localStore.getTransactions(limit)
      : apiFetch<{ transactions: TransactionRecord[] }>(
          `/api/portfolio/transactions?limit=${limit}`
        ),

  recordTransaction: (payload: {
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
  }) =>
    IS_NATIVE
      ? localStore.recordTransaction(payload)
      : apiFetch("/api/portfolio/transactions", {
          method: "POST",
          body: JSON.stringify(payload),
        }),

  generateRebalancePlan: (payload: {
    mode: RebalanceMode;
    new_deposit_thb: number;
    use_existing_cash: boolean;
    free_trades_available: number;
    allow_rotation_adds: boolean;
    rotation_tickers: string[];
    override_growth_weight?: number;
    override_value_weight?: number;
    override_quality_weight?: number;
  }) =>
    IS_NATIVE
      ? localStore.generateRebalancePlan(payload)
      : apiFetch<RebalancePlan>("/api/rebalance/plan", {
          method: "POST",
          body: JSON.stringify(payload),
        }),

  listPlans: () =>
    IS_NATIVE
      ? localStore.listPlans()
      : apiFetch<{
          plans: { plan_id: string; created_at: string; status: string; plan: RebalancePlan }[];
        }>("/api/rebalance/plans"),

  executePlan: (planId: string, recordDeposit = true) =>
    IS_NATIVE
      ? localStore.executePlan(planId, recordDeposit)
      : apiFetch<{ status: string; transactions_recorded: number }>(
          `/api/rebalance/plans/${encodeURIComponent(planId)}/execute`,
          {
            method: "POST",
            body: JSON.stringify({ record_deposit: recordDeposit }),
          }
        ),

  getScreener: (refresh = false) =>
    IS_NATIVE
      ? localStore.getScreener(refresh)
      : apiFetch<{ count: number; stocks: StockScoreCard[] }>(
          `/api/universe/screener?refresh=${refresh}`
        ),

  addTickerToUniverse: (ticker: string) =>
    IS_NATIVE
      ? localStore.addTickerToUniverse(ticker)
      : apiFetch<{ added: string; scorecard: StockScoreCard }>("/api/universe/add", {
          method: "POST",
          body: JSON.stringify({ ticker }),
        }),

  removeTickerFromUniverse: (ticker: string) =>
    IS_NATIVE
      ? localStore.removeTickerFromUniverse(ticker)
      : apiFetch(`/api/universe/${encodeURIComponent(ticker)}`, { method: "DELETE" }),

  runBacktest: (payload: {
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
  }) =>
    IS_NATIVE
      ? localStore.runBacktest(payload)
      : apiFetch<BacktestResult>("/api/backtest/run", {
          method: "POST",
          body: JSON.stringify(payload),
        }),

  previewImport: (file: File, password = "") => {
    if (IS_NATIVE) return localStore.previewImport(file, password);
    const fd = new FormData();
    fd.append("file", file);
    fd.append("password", password);
    return apiFetch<ImportPreviewResult>("/api/import/preview", {
      method: "POST",
      body: fd,
    });
  },

  commitImport: (
    rows: ParsedImportRow[],
    replaceExisting: boolean,
    updateCash: boolean,
    opts?: { connection_method?: string; cash_thb?: number | null; cash_usd_fcd?: number | null }
  ) =>
    IS_NATIVE
      ? localStore.commitImport(rows, replaceExisting, updateCash, opts)
      : apiFetch<{ status: string; rows_imported: number }>("/api/import/commit", {
          method: "POST",
          body: JSON.stringify({
            rows,
            replace_existing_holdings: replaceExisting,
            update_cash_balance: updateCash,
            connection_method: opts?.connection_method || "pdf_csv",
            cash_thb: opts?.cash_thb ?? null,
            cash_usd_fcd: opts?.cash_usd_fcd ?? null,
          }),
        }),

  getSettings: () =>
    IS_NATIVE
      ? localStore.getSettings()
      : apiFetch<{ settings: StrategySettings; presets: Record<string, Record<string, number>> }>(
          "/api/settings"
        ),

  updateSettings: (settings: StrategySettings) =>
    IS_NATIVE
      ? localStore.updateSettings(settings)
      : apiFetch<{ settings: StrategySettings }>("/api/settings", {
          method: "PUT",
          body: JSON.stringify(settings),
        }),

  getAlerts: () =>
    IS_NATIVE ? localStore.getAlerts() : apiFetch<{ alerts: AlertRecord[] }>("/api/alerts"),

  ackAlert: (id: number) =>
    IS_NATIVE ? localStore.ackAlert(id) : apiFetch(`/api/alerts/${id}/ack`, { method: "POST" }),

  getSchedulerStatus: () =>
    IS_NATIVE
      ? localStore.getSchedulerStatus()
      : apiFetch<SchedulerStatus>("/api/scheduler/status"),

  runScanNow: (refresh = false) =>
    IS_NATIVE
      ? localStore.runScanNow(refresh)
      : apiFetch<{ status: string; summary: string; alerts_triggered: number }>(
          `/api/scheduler/run-now?refresh=${refresh}`,
          { method: "POST" }
        ),

  getThesis: (ticker: string, refresh = false) =>
    IS_NATIVE
      ? localStore.getThesis(ticker, refresh)
      : apiFetch<StockThesis>(
          `/api/research/thesis/${encodeURIComponent(ticker)}?refresh=${refresh}`
        ),

  getBatchTheses: (tickers: string[], refresh = false) =>
    IS_NATIVE
      ? localStore.getBatchTheses(tickers, refresh)
      : apiFetch<{ theses: Record<string, StockThesis> }>("/api/research/thesis/batch", {
          method: "POST",
          body: JSON.stringify({ tickers, refresh }),
        }),

  syncDimeNow: (lookbackDays = 45) =>
    IS_NATIVE
      ? localStore.syncDimeNow(lookbackDays)
      : apiFetch<{
          status: string;
          emails_scanned: number;
          new_trades_added: number;
          warnings: string[];
          message: string;
          usd_thb_rate: number;
        }>(`/api/dime/sync-now?lookback_days=${lookbackDays}`, { method: "POST" }),

  downloadCsv: async (kind: "template" | "transactions") => {
    if (IS_NATIVE) {
      await localStore.shareOrDownloadCsv(kind);
      return;
    }
    const href =
      kind === "template" ? "/api/import/csv-template" : "/api/export/transactions.csv";
    const a = document.createElement("a");
    a.href = href;
    a.download = "";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  },
};

export function fmtTHB(v: number, digits = 0): string {
  const sign = v < 0 ? "-" : "";
  return `${sign}฿${Math.abs(v).toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

export function fmtUSD(v: number, digits = 2): string {
  const sign = v < 0 ? "-" : "";
  return `${sign}$${Math.abs(v).toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

export function fmtMoney(usd: number, thb: number, currency: "THB" | "USD"): string {
  return currency === "THB" ? fmtTHB(thb, 0) : fmtUSD(usd, 2);
}

export function fmtPct(v: number, signed = true): string {
  const prefix = signed && v > 0 ? "+" : "";
  return `${prefix}${v.toFixed(1)}%`;
}

export function regimeLabel(regime: string): string {
  switch (regime) {
    case "DEEP_GARP_VALUE":
      return "Undervalued";
    case "ATTRACTIVE_GROWTH":
      return "Attractive";
    case "FAIR_VALUE":
      return "Fair";
    case "STRETCHED":
      return "Stretched";
    case "OVERHEATED":
      return "Overheated";
    default:
      return regime;
  }
}

export function regimeTone(regime: string): string {
  switch (regime) {
    case "DEEP_GARP_VALUE":
      return "text-[#10B981] bg-[#18181B] border border-[#232327]";
    case "ATTRACTIVE_GROWTH":
      return "text-[#E4E4E7] bg-[#18181B] border border-[#232327]";
    case "FAIR_VALUE":
      return "text-[#A1A1AA] bg-[#18181B] border border-[#232327]";
    case "STRETCHED":
      return "text-[#F59E0B] bg-[#18181B] border border-[#232327]";
    case "OVERHEATED":
      return "text-[#EF4444] bg-[#18181B] border border-[#232327]";
    default:
      return "text-[#A1A1AA] bg-[#18181B] border border-[#232327]";
  }
}

export function signalTone(signal: string): string {
  switch (signal) {
    case "STRONG_BUY":
      return "text-[#10B981] font-medium";
    case "ACCUMULATE":
      return "text-[#10B981]";
    case "HOLD":
      return "text-[#A1A1AA]";
    case "TRIM":
      return "text-[#F59E0B] font-medium";
    case "EXIT_RISK":
      return "text-[#EF4444] font-medium";
    default:
      return "text-[#A1A1AA]";
  }
}

export function sectorColor(sector: string): string {
  const s = sector.toLowerCase();
  if (s.includes("semi")) return "#2563EB";
  if (s.includes("utilit")) return "#059669";
  if (s.includes("comm")) return "#4F46E5";
  if (s.includes("tech")) return "#0D9488";
  if (s.includes("consum")) return "#D97706";
  if (s.includes("energy")) return "#EA580C";
  if (s.includes("health")) return "#DB2777";
  if (s.includes("finan")) return "#0284C7";
  if (s.includes("indus")) return "#7C3AED";
  return "#475569";
}

export function connectionMethodLabel(method: string): string {
  switch (method) {
    case "gmail_imap":
      return "Email Auto-Sync";
    case "smart_paste":
      return "Smart Paste";
    case "screenshot":
      return "Dime! Screenshot";
    case "pdf_csv":
      return "PDF / CSV Import";
    case "direct_dime_us":
      return "Dime! US Holdings";
    case "manual":
      return "Manual Sync";
    default:
      return "Sample Data";
  }
}
