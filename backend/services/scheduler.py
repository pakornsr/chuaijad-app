"""APScheduler background drift monitor, alert engine, and optional webhook notifier."""

from __future__ import annotations

import logging
from typing import Any

import requests
from apscheduler.schedulers.background import BackgroundScheduler
from apscheduler.triggers.cron import CronTrigger

from backend.config import DEFAULT_TIMEZONE
from backend.database import PortfolioDB, utc_now_iso
from backend.engine.market_data import MarketDataService
from backend.engine.rebalancer import build_portfolio_snapshot
from backend.models import TransactionInput
from backend.services.dime_connector import sync_dime_from_imap

logger = logging.getLogger(__name__)


class PortfolioScheduler:
    """Runs automated portfolio health scans, Value/Growth drift alerts, and webhook notifications."""

    def __init__(self, db: PortfolioDB, market_data: MarketDataService) -> None:
        self.db = db
        self.market_data = market_data
        self.scheduler = BackgroundScheduler(timezone=DEFAULT_TIMEZONE)
        self._started = False

    def start(self) -> None:
        if self._started:
            return
        self._configure_jobs()
        self.scheduler.start()
        self._started = True
        logger.info("Dime! PortfolioScheduler started (%s).", DEFAULT_TIMEZONE)

    def stop(self) -> None:
        if self._started:
            self.scheduler.shutdown(wait=False)
            self._started = False

    def reconfigure(self) -> None:
        if self._started:
            self.scheduler.remove_all_jobs()
            self._configure_jobs()

    def _configure_jobs(self) -> None:
        settings = self.db.get_settings()
        if not settings.auto_scan_enabled:
            return
        # Daily scan right before US market open (default 20:00 Bangkok Time)
        self.scheduler.add_job(
            self.run_portfolio_scan,
            trigger=CronTrigger(
                hour=settings.scan_hour_ict,
                minute=settings.scan_minute_ict,
                timezone=DEFAULT_TIMEZONE,
            ),
            id="daily_pre_us_open_scan",
            replace_existing=True,
            kwargs={"force_refresh": True, "job_name": "daily_pre_us_open_scan"},
        )

    def get_status(self) -> dict[str, Any]:
        jobs = []
        if self._started:
            for j in self.scheduler.get_jobs():
                jobs.append(
                    {
                        "id": j.id,
                        "next_run_time": j.next_run_time.isoformat() if j.next_run_time else None,
                    }
                )
        return {
            "running": self._started,
            "timezone": DEFAULT_TIMEZONE,
            "jobs": jobs,
            "recent_runs": self.db.list_scheduler_runs(limit=15),
        }

    def run_portfolio_scan(
        self, force_refresh: bool = False, job_name: str = "manual_scan"
    ) -> dict[str, Any]:
        started = utc_now_iso()
        new_alerts: list[dict[str, str]] = []
        try:
            settings = self.db.get_settings()
            # Optional automatic Gmail/IMAP sync for new KKP/Dime! trade confirmation emails
            conn_cfg = self.db.get_dime_connection(include_secrets=True)
            if (
                conn_cfg.get("imap_auto_sync")
                and conn_cfg.get("imap_email")
                and conn_cfg.get("imap_app_password")
            ):
                fx_now, _ = self.market_data.get_usd_thb_rate(force_refresh=False)
                imap_res = sync_dime_from_imap(
                    email_address=conn_cfg["imap_email"],
                    app_password=conn_cfg["imap_app_password"],
                    imap_host=conn_cfg.get("imap_host", "imap.gmail.com"),
                    pdf_password=conn_cfg.get("pdf_password", ""),
                    lookback_days=7,
                    default_fx=fx_now,
                )
                if imap_res.get("status") == "ok" and imap_res.get("rows"):
                    existing_txs = self.db.list_transactions(limit=200)
                    existing_keys = {
                        (
                            t["timestamp"][:10],
                            t["ticker"],
                            t["action"],
                            round(float(t["shares"]), 4),
                        )
                        for t in existing_txs
                    }
                    added_from_mail = 0
                    for r in imap_res["rows"]:
                        k = (r.date, r.ticker, r.action, round(r.shares, 4))
                        if k not in existing_keys and r.action in ("BUY", "SELL"):
                            self.db.record_transaction(
                                TransactionInput(
                                    timestamp=f"{r.date}T14:30:00+00:00",
                                    ticker=r.ticker,
                                    action=r.action,
                                    shares=r.shares,
                                    price_usd=r.price_usd,
                                    amount_usd=r.amount_usd,
                                    amount_thb=r.amount_thb,
                                    fx_rate=r.fx_rate,
                                    fee_usd=r.fee_usd,
                                    used_free_trade=(r.fee_usd == 0.0),
                                    source="dime_gmail_autosync",
                                    notes=r.notes,
                                ),
                                update_cash=False,
                            )
                            added_from_mail += 1
                    if added_from_mail > 0:
                        self.db.update_dime_connection(
                            is_sample=False,
                            connection_method="gmail_imap",
                            last_synced_at=utc_now_iso(),
                        )

            self.market_data.live_enabled = settings.prefer_live_market_data
            snapshot, all_cards = build_portfolio_snapshot(
                self.db, self.market_data, force_refresh=force_refresh
            )

            # 1. Check fundamental breakdown & drift & valuation alerts per holding
            for h in snapshot.holdings:
                sc = h.scorecard
                if sc.fundamental_breakdown:
                    title = f"EXIT RISK: {h.ticker} fundamental breakdown"
                    msg = (
                        f"{h.ticker} triggered breakdown guardrails ({'; '.join(sc.breakdown_reasons)}). "
                        f"Current weight {h.current_weight_pct:.1f}% → Target 0%."
                    )
                    self.db.add_alert("CRITICAL", "FUNDAMENTAL_BREAKDOWN", h.ticker, title, msg)
                    new_alerts.append({"severity": "CRITICAL", "title": title, "message": msg})

                elif abs(h.drift_pct) >= settings.drift_threshold_pct:
                    direction = "overweight" if h.drift_pct > 0 else "underweight"
                    title = f"Drift Alert: {h.ticker} is {direction} ({h.drift_pct:+.1f}%)"
                    msg = (
                        f"{h.ticker} is at {h.current_weight_pct:.1f}% vs {h.target_weight_pct:.1f}% target "
                        f"(Value {sc.value_score:.0f}, Growth {sc.growth_score:.0f}, MoS {sc.margin_of_safety_pct:+.1f}%)."
                    )
                    self.db.add_alert("WARNING", "DRIFT_ALERT", h.ticker, title, msg)
                    new_alerts.append({"severity": "WARNING", "title": title, "message": msg})

                if sc.valuation_regime == "OVERHEATED" and h.drift_pct > 1.5:
                    title = f"Valuation Heat: {h.ticker} in OVERHEATED zone"
                    msg = (
                        f"{h.ticker} trades at PEG {sc.computed_peg or 0:.2f} / Value Score {sc.value_score:.0f}. "
                        f"Consider trimming excess weight in Dime! and rotating into deeper GARP picks."
                    )
                    self.db.add_alert("WARNING", "OVERVALUED_TRIM", h.ticker, title, msg)
                    new_alerts.append({"severity": "WARNING", "title": title, "message": msg})

            # 2. Deep Value opportunity in watchlist
            for rc in snapshot.rotation_candidates[:2]:
                if rc.score_advantage >= 10.0:
                    title = f"GARP Opportunity: {rc.buy_ticker} (+{rc.score_advantage:.0f} pts vs {rc.replace_ticker})"
                    self.db.add_alert(
                        "INFO", "DEEP_VALUE_OPPORTUNITY", rc.buy_ticker, title, rc.reason
                    )
                    new_alerts.append({"severity": "INFO", "title": title, "message": rc.reason})

            # 3. Free Dime! trade reminder when rebalance is recommended
            if snapshot.rebalance_recommended and settings.free_trades_remaining > 0:
                title = f"Dime! Rebalance Ready ({settings.free_trades_remaining} free trade left)"
                msg = (
                    f"{snapshot.rebalance_reason}. Open Auto-Rebalance to generate your THB/USD Dime! order tickets."
                )
                self.db.add_alert("INFO", "FREE_TRADE_REMINDER", "PORTFOLIO", title, msg)
                new_alerts.append({"severity": "INFO", "title": title, "message": msg})

            # 4. Optional webhook push (Discord / Slack / generic JSON webhook)
            if settings.webhook_url.strip() and new_alerts:
                self._dispatch_webhook(settings.webhook_url.strip(), snapshot.total_portfolio_thb, new_alerts)

            summary = (
                f"Scanned {len(snapshot.holdings)} holdings & {len(all_cards)} universe stocks "
                f"(source={snapshot.data_source_summary}, max_drift={snapshot.max_abs_drift_pct:.1f}%, alerts={len(new_alerts)})."
            )
            self.db.log_scheduler_run(started, job_name, "SUCCESS", summary)
            return {"status": "SUCCESS", "summary": summary, "alerts_triggered": len(new_alerts)}
        except Exception as exc:
            err = f"Scan failed: {exc}"
            logger.exception(err)
            self.db.log_scheduler_run(started, job_name, "FAILED", err)
            return {"status": "FAILED", "summary": err, "alerts_triggered": 0}

    def _dispatch_webhook(
        self, url: str, total_thb: float, alerts: list[dict[str, str]]
    ) -> None:
        lines = [f"**Dime! Value+Growth Portfolio Alert** (฿{total_thb:,.0f})"]
        for a in alerts[:6]:
            lines.append(f"- [{a['severity']}] {a['title']}: {a['message']}")
        body_text = "\n".join(lines)
        payload = {"content": body_text, "text": body_text, "alerts": alerts}
        try:
            requests.post(url, json=payload, timeout=6)
        except Exception as exc:
            logger.warning("Webhook notification failed (%s)", exc)
