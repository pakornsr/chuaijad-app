"""Pydantic domain models for the Dime! Value + Growth Auto-Adjusting System."""

from __future__ import annotations

from typing import Literal
from pydantic import BaseModel, Field, field_validator


ValuationRegime = Literal[
    "DEEP_GARP_VALUE",
    "ATTRACTIVE_GROWTH",
    "FAIR_VALUE",
    "STRETCHED",
    "OVERHEATED",
]

ActionSignal = Literal[
    "STRONG_BUY",
    "ACCUMULATE",
    "HOLD",
    "TRIM",
    "EXIT_RISK",
]

RebalanceMode = Literal[
    "smart_hybrid",     # New cash first + sell only on drift breach / overheated / breakdown
    "cash_flow_only",   # Zero sells unless fundamental breakdown; pure DCA allocation
    "full_precision",   # Buy + sell all drifted positions back to exact targets
]


class StrategySettings(BaseModel):
    preset: str = "balanced_garp"
    growth_weight: float = Field(default=0.45, ge=0.0, le=1.0)
    value_weight: float = Field(default=0.45, ge=0.0, le=1.0)
    quality_weight: float = Field(default=0.10, ge=0.0, le=1.0)

    # Guardrails
    drift_threshold_pct: float = Field(default=4.5, ge=0.5, le=25.0)
    max_position_weight_pct: float = Field(default=18.0, ge=5.0, le=50.0)
    min_position_weight_pct: float = Field(default=3.0, ge=0.0, le=20.0)
    max_sector_weight_pct: float = Field(default=45.0, ge=15.0, le=100.0)
    target_cash_pct: float = Field(default=5.0, ge=0.0, le=40.0)
    dynamic_cash_enabled: bool = True

    # Breakdown thresholds
    breakdown_growth_floor: float = Field(default=32.0, ge=0.0, le=70.0)
    breakdown_quality_floor: float = Field(default=35.0, ge=0.0, le=70.0)
    overheated_value_floor: float = Field(default=32.0, ge=0.0, le=60.0)

    # Dime!-specific execution rules
    dime_tier: Literal["standard", "dime_fan"] = "standard"
    free_trades_per_month: int = Field(default=1, ge=0, le=50)
    free_trades_remaining: int = Field(default=1, ge=0, le=50)
    min_order_thb: float = Field(default=500.0, ge=50.0, le=50000.0)
    include_vat_on_commission: bool = True
    fx_spread_pct: float = Field(default=0.0020, ge=0.0, le=0.03)
    default_monthly_dca_thb: float = Field(default=15000.0, ge=0.0)

    # Automation & notifications
    auto_scan_enabled: bool = True
    scan_hour_ict: int = Field(default=20, ge=0, le=23)
    scan_minute_ict: int = Field(default=0, ge=0, le=59)
    webhook_url: str = ""
    prefer_live_market_data: bool = True


class CashBalance(BaseModel):
    thb_balance: float = Field(default=15000.0, ge=0.0)
    usd_fcd_balance: float = Field(default=150.0, ge=0.0)
    updated_at: str = ""


class HoldingInput(BaseModel):
    ticker: str
    shares: float = Field(..., ge=0.0)
    avg_cost_usd: float = Field(..., gt=0.0)
    avg_fx_rate: float = Field(default=34.25, gt=10.0, lt=100.0)
    notes: str = ""

    @field_validator("ticker")
    @classmethod
    def clean_ticker(cls, v: str) -> str:
        cleaned = v.strip().upper().replace("$", "")
        if not cleaned or len(cleaned) > 10:
            raise ValueError("Invalid US ticker symbol")
        return cleaned


class TransactionInput(BaseModel):
    timestamp: str | None = None
    ticker: str = "CASH"
    action: Literal["BUY", "SELL", "DEPOSIT_THB", "WITHDRAW_THB", "FX_CONVERT", "DIVIDEND"]
    shares: float = Field(default=0.0, ge=0.0)
    price_usd: float = Field(default=0.0, ge=0.0)
    amount_usd: float = Field(default=0.0, ge=0.0)
    amount_thb: float = Field(default=0.0, ge=0.0)
    fx_rate: float = Field(default=34.25, gt=0.0)
    fee_usd: float = Field(default=0.0, ge=0.0)
    used_free_trade: bool = False
    source: str = "manual"
    notes: str = ""

    @field_validator("ticker")
    @classmethod
    def clean_ticker(cls, v: str) -> str:
        return v.strip().upper().replace("$", "") or "CASH"


