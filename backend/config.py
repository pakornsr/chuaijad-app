"""Centralized configuration and Dime! (KKP) brokerage parameters."""

from __future__ import annotations

import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
DATA_DIR.mkdir(parents=True, exist_ok=True)

DB_PATH = Path(os.environ.get("DIME_DB_PATH", str(DATA_DIR / "dime_portfolio.db")))

# Dime! (KKP Securities Thailand) US Equity Rules & Smart Commission Constants
DIME_MIN_ORDER_THB = 50.0  # Official Dime! fractional US stock minimum
DIME_DEFAULT_PRACTICAL_MIN_ORDER_THB = 500.0  # Avoid micro-dust tickets
DIME_SMART_COMM_RATE = 0.0015  # 0.15% for trades under $3,000 USD
DIME_SMART_COMM_LARGE_THRESHOLD_USD = 3000.0
DIME_SMART_COMM_PER_SHARE_USD = 0.08  # Alternative per-share tier for >= $3,000
DIME_SEC_FEE_RATE = 0.0000206  # Official KKP Dime! 2026 SEC fee (0.00206% on sell value)
DIME_TAF_PER_SHARE_USD = 0.000195  # Official KKP Dime! 2026 FINRA TAF ($0.000195/sh)
DIME_TAF_MIN_USD = 0.01
DIME_TAF_MAX_USD = 9.79
DIME_VAT_RATE = 0.07  # 7% Thailand VAT on brokerage commission (optional toggle)
DIME_DEFAULT_FX_SPREAD_PCT = 0.0020  # Estimated 0.20% THB<->USD conversion spread

# Market data caching
QUOTE_CACHE_TTL_MINUTES = 20
HISTORY_CACHE_TTL_HOURS = 12
DEFAULT_USD_THB_RATE = 33.86

# Scheduler defaults (Bangkok Time = Asia/Bangkok)
DEFAULT_TIMEZONE = "Asia/Bangkok"
DEFAULT_SCAN_HOUR_ICT = 20  # 20:00 ICT — just ahead of US market open (20:30/21:30 ICT)
DEFAULT_SCAN_MINUTE_ICT = 0

# Strategy presets (Investment Approaches)
STRATEGY_PRESETS: dict[str, dict[str, float]] = {
    "vi_growth": {
        "growth_weight": 0.45,
        "value_weight": 0.45,
        "quality_weight": 0.10,
        "drift_threshold_pct": 4.5,
        "max_position_weight_pct": 18.0,
        "min_position_weight_pct": 3.0,
        "max_sector_weight_pct": 45.0,
        "target_cash_pct": 5.0,
    },
    "deep_vi": {
        "growth_weight": 0.20,
        "value_weight": 0.60,
        "quality_weight": 0.20,
        "drift_threshold_pct": 4.0,
        "max_position_weight_pct": 16.0,
        "min_position_weight_pct": 3.0,
        "max_sector_weight_pct": 40.0,
        "target_cash_pct": 8.0,
    },
    "hyper_growth": {
        "growth_weight": 0.65,
        "value_weight": 0.20,
        "quality_weight": 0.15,
        "drift_threshold_pct": 5.5,
        "max_position_weight_pct": 22.0,
        "min_position_weight_pct": 3.0,
        "max_sector_weight_pct": 55.0,
        "target_cash_pct": 3.0,
    },
    "quality_moat": {
        "growth_weight": 0.30,
        "value_weight": 0.30,
        "quality_weight": 0.40,
        "drift_threshold_pct": 5.0,
        "max_position_weight_pct": 18.0,
        "min_position_weight_pct": 3.0,
        "max_sector_weight_pct": 45.0,
        "target_cash_pct": 5.0,
    },
    "defensive_core": {
        "growth_weight": 0.20,
        "value_weight": 0.40,
        "quality_weight": 0.40,
        "drift_threshold_pct": 4.0,
        "max_position_weight_pct": 14.0,
        "min_position_weight_pct": 3.0,
        "max_sector_weight_pct": 35.0,
        "target_cash_pct": 10.0,
    },
    "balanced_garp": {
        "growth_weight": 0.45,
        "value_weight": 0.45,
        "quality_weight": 0.10,
        "drift_threshold_pct": 4.5,
        "max_position_weight_pct": 18.0,
        "min_position_weight_pct": 3.0,
        "max_sector_weight_pct": 45.0,
        "target_cash_pct": 5.0,
    },
    "quality_growth": {
        "growth_weight": 0.60,
        "value_weight": 0.30,
        "quality_weight": 0.10,
        "drift_threshold_pct": 5.0,
        "max_position_weight_pct": 20.0,
        "min_position_weight_pct": 3.0,
        "max_sector_weight_pct": 50.0,
        "target_cash_pct": 3.0,
    },
    "deep_value_growth": {
        "growth_weight": 0.35,
        "value_weight": 0.55,
        "quality_weight": 0.10,
        "drift_threshold_pct": 4.0,
        "max_position_weight_pct": 16.0,
        "min_position_weight_pct": 3.0,
        "max_sector_weight_pct": 40.0,
        "target_cash_pct": 8.0,
    },
}

