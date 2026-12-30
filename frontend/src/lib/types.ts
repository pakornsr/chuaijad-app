export type ValuationRegime =
  | "DEEP_GARP_VALUE"
  | "ATTRACTIVE_GROWTH"
  | "FAIR_VALUE"
  | "STRETCHED"
  | "OVERHEATED";

export type ActionSignal =
  | "STRONG_BUY"
  | "ACCUMULATE"
  | "HOLD"
  | "TRIM"
  | "EXIT_RISK";

export type RebalanceMode =
  | "smart_hybrid"
  | "cash_flow_only"
  | "full_precision";

export interface PortfolioConnectionStatus {
  is_sample: boolean;
  connection_method: string;
  last_synced_at: string;
  imap_email: string;
  imap_host: string;
  imap_auto_sync: boolean;
  has_imap_password: boolean;
  has_pdf_password: boolean;
}

export interface StrategySettings {
  preset: string;
  growth_weight: number;
  value_weight: number;
  quality_weight: number;
  drift_threshold_pct: number;
  max_position_weight_pct: number;
  min_position_weight_pct: number;
  max_sector_weight_pct: number;
  target_cash_pct: number;
  dynamic_cash_enabled: boolean;
  breakdown_growth_floor: number;
  breakdown_quality_floor: number;
  overheated_value_floor: number;
  dime_tier: "standard" | "dime_fan";
  free_trades_per_month: number;
  free_trades_remaining: number;
  min_order_thb: number;
  include_vat_on_commission: boolean;
  fx_spread_pct: number;
  default_monthly_dca_thb: number;
  auto_scan_enabled: boolean;
  scan_hour_ict: number;
  scan_minute_ict: number;
  webhook_url: string;
  prefer_live_market_data: boolean;
}

export interface StockScoreCard {
  ticker: string;
  name: string;
  sector: string;
  price_usd: number;
  day_change_pct: number;
  market_cap_b: number;
  growth_score: number;
  value_score: number;
  quality_score: number;
  composite_score: number;
  revenue_growth_pct: number;
  eps_growth_pct: number;
  rule_of_40: number;
  roe_pct: number;
  gross_margin_pct: number;
  operating_margin_pct: number;
  forward_pe: number | null;
  computed_peg: number | null;
  ev_to_ebitda: number | null;
  fcf_yield_pct: number | null;
  debt_to_equity: number | null;
  fair_value_usd: number;
  dcf_fair_value_usd: number;
  garp_pe_fair_value_usd: number;
  analyst_target_usd: number | null;
  analyst_target_low_usd: number | null;
  analyst_target_high_usd: number | null;
  analyst_count: number;
  analyst_upside_pct: number | null;
  valuation_method_note: string;
  margin_of_safety_pct: number;
  pct_from_52w_high: number | null;
  valuation_regime: ValuationRegime;
  action_signal: ActionSignal;
  valuation_tilt_multiplier: number;
  fundamental_breakdown: boolean;
  breakdown_reasons: string[];
  rationale: string[];
  data_source: string;
  is_held?: boolean;
}

export interface EnrichedHolding {
  ticker: string;
  name: string;
  sector: string;
  shares: number;
  avg_cost_usd: number;
  avg_fx_rate: number;
  price_usd: number;
  market_value_usd: number;
  market_value_thb: number;
  cost_basis_usd: number;
  cost_basis_thb: number;
  unrealized_pnl_usd: number;
  unrealized_pnl_thb: number;
  unrealized_pnl_pct: number;
  current_weight_pct: number;
  target_weight_pct: number;
  drift_pct: number;
  scorecard: StockScoreCard;
  notes: string;
}

export interface RotationCandidate {
  buy_ticker: string;
  buy_name: string;
  buy_composite_score: number;
  buy_value_score: number;
  buy_growth_score: number;
  buy_margin_of_safety_pct: number;
  replace_ticker: string;
  replace_composite_score: number;
  score_advantage: number;
  reason: string;
}

export interface RealizedTickerPnL {
  ticker: string;
  realized_pnl_usd: number;
  realized_pnl_thb: number;
  return_pct: number;
  cost_sold_usd: number;
  proceeds_usd: number;
}

export interface LifetimePerformance {
  first_trade_date: string;
  days_invested: number;
  total_trades: number;
  total_buys_usd: number;
  total_sells_usd: number;
  total_buys_thb: number;
  total_sells_thb: number;
  peak_capital_usd: number;
  peak_capital_thb: number;
  net_capital_usd: number;
  net_capital_thb: number;
  realized_pnl_usd: number;
  realized_pnl_thb: number;
  unrealized_pnl_usd: number;
  unrealized_pnl_thb: number;
  unrealized_pnl_pct: number;
  dividends_usd: number;
  dividends_thb: number;
  total_fees_usd: number;
  total_fees_thb: number;
  total_profit_usd: number;
  total_profit_thb: number;
  cumulative_return_peak_usd_pct: number;
  cumulative_return_peak_thb_pct: number;
  cumulative_return_net_usd_pct: number;
  cumulative_return_net_thb_pct: number;
  xirr_pct: number;
  closed_winners_count: number;
  closed_positions_count: number;
  win_rate_pct: number;
  realized_by_ticker: RealizedTickerPnL[];
  updated_at: string;
}