class StockFundamentals(BaseModel):
    ticker: str
    name: str
    sector: str = "Technology"
    price_usd: float
    prev_close_usd: float = 0.0
    day_change_pct: float = 0.0
    market_cap_b: float = 0.0

    # Growth metrics (as decimals, e.g. 0.25 = 25%)
    revenue_growth_yoy: float = 0.15
    eps_growth_yoy: float = 0.15
    forward_eps_growth: float = 0.15
    gross_margin: float = 0.50
    operating_margin: float = 0.20
    fcf_margin: float = 0.18
    roe: float = 0.20

    # Value metrics
    trailing_pe: float | None = None
    forward_pe: float | None = None
    peg_ratio: float | None = None
    price_to_book: float | None = None
    ev_to_ebitda: float | None = None
    fcf_yield: float | None = None
    forward_eps: float | None = None
    fcf_per_share: float | None = None

    # Quality & Technicals
    debt_to_equity: float | None = None  # ratio, e.g. 0.45 = 45%
    current_ratio: float | None = None
    beta: float = 1.15
    fifty_two_week_high: float | None = None
    fifty_two_week_low: float | None = None
    two_hundred_day_avg: float | None = None

    # Wall Street Analyst Consensus (same reference basis shown in Dime! app)
    analyst_target_mean: float | None = None
    analyst_target_high: float | None = None
    analyst_target_low: float | None = None
    analyst_count: int = 0
    analyst_rating: str = ""

    data_source: str = "offline_snapshot"
    fetched_at: str = ""


class StockScoreCard(BaseModel):
    ticker: str
    name: str
    sector: str
    price_usd: float
    day_change_pct: float
    market_cap_b: float

    # Core pillar scores (0-100)
    growth_score: float
    value_score: float
    quality_score: float
    composite_score: float

    # Key displayed ratios
    revenue_growth_pct: float
    eps_growth_pct: float
    rule_of_40: float
    roe_pct: float
    gross_margin_pct: float
    operating_margin_pct: float
    forward_pe: float | None = None
    computed_peg: float | None = None
    ev_to_ebitda: float | None = None
    fcf_yield_pct: float | None = None
    debt_to_equity: float | None = None

    # Intrinsic value & signals (3-Model Value + Growth Triangulation)
    fair_value_usd: float
    dcf_fair_value_usd: float = 0.0
    garp_pe_fair_value_usd: float = 0.0
    analyst_target_usd: float | None = None
    analyst_target_low_usd: float | None = None
    analyst_target_high_usd: float | None = None
    analyst_count: int = 0
    analyst_upside_pct: float | None = None
    valuation_method_note: str = ""
    margin_of_safety_pct: float
    pct_from_52w_high: float | None = None
    valuation_regime: ValuationRegime
    action_signal: ActionSignal
    valuation_tilt_multiplier: float
    fundamental_breakdown: bool = False
    breakdown_reasons: list[str] = Field(default_factory=list)
    rationale: list[str] = Field(default_factory=list)
    data_source: str = "offline_snapshot"


class EnrichedHolding(BaseModel):
    ticker: str
    name: str
    sector: str
    shares: float
    avg_cost_usd: float
    avg_fx_rate: float
    price_usd: float
    market_value_usd: float
    market_value_thb: float
    cost_basis_usd: float
    cost_basis_thb: float
    unrealized_pnl_usd: float
    unrealized_pnl_thb: float
    unrealized_pnl_pct: float
    current_weight_pct: float
    target_weight_pct: float
    drift_pct: float
    scorecard: StockScoreCard
    notes: str = ""


class RotationCandidate(BaseModel):
    buy_ticker: str
    buy_name: str
    buy_composite_score: float
    buy_value_score: float
    buy_growth_score: float
    buy_margin_of_safety_pct: float
    replace_ticker: str
    replace_composite_score: float
    score_advantage: float
    reason: str


class PortfolioConnectionStatus(BaseModel):
    is_sample: bool = True
    connection_method: str = "sample"
    last_synced_at: str = ""
    imap_email: str = ""
    imap_host: str = "imap.gmail.com"
    imap_auto_sync: bool = False
    has_imap_password: bool = False
    has_pdf_password: bool = False