# Curated US Growth + GARP Compounder Universe (all fractional-eligible on Dime!)
DEFAULT_US_GROWTH_UNIVERSE: list[dict[str, str]] = [
    {"ticker": "MSFT", "name": "Microsoft Corp.", "sector": "Technology"},
    {"ticker": "NVDA", "name": "NVIDIA Corp.", "sector": "Semiconductors"},
    {"ticker": "GOOGL", "name": "Alphabet Inc.", "sector": "Communication Services"},
    {"ticker": "AMZN", "name": "Amazon.com Inc.", "sector": "Consumer Discretionary"},
    {"ticker": "META", "name": "Meta Platforms Inc.", "sector": "Communication Services"},
    {"ticker": "AVGO", "name": "Broadcom Inc.", "sector": "Semiconductors"},
    {"ticker": "TSM", "name": "Taiwan Semiconductor Mfg.", "sector": "Semiconductors"},
    {"ticker": "ASML", "name": "ASML Holding N.V.", "sector": "Semiconductors"},
    {"ticker": "AMD", "name": "Advanced Micro Devices", "sector": "Semiconductors"},
    {"ticker": "ANET", "name": "Arista Networks Inc.", "sector": "Technology"},
    {"ticker": "NOW", "name": "ServiceNow Inc.", "sector": "Technology"},
    {"ticker": "CRWD", "name": "CrowdStrike Holdings", "sector": "Technology"},
    {"ticker": "PANW", "name": "Palo Alto Networks", "sector": "Technology"},
    {"ticker": "INTU", "name": "Intuit Inc.", "sector": "Technology"},
    {"ticker": "MELI", "name": "MercadoLibre Inc.", "sector": "Consumer Discretionary"},
    {"ticker": "UBER", "name": "Uber Technologies Inc.", "sector": "Technology"},
    {"ticker": "NFLX", "name": "Netflix Inc.", "sector": "Communication Services"},
    {"ticker": "LLY", "name": "Eli Lilly and Co.", "sector": "Healthcare"},
    {"ticker": "ISRG", "name": "Intuitive Surgical Inc.", "sector": "Healthcare"},
    {"ticker": "V", "name": "Visa Inc.", "sector": "Financials"},
    {"ticker": "MA", "name": "Mastercard Inc.", "sector": "Financials"},
    {"ticker": "COST", "name": "Costco Wholesale Corp.", "sector": "Consumer Staples"},
    {"ticker": "AXON", "name": "Axon Enterprise Inc.", "sector": "Industrials"},
    {"ticker": "DUOL", "name": "Duolingo Inc.", "sector": "Consumer Discretionary"},
    {"ticker": "VST", "name": "Vistra Corp.", "sector": "Utilities"},
    {"ticker": "MU", "name": "Micron Technology, Inc.", "sector": "Semiconductors"},
    {"ticker": "APP", "name": "AppLovin Corporation", "sector": "Technology"},
    {"ticker": "LEU", "name": "Centrus Energy Corp.", "sector": "Energy"},
]

# Starter sample holdings so first-run experience immediately shows full analytics
SAMPLE_STARTER_HOLDINGS: list[dict[str, float | str]] = [
    {"ticker": "NVDA", "shares": 8.5, "avg_cost_usd": 112.40, "avg_fx_rate": 34.80},
    {"ticker": "MSFT", "shares": 2.4, "avg_cost_usd": 405.00, "avg_fx_rate": 35.10},
    {"ticker": "GOOGL", "shares": 5.8, "avg_cost_usd": 162.50, "avg_fx_rate": 34.60},
    {"ticker": "META", "shares": 1.6, "avg_cost_usd": 510.00, "avg_fx_rate": 34.90},
    {"ticker": "AMZN", "shares": 4.2, "avg_cost_usd": 182.00, "avg_fx_rate": 34.70},
    {"ticker": "MELI", "shares": 0.35, "avg_cost_usd": 1790.00, "avg_fx_rate": 34.40},
    {"ticker": "LLY", "shares": 0.95, "avg_cost_usd": 790.00, "avg_fx_rate": 35.20},
    {"ticker": "CRWD", "shares": 2.1, "avg_cost_usd": 318.00, "avg_fx_rate": 34.50},
]