export interface PortfolioSnapshot {
  as_of: string;
  connection: PortfolioConnectionStatus;
  lifetime: LifetimePerformance;
  usd_thb_rate: number;
  fx_source: string;
  data_source_summary: string;
  total_equity_usd: number;
  total_equity_thb: number;
  cash_thb: number;
  cash_usd_fcd: number;
  total_cash_usd: number;
  total_cash_thb: number;
  total_portfolio_usd: number;
  total_portfolio_thb: number;
  total_cost_basis_usd: number;
  total_cost_basis_thb: number;
  total_unrealized_pnl_usd: number;
  total_unrealized_pnl_thb: number;
  total_unrealized_pnl_pct: number;
  current_cash_pct: number;
  effective_target_cash_pct: number;
  weighted_growth_score: number;
  weighted_value_score: number;
  weighted_quality_score: number;
  weighted_composite_score: number;
  max_abs_drift_pct: number;
  total_abs_drift_pct: number;
  rebalance_recommended: boolean;
  rebalance_reason: string;
  sector_exposure: Record<string, { current_pct: number; target_pct: number }>;
  holdings: EnrichedHolding[];
  rotation_candidates: RotationCandidate[];
  settings: StrategySettings;
}

export interface OrderTicket {
  step: number;
  action: "SELL" | "BUY";
  ticker: string;
  name: string;
  sector: string;
  price_usd: number;
  amount_usd: number;
  amount_thb: number;
  estimated_shares: number;
  current_weight_pct: number;
  target_weight_pct: number;
  post_trade_weight_pct: number;
  drift_before_pct: number;
  used_free_trade: boolean;
  commission_usd: number;
  commission_thb: number;
  regulatory_fee_usd: number;
  fx_spread_thb: number;
  total_cost_thb: number;
  fee_saved_thb: number;
  priority: "CRITICAL_EXIT" | "HIGH" | "MEDIUM" | "DCA";
  reason: string;
  dime_instruction: string;
}

export interface RebalancePlan {
  plan_id: string;
  created_at: string;
  mode: RebalanceMode;
  usd_thb_rate: number;
  new_deposit_thb: number;
  deployable_cash_thb: number;
  total_sell_usd: number;
  total_sell_thb: number;
  total_buy_usd: number;
  total_buy_thb: number;
  net_cash_used_thb: number;
  post_trade_cash_thb: number;
  post_trade_cash_pct: number;
  drift_before_l1_pct: number;
  drift_after_l1_pct: number;
  drift_reduction_pct: number;
  free_trades_used: number;
  total_commission_thb: number;
  total_reg_fees_thb: number;
  total_fx_spread_thb: number;
  total_fees_thb: number;
  fee_drag_bps: number;
  total_fee_saved_by_free_trades_thb: number;
  tickets: OrderTicket[];
  summary_notes: string[];
  status: "DRAFT" | "EXECUTED";
}

export interface BacktestMetrics {
  label: string;
  final_value_thb: number;
  total_invested_thb: number;
  total_return_pct: number;
  cagr_pct: number;
  annualized_volatility_pct: number;
  sharpe_ratio: number;
  sortino_ratio: number;
  max_drawdown_pct: number;
  total_fees_thb: number;
  total_trades: number;
}

export interface BacktestPoint {
  date: string;
  strategy_thb: number;
  buy_hold_thb: number;
  benchmark_thb: number;
  invested_thb: number;
  strategy_drawdown_pct: number;
  benchmark_drawdown_pct: number;
  cash_pct: number;
}

export interface BacktestResult {
  tickers: string[];
  years: number;
  data_source: string;
  usd_thb_rate: number;
  strategy_metrics: BacktestMetrics;
  buy_hold_metrics: BacktestMetrics;
  benchmark_metrics: BacktestMetrics;
  equity_curve: BacktestPoint[];
  final_weights: Record<string, number>;
  rebalance_events_count: number;
}

export interface ParsedImportRow {
  date: string;
  ticker: string;
  action: "BUY" | "SELL" | "HOLDING" | "DIVIDEND";
  shares: number;
  price_usd: number;
  amount_usd: number;
  amount_thb: number;
  fx_rate: number;
  fee_usd: number;
  notes: string;
  ref_id?: string;
}

export interface ImportPreviewResult {
  filename?: string;
  format_detected: string;
  rows: ParsedImportRow[];
  warnings: string[];
  raw_text_sample?: string;
  detected_cash_thb?: number | null;
  detected_cash_usd?: number | null;
}

export interface ImapSyncResponse {
  status: string;
  emails_scanned: number;
  skipped_already_synced?: number;
  statement_anchor_date?: string | null;
  matched_subjects: string[];
  rows: ParsedImportRow[];
  warnings: string[];
  committed?: number;
}

export interface AlertRecord {
  id: number;
  created_at: string;
  severity: "INFO" | "WARNING" | "CRITICAL";
  alert_type: string;
  ticker: string;
  title: string;
  message: string;
  acknowledged: boolean;
}

export interface TransactionRecord {
  id: number;
  timestamp: string;
  ticker: string;
  action: string;
  shares: number;
  price_usd: number;
  amount_usd: number;
  amount_thb: number;
  fx_rate: number;
  fee_usd: number;
  used_free_trade: boolean;
  source: string;
  notes: string;
}

export interface SchedulerStatus {
  running: boolean;
  timezone: string;
  jobs: { id: string; next_run_time: string | null }[];
  recent_runs: {
    id: number;
    started_at: string;
    finished_at: string;
    job_name: string;
    status: string;
    summary: string;
  }[];
}

export interface ResearchArticle {
  title: string;
  publisher: string;
  published_at: string;
  url: string;
  tag: string;
}

export interface ResearchQuickLink {
  label: string;
  url: string;
}

export interface StockThesis {
  ticker: string;
  name: string;
  theme: string;
  stance: string;
  summary: string;
  bull_points: string[];
  risk_points: string[];
  catalysts: string[];
  articles: ResearchArticle[];
  quick_links: ResearchQuickLink[];
  scrape_status: string;
  scraped_at: string;
}