class RealizedTickerPnL(BaseModel):
    ticker: str
    realized_pnl_usd: float
    realized_pnl_thb: float
    return_pct: float
    cost_sold_usd: float
    proceeds_usd: float


class LifetimePerformance(BaseModel):
    first_trade_date: str = ""
    days_invested: int = 0
    total_trades: int = 0
    total_buys_usd: float = 0.0
    total_sells_usd: float = 0.0
    total_buys_thb: float = 0.0
    total_sells_thb: float = 0.0
    peak_capital_usd: float = 0.0
    peak_capital_thb: float = 0.0
    net_capital_usd: float = 0.0
    net_capital_thb: float = 0.0
    realized_pnl_usd: float = 0.0
    realized_pnl_thb: float = 0.0
    unrealized_pnl_usd: float = 0.0
    unrealized_pnl_thb: float = 0.0
    unrealized_pnl_pct: float = 0.0
    dividends_usd: float = 0.0
    dividends_thb: float = 0.0
    total_fees_usd: float = 0.0
    total_fees_thb: float = 0.0
    total_profit_usd: float = 0.0
    total_profit_thb: float = 0.0
    cumulative_return_peak_usd_pct: float = 0.0
    cumulative_return_peak_thb_pct: float = 0.0
    cumulative_return_net_usd_pct: float = 0.0
    cumulative_return_net_thb_pct: float = 0.0
    xirr_pct: float = 0.0
    closed_winners_count: int = 0
    closed_positions_count: int = 0
    win_rate_pct: float = 0.0
    realized_by_ticker: list[RealizedTickerPnL] = Field(default_factory=list)
    updated_at: str = ""


class PortfolioSnapshot(BaseModel):
    as_of: str
    connection: PortfolioConnectionStatus = Field(default_factory=PortfolioConnectionStatus)
    lifetime: LifetimePerformance = Field(default_factory=LifetimePerformance)
    usd_thb_rate: float
    fx_source: str
    data_source_summary: str
    total_equity_usd: float
    total_equity_thb: float
    cash_thb: float
    cash_usd_fcd: float
    total_cash_usd: float
    total_cash_thb: float
    total_portfolio_usd: float
    total_portfolio_thb: float
    total_cost_basis_usd: float
    total_cost_basis_thb: float
    total_unrealized_pnl_usd: float
    total_unrealized_pnl_thb: float
    total_unrealized_pnl_pct: float
    current_cash_pct: float
    effective_target_cash_pct: float
    weighted_growth_score: float
    weighted_value_score: float
    weighted_quality_score: float
    weighted_composite_score: float
    max_abs_drift_pct: float
    total_abs_drift_pct: float
    rebalance_recommended: bool
    rebalance_reason: str
    sector_exposure: dict[str, dict[str, float]]
    holdings: list[EnrichedHolding]
    rotation_candidates: list[RotationCandidate]
    settings: StrategySettings


class RebalanceRequest(BaseModel):
    mode: RebalanceMode = "smart_hybrid"
    new_deposit_thb: float = Field(default=15000.0, ge=0.0)
    use_existing_cash: bool = True
    free_trades_available: int | None = None
    allow_rotation_adds: bool = False
    rotation_tickers: list[str] = Field(default_factory=list)
    override_growth_weight: float | None = Field(default=None, ge=0.0, le=1.0)
    override_value_weight: float | None = Field(default=None, ge=0.0, le=1.0)
    override_quality_weight: float | None = Field(default=None, ge=0.0, le=1.0)


class OrderTicket(BaseModel):
    step: int
    action: Literal["SELL", "BUY"]
    ticker: str
    name: str
    sector: str
    price_usd: float
    amount_usd: float
    amount_thb: float
    estimated_shares: float
    current_weight_pct: float
    target_weight_pct: float
    post_trade_weight_pct: float
    drift_before_pct: float
    used_free_trade: bool
    commission_usd: float
    commission_thb: float
    regulatory_fee_usd: float
    fx_spread_thb: float
    total_cost_thb: float
    fee_saved_thb: float
    priority: Literal["CRITICAL_EXIT", "HIGH", "MEDIUM", "DCA"]
    reason: str
    dime_instruction: str


