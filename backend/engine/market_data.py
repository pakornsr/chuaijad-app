"""Market data & FX fetcher with live Yahoo Finance + SQLite caching + offline fallback."""

from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import Any

from backend.config import DEFAULT_USD_THB_RATE, QUOTE_CACHE_TTL_MINUTES
from backend.database import PortfolioDB, utc_now_iso
from backend.engine.seed_universe import OFFLINE_FUNDAMENTALS, generate_synthetic_monthly_series
from backend.models import StockFundamentals

logger = logging.getLogger(__name__)


def _parse_iso(ts: str) -> datetime | None:
    try:
        dt = datetime.fromisoformat(ts)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    except Exception:
        return None


def _safe_float(val: Any, default: float | None = None) -> float | None:
    if val is None:
        return default
    try:
        f = float(val)
        if f != f or f in (float("inf"), float("-inf")):  # NaN / Inf guard
            return default
        return f
    except (TypeError, ValueError):
        return default


class MarketDataService:
    """Provides US equity quotes, fundamentals, FX (USD/THB), and historical prices."""

    def __init__(self, db: PortfolioDB, live_enabled: bool = True) -> None:
        self.db = db
        self.live_enabled = live_enabled

    def _is_fresh(self, fetched_at: str, ttl_minutes: int = QUOTE_CACHE_TTL_MINUTES) -> bool:
        dt = _parse_iso(fetched_at)
        if not dt:
            return False
        return (datetime.now(timezone.utc) - dt) < timedelta(minutes=ttl_minutes)

    def get_usd_thb_rate(self, force_refresh: bool = False) -> tuple[float, str]:
        """Returns (usd_thb_rate, source)."""
        cached = self.db.get_cached_fx("USDTHB")
        if cached and not force_refresh and self._is_fresh(cached["fetched_at"], ttl_minutes=30):
            return float(cached["rate"]), str(cached["data_source"])

        if self.live_enabled:
            try:
                import yfinance as yf

                fx = yf.Ticker("THB=X")
                hist = fx.history(period="5d")
                if hist is not None and not hist.empty:
                    rate = _safe_float(hist["Close"].dropna().iloc[-1])
                    if rate and 20.0 < rate < 60.0:
                        self.db.set_cached_fx(rate, "live_yfinance", "USDTHB")
                        return round(rate, 4), "live_yfinance"
            except Exception as exc:
                logger.info("Live USD/THB fetch unavailable (%s); falling back.", exc)

        if cached:
            return float(cached["rate"]), f"cached_{cached['data_source']}"

        return DEFAULT_USD_THB_RATE, "offline_snapshot"

    def _from_offline_seed(self, ticker: str) -> StockFundamentals:
        t = ticker.upper()
        ref = OFFLINE_FUNDAMENTALS.get(t)
        if ref:
            price = float(ref["price_usd"])
            prev = float(ref.get("prev_close_usd", price))
            chg = ((price - prev) / prev * 100.0) if prev > 0 else 0.0
            return StockFundamentals(
                ticker=t,
                day_change_pct=round(chg, 2),
                data_source="offline_snapshot",
                fetched_at=utc_now_iso(),
                **ref,
            )

        # Generic conservative profile for an unknown ticker when offline
        return StockFundamentals(
            ticker=t,
            name=f"{t} Inc.",
            sector="Technology",
            price_usd=100.0,
            prev_close_usd=99.5,
            day_change_pct=0.50,
            market_cap_b=25.0,
            revenue_growth_yoy=0.14,
            eps_growth_yoy=0.15,
            forward_eps_growth=0.15,
            gross_margin=0.52,
            operating_margin=0.18,
            fcf_margin=0.14,
            roe=0.18,
            trailing_pe=28.0,
            forward_pe=24.0,
            peg_ratio=1.60,
            price_to_book=5.5,
            ev_to_ebitda=19.0,
            fcf_yield=0.028,
            forward_eps=4.17,
            fcf_per_share=2.80,
            debt_to_equity=0.45,
            current_ratio=1.50,
            beta=1.20,
            fifty_two_week_high=118.0,
            fifty_two_week_low=78.0,
            two_hundred_day_avg=96.0,
            data_source="offline_snapshot",
            fetched_at=utc_now_iso(),
        )

    def _fetch_yfinance_single(self, ticker: str) -> StockFundamentals | None:
        try:
            import yfinance as yf

            tk = yf.Ticker(ticker)
            info = tk.info or {}
            price = _safe_float(
                info.get("currentPrice")
                or info.get("regularMarketPrice")
                or info.get("previousClose")
            )
            if not price or price <= 0:
                hist = tk.history(period="5d")
                if hist is not None and not hist.empty:
                    price = _safe_float(hist["Close"].dropna().iloc[-1])
            if not price or price <= 0:
                return None

            seed = OFFLINE_FUNDAMENTALS.get(ticker.upper(), {})
            prev = _safe_float(info.get("previousClose"), price) or price
            day_chg = ((price - prev) / prev * 100.0) if prev > 0 else 0.0

            mcap = _safe_float(info.get("marketCap"))
            mcap_b = round(mcap / 1e9, 2) if mcap and mcap > 0 else float(seed.get("market_cap_b", 50.0))

            fcf = _safe_float(info.get("freeCashflow"))
            shares_out = _safe_float(info.get("sharesOutstanding"))
            total_rev = _safe_float(info.get("totalRevenue"))

            fcf_yield = (
                (fcf / mcap)
                if (fcf is not None and mcap and mcap > 0)
                else _safe_float(seed.get("fcf_yield"), 0.025)
            )
            fcf_margin = (
                (fcf / total_rev)
                if (fcf is not None and total_rev and total_rev > 0)
                else _safe_float(seed.get("fcf_margin"), 0.16)
            )
            fcf_ps = (
                (fcf / shares_out)
                if (fcf is not None and shares_out and shares_out > 0)
                else (_safe_float(seed.get("fcf_per_share")) or (price * (fcf_yield or 0.02)))
            )

            rev_g = _safe_float(info.get("revenueGrowth"))
            if rev_g is None:
                rev_g = float(seed.get("revenue_growth_yoy", 0.14))

            eps_g = _safe_float(info.get("earningsGrowth") or info.get("earningsQuarterlyGrowth"))
            if eps_g is None:
                eps_g = float(seed.get("eps_growth_yoy", rev_g))

            fwd_pe = _safe_float(info.get("forwardPE"), seed.get("forward_pe"))
            trl_pe = _safe_float(info.get("trailingPE"), seed.get("trailing_pe"))
            fwd_eps = _safe_float(info.get("forwardEps"), seed.get("forward_eps"))
            trl_eps = _safe_float(info.get("trailingEps"))

            # Infer forward EPS growth if Yahoo omits it
            fwd_eps_g = seed.get("forward_eps_growth")
            if fwd_eps and trl_eps and trl_eps > 0 and fwd_eps > 0:
                inferred = (fwd_eps - trl_eps) / trl_eps
                if -0.4 <= inferred <= 1.2:
                    fwd_eps_g = inferred
            if fwd_eps_g is None:
                fwd_eps_g = max(-0.2, min(0.6, 0.5 * rev_g + 0.5 * eps_g))

            peg = _safe_float(info.get("pegRatio") or info.get("trailingPegRatio"))
            if peg is None and fwd_pe and fwd_eps_g and fwd_eps_g > 0.02:
                peg = round(fwd_pe / (fwd_eps_g * 100.0), 2)

            dte_raw = _safe_float(info.get("debtToEquity"))
            # Yahoo reports debtToEquity in percent (e.g. 45.2 for 0.452)
            dte = (dte_raw / 100.0) if (dte_raw is not None and dte_raw > 5.0) else dte_raw
            if dte is None:
                dte = _safe_float(seed.get("debt_to_equity"), 0.45)

            sector_raw = str(info.get("sector") or seed.get("sector") or "Technology")
            industry_raw = str(info.get("industry") or "")
            if "Semiconductor" in industry_raw:
                sector_raw = "Semiconductors"

            return StockFundamentals(
                ticker=ticker.upper(),
                name=str(info.get("shortName") or info.get("longName") or seed.get("name") or ticker.upper()),
                sector=sector_raw,
                price_usd=round(price, 2),
                prev_close_usd=round(prev, 2),
                day_change_pct=round(day_chg, 2),
                market_cap_b=mcap_b,
                revenue_growth_yoy=round(float(rev_g), 4),
                eps_growth_yoy=round(float(eps_g), 4),
                forward_eps_growth=round(float(fwd_eps_g), 4),
                gross_margin=round(float(_safe_float(info.get("grossMargins"), seed.get("gross_margin", 0.52)) or 0.52), 4),
                operating_margin=round(float(_safe_float(info.get("operatingMargins"), seed.get("operating_margin", 0.20)) or 0.20), 4),
                fcf_margin=round(float(fcf_margin or 0.16), 4),
                roe=round(float(_safe_float(info.get("returnOnEquity"), seed.get("roe", 0.20)) or 0.20), 4),
                trailing_pe=round(trl_pe, 2) if trl_pe and trl_pe > 0 else None,
                forward_pe=round(fwd_pe, 2) if fwd_pe and fwd_pe > 0 else None,
                peg_ratio=round(peg, 2) if peg and peg > 0 else None,
                price_to_book=_safe_float(info.get("priceToBook"), seed.get("price_to_book")),
                ev_to_ebitda=_safe_float(info.get("enterpriseToEbitda"), seed.get("ev_to_ebitda")),
                fcf_yield=round(float(fcf_yield), 4) if fcf_yield is not None else None,
                forward_eps=round(float(fwd_eps), 2) if fwd_eps else None,
                fcf_per_share=round(float(fcf_ps), 2) if fcf_ps else None,
                debt_to_equity=round(float(dte), 3) if dte is not None else None,
                current_ratio=_safe_float(info.get("currentRatio"), seed.get("current_ratio", 1.5)),
                beta=round(float(_safe_float(info.get("beta"), seed.get("beta", 1.15)) or 1.15), 2),
                fifty_two_week_high=_safe_float(info.get("fiftyTwoWeekHigh"), seed.get("fifty_two_week_high")),
                fifty_two_week_low=_safe_float(info.get("fiftyTwoWeekLow"), seed.get("fifty_two_week_low")),
                two_hundred_day_avg=_safe_float(info.get("twoHundredDayAverage"), seed.get("two_hundred_day_avg")),
                analyst_target_mean=_safe_float(
                    info.get("targetMeanPrice") or info.get("targetMedianPrice"),
                    seed.get("analyst_target_mean"),
                ),
                analyst_target_high=_safe_float(info.get("targetHighPrice"), seed.get("analyst_target_high")),
                analyst_target_low=_safe_float(info.get("targetLowPrice"), seed.get("analyst_target_low")),
                analyst_count=int(_safe_float(info.get("numberOfAnalystOpinions"), seed.get("analyst_count", 0)) or 0),
                analyst_rating=str(info.get("recommendationKey") or seed.get("analyst_rating") or ""),
                data_source="live_yfinance",
                fetched_at=utc_now_iso(),
            )
        except Exception as exc:
            logger.info("Yahoo Finance fetch failed for %s: %s", ticker, exc)
            return None

    def get_fundamentals(
        self, ticker: str, force_refresh: bool = False
    ) -> StockFundamentals:
        t = ticker.strip().upper()
        cached = self.db.get_cached_fundamental(t)
        if (
            cached
            and not force_refresh
            and cached["data_source"] == "live_yfinance"
            and self._is_fresh(cached["fetched_at"])
        ):
            data = dict(cached["payload"])
            data["data_source"] = "cached_yfinance"
            # Backfill analyst targets from reference seed if cached pre-upgrade payload lacks them
            seed = OFFLINE_FUNDAMENTALS.get(t, {})
            if not data.get("analyst_target_mean") and seed.get("analyst_target_mean"):
                data["analyst_target_mean"] = seed["analyst_target_mean"]
                data["analyst_target_high"] = seed.get("analyst_target_high")
                data["analyst_target_low"] = seed.get("analyst_target_low")
                data["analyst_count"] = seed.get("analyst_count", 0)
            return StockFundamentals.model_validate(data)

        if self.live_enabled:
            live = self._fetch_yfinance_single(t)
            if live is not None:
                self.db.set_cached_fundamental(t, live.model_dump(), "live_yfinance")
                # Keep universe metadata fresh
                self.db.add_to_universe(t, live.name, live.sector)
                return live

        if cached and cached["data_source"] == "live_yfinance":
            data = dict(cached["payload"])
            data["data_source"] = "cached_yfinance"
            seed = OFFLINE_FUNDAMENTALS.get(t, {})
            if not data.get("analyst_target_mean") and seed.get("analyst_target_mean"):
                data["analyst_target_mean"] = seed["analyst_target_mean"]
                data["analyst_target_high"] = seed.get("analyst_target_high")
                data["analyst_target_low"] = seed.get("analyst_target_low")
                data["analyst_count"] = seed.get("analyst_count", 0)
            return StockFundamentals.model_validate(data)

        return self._from_offline_seed(t)

    def get_batch_fundamentals(
        self, tickers: list[str], force_refresh: bool = False
    ) -> dict[str, StockFundamentals]:
        unique = sorted({t.strip().upper() for t in tickers if t.strip()})
        result: dict[str, StockFundamentals] = {}
        for t in unique:
            result[t] = self.get_fundamentals(t, force_refresh=force_refresh)
        return result

    def get_monthly_price_history(
        self, tickers: list[str], years: int = 3
    ) -> tuple[dict[str, list[tuple[str, float]]], str]:
        """Returns ({ticker: [(YYYY-MM-DD, close_usd), ...]}, data_source)."""
        months = years * 12
        unique = sorted({t.strip().upper() for t in tickers if t.strip()})
        out: dict[str, list[tuple[str, float]]] = {}
        live_hits = 0

        if self.live_enabled:
            try:
                import yfinance as yf

                period_str = f"{max(1, min(5, years))}y"
                df = yf.download(
                    unique,
                    period=period_str,
                    interval="1mo",
                    auto_adjust=True,
                    progress=False,
                    threads=False,
                )
                if df is not None and not df.empty and "Close" in df:
                    closes = df["Close"]
                    for t in unique:
                        try:
                            if len(unique) == 1:
                                s = closes.dropna()
                            elif t in closes.columns:
                                s = closes[t].dropna()
                            else:
                                continue
                            if len(s) >= max(6, months // 2):
                                out[t] = [
                                    (idx.strftime("%Y-%m-%d"), round(float(val), 2))
                                    for idx, val in s.items()
                                ]
                                live_hits += 1
                        except Exception:
                            continue
            except Exception as exc:
                logger.info("Historical batch download fallback (%s)", exc)

        # Fill any missing tickers with deterministic realistic series
        for t in unique:
            if t not in out:
                out[t] = generate_synthetic_monthly_series(t, months=months)

        if live_hits == len(unique) and live_hits > 0:
            source = "live_yfinance"
        elif live_hits > 0:
            source = "mixed_live_and_synthetic"
        else:
            source = "offline_synthetic_model"

        return out, source