class RebalancePlan(BaseModel):
    plan_id: str
    created_at: str
    mode: RebalanceMode
    usd_thb_rate: float
    new_deposit_thb: float
    deployable_cash_thb: float
    total_sell_usd: float
    total_sell_thb: float
    total_buy_usd: float
    total_buy_thb: float
    net_cash_used_thb: float
    post_trade_cash_thb: float
    post_trade_cash_pct: float
    drift_before_l1_pct: float
    drift_after_l1_pct: float
    drift_reduction_pct: float
    free_trades_used: int
    total_commission_thb: float
    total_reg_fees_thb: float
    total_fx_spread_thb: float
    total_fees_thb: float
    fee_drag_bps: float
    total_fee_saved_by_free_trades_thb: float
    tickets: list[OrderTicket]
    summary_notes: list[str]
    status: Literal["DRAFT", "EXECUTED"] = "DRAFT"


class BacktestRequest(BaseModel):
    tickers: list[str] | None = None
    years: int = Field(default=3, ge=1, le=5)
    initial_capital_thb: float = Field(default=200000.0, ge=10000.0)
    monthly_dca_thb: float = Field(default=15000.0, ge=0.0)
    rebalance_frequency: Literal["monthly", "quarterly", "drift_only"] = "monthly"
    rebalance_mode: RebalanceMode = "smart_hybrid"
    growth_weight: float = Field(default=0.45, ge=0.0, le=1.0)
    value_weight: float = Field(default=0.45, ge=0.0, le=1.0)
    quality_weight: float = Field(default=0.10, ge=0.0, le=1.0)
    drift_threshold_pct: float = Field(default=4.5, ge=1.0, le=20.0)
    free_trades_per_month: int = Field(default=1, ge=0, le=20)
    benchmark: Literal["QQQ", "SPY"] = "QQQ"


class BacktestPoint(BaseModel):
    date: str
    strategy_thb: float
    buy_hold_thb: float
    benchmark_thb: float
    invested_thb: float
    strategy_drawdown_pct: float
    benchmark_drawdown_pct: float
    cash_pct: float


class BacktestMetrics(BaseModel):
    label: str
    final_value_thb: float
    total_invested_thb: float
    total_return_pct: float
    cagr_pct: float
    annualized_volatility_pct: float
    sharpe_ratio: float
    sortino_ratio: float
    max_drawdown_pct: float
    total_fees_thb: float
    total_trades: int


class BacktestResult(BaseModel):
    tickers: list[str]
    years: int
    data_source: str
    usd_thb_rate: float
    strategy_metrics: BacktestMetrics
    buy_hold_metrics: BacktestMetrics
    benchmark_metrics: BacktestMetrics
    equity_curve: list[BacktestPoint]
    final_weights: dict[str, float]
    rebalance_events_count: int


class ParsedImportRow(BaseModel):
    date: str
    ticker: str
    action: Literal["BUY", "SELL", "HOLDING"]
    shares: float
    price_usd: float
    amount_usd: float
    amount_thb: float
    fx_rate: float
    fee_usd: float = 0.0
    notes: str = ""


class ImportPreviewResult(BaseModel):
    filename: str
    format_detected: Literal["dime_pdf", "csv_transactions", "csv_holdings", "unknown"]
    rows: list[ParsedImportRow]
    warnings: list[str] = Field(default_factory=list)
    raw_text_sample: str = ""


class AlertRecord(BaseModel):
    id: int
    created_at: str
    severity: Literal["INFO", "WARNING", "CRITICAL"]
    alert_type: str
    ticker: str
    title: str
    message: str
    acknowledged: bool = False


class ResearchArticle(BaseModel):
    title: str
    publisher: str
    published_at: str = ""
    url: str
    tag: str = "NEWS"


class ResearchQuickLink(BaseModel):
    label: str
    url: str


class StockThesis(BaseModel):
    ticker: str
    name: str
    theme: str
    stance: str
    summary: str
    bull_points: list[str] = Field(default_factory=list)
    risk_points: list[str] = Field(default_factory=list)
    catalysts: list[str] = Field(default_factory=list)
    articles: list[ResearchArticle] = Field(default_factory=list)
    quick_links: list[ResearchQuickLink] = Field(default_factory=list)
    scrape_status: str = "offline_fallback"
    scraped_at: str = ""
