"""FastAPI REST backend for the Dime! Value + Growth Auto-Adjusting Portfolio Co-Pilot."""

from __future__ import annotations

import csv
import io
import json
import os
import re
from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, File, Form, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, Field

from backend.config import STRATEGY_PRESETS
from backend.database import PortfolioDB
from backend.engine.backtester import run_backtest
from backend.engine.market_data import MarketDataService
from backend.engine.rebalancer import build_portfolio_snapshot, generate_rebalance_plan
from backend.engine.scoring import score_stock
from backend.models import (
    BacktestRequest,
    CashBalance,
    HoldingInput,
    ParsedImportRow,
    RebalancePlan,
    RebalanceRequest,
    StrategySettings,
    TransactionInput,
)
from backend.services.dime_connector import (
    parse_dime_pasted_text,
    parse_dime_screenshot_bytes,
    parse_eml_bytes,
    sync_dime_from_imap,
)
from backend.services.importer import (
    generate_sample_csv_template,
    parse_csv_bytes,
    parse_dime_pdf_bytes,
)
from backend.services.scheduler import PortfolioScheduler
from backend.services.thesis_scraper import ThesisResearchService


class ResetPortfolioRequest(BaseModel):
    action: str = Field(pattern="^(clear|sample)$")
    reset_cash: bool = False


class ExecutePlanRequest(BaseModel):
    record_deposit: bool = True


class AddTickerRequest(BaseModel):
    ticker: str
    name: str = ""
    sector: str = ""


class CommitImportRequest(BaseModel):
    rows: list[ParsedImportRow]
    replace_existing_holdings: bool = False
    update_cash_balance: bool = False
    connection_method: str = "pdf_csv"
    cash_thb: float | None = None
    cash_usd_fcd: float | None = None


class SmartPasteRequest(BaseModel):
    raw_text: str


class BulkHoldingsRequest(BaseModel):
    holdings: list[HoldingInput]
    thb_balance: float | None = None
    usd_fcd_balance: float | None = None
    connection_method: str = "direct_dime_us"


class ImapSyncRequest(BaseModel):
    email_address: str = ""
    app_password: str = ""
    imap_host: str = "imap.gmail.com"
    imap_port: int = 993
    pdf_password: str = ""
    lookback_days: int = Field(default=365, ge=7, le=3650)
    save_credentials: bool = False
    enable_auto_sync: bool = False
    replace_existing: bool = True


class BatchThesisRequest(BaseModel):
    tickers: list[str]
    refresh: bool = False


def create_app(db_path: str | None = None, start_scheduler: bool = True, live_market_data: bool = True) -> FastAPI:
    db = PortfolioDB(db_path=db_path)
    settings_init = db.get_settings()
    market_data = MarketDataService(
        db=db,
        live_enabled=live_market_data and settings_init.prefer_live_market_data,
    )
    scheduler = PortfolioScheduler(db=db, market_data=market_data)
    thesis_service = ThesisResearchService(db=db, live_enabled=live_market_data)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        if start_scheduler:
            scheduler.start()
            # Run one lightweight offline-safe initial scan so Alerts tab has immediate insights
            if not db.list_alerts(limit=1):
                scheduler.run_portfolio_scan(force_refresh=False, job_name="startup_health_check")
        try:
            yield
        finally:
            if start_scheduler:
                scheduler.stop()

    app = FastAPI(
        title="Dime! Value + Growth Auto-Adjusting Portfolio API",
        version="1.0.0",
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    # Expose internal handles for tests
    app.state.db = db
    app.state.market_data = market_data
    app.state.scheduler = scheduler
    app.state.thesis_service = thesis_service

    # ---------------- Health ----------------

    @app.get("/api/health")
    def health() -> dict[str, Any]:
        fx, fx_src = market_data.get_usd_thb_rate(force_refresh=False)
        return {
            "status": "ok",
            "db_path": str(db.db_path),
            "usd_thb_rate": fx,
            "fx_source": fx_src,
            "holdings_count": len(db.list_holdings()),
            "universe_count": len(db.list_universe()),
            "scheduler_running": scheduler.get_status()["running"],
        }

    # ---------------- Portfolio Snapshot & Ledger ----------------

    @app.get("/api/portfolio/snapshot")
    def get_portfolio_snapshot(refresh: bool = Query(default=False)):
        settings = db.get_settings()
        market_data.live_enabled = live_market_data and settings.prefer_live_market_data
        snapshot, _ = build_portfolio_snapshot(db, market_data, force_refresh=refresh)
        return snapshot

    @app.get("/api/portfolio/performance")
    def get_portfolio_performance():
        snapshot, _ = build_portfolio_snapshot(db, market_data, force_refresh=False)
        return snapshot.lifetime

    @app.put("/api/portfolio/cash")
    def update_cash(payload: CashBalance) -> CashBalance:
        return db.set_cash(payload.thb_balance, payload.usd_fcd_balance)

    @app.post("/api/portfolio/holdings")
    def upsert_holding(item: HoldingInput) -> dict[str, Any]:
        return db.upsert_holding(item)

    @app.delete("/api/portfolio/holdings/{ticker}")
    def remove_holding(ticker: str) -> dict[str, Any]:
        deleted = db.delete_holding(ticker)
        if not deleted:
            raise HTTPException(status_code=404, detail=f"Holding {ticker.upper()} not found")
        return {"deleted": True, "ticker": ticker.upper()}

    @app.post("/api/portfolio/reset")
    def reset_portfolio(req: ResetPortfolioRequest) -> dict[str, Any]:
        if req.action == "clear":
            db.clear_portfolio(reset_cash=req.reset_cash)
            return {"status": "cleared"}
        db.reset_to_sample()
        return {"status": "sample_restored"}

    @app.get("/api/portfolio/transactions")
    def get_transactions(limit: int = Query(default=100, ge=1, le=500)):
        return {"transactions": db.list_transactions(limit=limit)}

    @app.post("/api/portfolio/transactions")
    def add_transaction(tx: TransactionInput):
        return db.record_transaction(tx, update_cash=True)

    # ---------------- Rebalance Engine ----------------

    @app.post("/api/rebalance/plan", response_model=RebalancePlan)
    def create_rebalance_plan(req: RebalanceRequest):
        snapshot, all_cards = build_portfolio_snapshot(db, market_data, force_refresh=False)
        # Ensure any user-specified rotation ticker is fetched & scored even if not yet in universe
        for rt in req.rotation_tickers:
            t = rt.strip().upper()
            if t and t not in all_cards:
                f = market_data.get_fundamentals(t)
                all_cards[t] = score_stock(f, snapshot.settings)

        plan = generate_rebalance_plan(snapshot, req, all_cards)
        db.save_rebalance_plan(
            plan_id=plan.plan_id,
            mode=plan.mode,
            new_deposit_thb=plan.new_deposit_thb,
            plan_json=plan.model_dump_json(),
            status="DRAFT",
        )
        return plan

    @app.get("/api/rebalance/plans")
    def list_plans(limit: int = Query(default=15, ge=1, le=100)):
        return {"plans": db.list_rebalance_plans(limit=limit)}

    @app.post("/api/rebalance/plans/{plan_id}/execute")
    def execute_plan(plan_id: str, req: ExecutePlanRequest = ExecutePlanRequest()):
        row = db.get_rebalance_plan(plan_id)
        if not row:
            raise HTTPException(status_code=404, detail="Rebalance plan not found")
        if row["status"] == "EXECUTED":
            raise HTTPException(status_code=400, detail="Plan was already marked executed")

        plan = RebalancePlan.model_validate_json(row["plan_json"])

        if req.record_deposit and plan.new_deposit_thb > 0:
            db.record_transaction(
                TransactionInput(
                    ticker="THB",
                    action="DEPOSIT_THB",
                    amount_thb=plan.new_deposit_thb,
                    amount_usd=round(plan.new_deposit_thb / plan.usd_thb_rate, 2),
                    fx_rate=plan.usd_thb_rate,
                    source="rebalance_plan",
                    notes=f"Deposit for Dime! plan {plan.plan_id}",
                ),
                update_cash=True,
            )

        recorded = []
        for ticket in plan.tickets:
            tx = db.record_transaction(
                TransactionInput(
                    ticker=ticket.ticker,
                    action=ticket.action,
                    shares=ticket.estimated_shares,
                    price_usd=ticket.price_usd,
                    amount_usd=ticket.amount_usd,
                    amount_thb=ticket.amount_thb,
                    fx_rate=plan.usd_thb_rate,
                    fee_usd=round(ticket.commission_usd + ticket.regulatory_fee_usd, 4),
                    used_free_trade=ticket.used_free_trade,
                    source="rebalance_plan",
                    notes=f"Executed from plan {plan.plan_id}: {ticket.reason[:120]}",
                ),
                update_cash=True,
            )
            recorded.append(tx)

        db.mark_plan_executed(plan_id)
        return {
            "status": "EXECUTED",
            "plan_id": plan_id,
            "transactions_recorded": len(recorded),
        }

    # ---------------- US Growth + Value Screener ----------------

    @app.get("/api/universe/screener")
    def get_screener(refresh: bool = Query(default=False)):
        settings = db.get_settings()
        held_set = {h["ticker"] for h in db.list_holdings()}
        uni_tickers = sorted({u["ticker"] for u in db.list_universe()} | held_set)
        fmap = market_data.get_batch_fundamentals(uni_tickers, force_refresh=refresh)

        items = []
        for t, f in fmap.items():
            sc = score_stock(f, settings)
            d = sc.model_dump()
            d["is_held"] = t in held_set
            items.append(d)

        items.sort(key=lambda x: x["composite_score"], reverse=True)
        return {"count": len(items), "stocks": items}

    @app.post("/api/universe/add")
    def add_ticker(req: AddTickerRequest):
        t = req.ticker.strip().upper().replace("$", "")
        if not t or len(t) > 10:
            raise HTTPException(status_code=400, detail="Invalid ticker symbol")
        f = market_data.get_fundamentals(t, force_refresh=True)
        db.add_to_universe(t, req.name or f.name, req.sector or f.sector)
        sc = score_stock(f, db.get_settings())
        return {"added": t, "scorecard": sc}

    @app.delete("/api/universe/{ticker}")
    def delete_ticker(ticker: str):
        t = ticker.strip().upper()
        held = {h["ticker"] for h in db.list_holdings()}
        if t in held:
            raise HTTPException(
                status_code=400,
                detail=f"{t} is currently held in your portfolio; remove holding first.",
            )
        db.remove_from_universe(t)
        return {"deleted": True, "ticker": t}

    # ---------------- Backtester ----------------

    @app.post("/api/backtest/run")
    def execute_backtest(req: BacktestRequest):
        settings = db.get_settings()
        held = [h["ticker"] for h in db.list_holdings()]
        return run_backtest(
            request=req,
            market_data=market_data,
            default_tickers=held,
            base_settings=settings,
        )

    # ---------------- Dime! PDF / CSV Import & Export ----------------

    @app.post("/api/import/preview")
    async def preview_import(
        file: UploadFile = File(...),
        password: str = Form(default=""),
    ):
        raw = await file.read()
        fname = file.filename or "upload"
        fx, _ = market_data.get_usd_thb_rate()

        lower = fname.lower()
        if lower.endswith(".pdf"):
            return parse_dime_pdf_bytes(raw, filename=fname, password=password or None, default_fx=fx)
        if lower.endswith(".eml"):
            return parse_eml_bytes(raw, filename=fname, pdf_password=password or None, default_fx=fx)
        return parse_csv_bytes(raw, filename=fname, default_fx=fx)

    @app.post("/api/import/commit")
    def commit_import(req: CommitImportRequest):
        if req.replace_existing_holdings:
            db.clear_portfolio(reset_cash=False)

        imported_count = 0
        for r in req.rows:
            if r.action == "HOLDING":
                db.upsert_holding(
                    HoldingInput(
                        ticker=r.ticker,
                        shares=r.shares,
                        avg_cost_usd=r.price_usd,
                        avg_fx_rate=r.fx_rate,
                        notes=r.notes,
                    )
                )
            else:
                db.record_transaction(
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
                        source="dime_import",
                        notes=r.notes,
                    ),
                    update_cash=req.update_cash_balance,
                )
            imported_count += 1

        if req.cash_thb is not None or req.cash_usd_fcd is not None:
            cur_cash = db.get_cash()
            db.set_cash(
                cur_cash.thb_balance if req.cash_thb is None else req.cash_thb,
                cur_cash.usd_fcd_balance if req.cash_usd_fcd is None else req.cash_usd_fcd,
            )

        from backend.database import utc_now_iso

        db.update_dime_connection(
            is_sample=False,
            connection_method=req.connection_method,
            last_synced_at=utc_now_iso(),
        )
        return {"status": "committed", "rows_imported": imported_count}

    # ---------------- Dime! US Portfolio Direct Sync Connectors ----------------

    @app.get("/api/dime/status")
    def get_dime_connection_status():
        return db.get_dime_connection(include_secrets=False)

    @app.post("/api/dime/sync-now")
    def dime_sync_now(lookback_days: int = Query(default=45, ge=7, le=365)):
        """On-demand sync triggered by Dashboard button: Gmail IMAP / CLI + inbox/ + live quotes & targets."""
        from backend.cli import _sync_via_gmail_cli, _sync_via_inbox_folder
        from backend.database import utc_now_iso

        settings = db.get_settings()
        market_data.live_enabled = live_market_data and settings.prefer_live_market_data
        fx_now, _ = market_data.get_usd_thb_rate(force_refresh=True)
        conn_cfg = db.get_dime_connection(include_secrets=True)
        imap_email = conn_cfg.get("imap_email") or os.environ.get("DIME_IMAP_EMAIL", "")
        imap_app_pw = re.sub(
            r"\s+", "", conn_cfg.get("imap_app_password") or os.environ.get("DIME_IMAP_APP_PASSWORD", "")
        )
        imap_host = conn_cfg.get("imap_host") or os.environ.get("DIME_IMAP_HOST", "imap.gmail.com")
        pdf_pw = conn_cfg.get("pdf_password", "") or os.environ.get("DIME_PDF_PASSWORD", "")

        email_added = 0
        emails_scanned = 0
        email_status = "not_configured"
        warnings: list[str] = []

        if imap_email and imap_app_pw:
            imap_res = sync_dime_from_imap(
                email_address=imap_email,
                app_password=imap_app_pw,
                imap_host=imap_host,
                pdf_password=pdf_pw,
                lookback_days=lookback_days,
                default_fx=fx_now,
            )
            emails_scanned = int(imap_res.get("emails_scanned", 0))
            if imap_res.get("status") == "ok":
                email_status = "synced_imap"
                existing_txs = db.list_transactions(limit=500)
                existing_keys = {
                    (t["timestamp"][:10], t["ticker"], t["action"], round(float(t["shares"]), 4))
                    for t in existing_txs
                }
                for r in imap_res.get("rows", []):
                    if r.action not in ("BUY", "SELL"):
                        continue
                    key = (r.date, r.ticker, r.action, round(r.shares, 4))
                    if key not in existing_keys:
                        db.record_transaction(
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
                                source="dime_imap_button",
                                notes=r.notes,
                            ),
                            update_cash=False,
                        )
                        existing_keys.add(key)
                        email_added += 1
                db.update_dime_connection(
                    is_sample=False,
                    connection_method="gmail_imap",
                    last_synced_at=utc_now_iso(),
                )
            else:
                email_status = str(imap_res.get("status") or "imap_error")
                warnings.extend(imap_res.get("warnings", []))
        else:
            added_cli, cli_st = _sync_via_gmail_cli(db, pdf_pw, fx_now)
            if cli_st == "gmail_cli_ok":
                email_added = added_cli
                email_status = "synced_gmail_cli"
            else:
                email_status = "needs_email_setup"

        inbox_added = _sync_via_inbox_folder(db, pdf_pw, fx_now)
        snap, _ = build_portfolio_snapshot(db, market_data, force_refresh=True)

        if email_status == "needs_email_setup":
            msg = (
                f"อัปเดตราคาตลาดและ Analyst Target ล่าสุดแล้ว (inbox +{inbox_added}) · "
                "ยังไม่ได้ตั้งค่า Gmail App Password กดตั้งค่าครั้งเดียวเพื่อซิงก์อีเมลจากปุ่มนี้ได้เลย"
            )
        elif email_status in ("synced_imap", "synced_gmail_cli"):
            msg = (
                f"ซิงก์อีเมล Dime! เรียบร้อย (สแกน {emails_scanned} ฉบับ · รายการใหม่ +{email_added + inbox_added}) "
                f"และอัปเดตราคาสด + Target Price แล้ว (FX ฿{snap.usd_thb_rate:.2f})"
            )
        else:
            msg = warnings[0] if warnings else "ซิงก์อีเมลไม่สำเร็จ แต่อัปเดตราคาตลาดล่าสุดให้แล้ว"

        return {
            "status": email_status,
            "emails_scanned": emails_scanned,
            "new_trades_added": email_added + inbox_added,
            "warnings": warnings,
            "message": msg,
            "usd_thb_rate": snap.usd_thb_rate,
        }

    @app.put("/api/dime/holdings/bulk")
    def bulk_save_dime_holdings(req: BulkHoldingsRequest):
        saved_count = db.bulk_replace_holdings(
            items=req.holdings,
            thb_balance=req.thb_balance,
            usd_fcd_balance=req.usd_fcd_balance,
            connection_method=req.connection_method,
        )
        # Pre-warm market fundamentals for newly added user tickers
        for h in req.holdings:
            market_data.get_fundamentals(h.ticker, force_refresh=False)
        return {"status": "synced", "holdings_saved": saved_count}

    @app.post("/api/dime/smart-paste")
    def dime_smart_paste(req: SmartPasteRequest):
        fx, _ = market_data.get_usd_thb_rate()
        uni = [u["ticker"] for u in db.list_universe()]
        fmap = market_data.get_batch_fundamentals(uni, force_refresh=False)
        price_lookup = {t: f.price_usd for t, f in fmap.items()}
        return parse_dime_pasted_text(req.raw_text, default_fx=fx, price_lookup=price_lookup)

    @app.post("/api/dime/screenshot")
    async def dime_screenshot_preview(
        file: UploadFile = File(...),
        gemini_api_key: str = Form(default=""),
    ):
        raw = await file.read()
        fx, _ = market_data.get_usd_thb_rate()
        return parse_dime_screenshot_bytes(
            raw,
            filename=file.filename or "dime_screenshot.png",
            gemini_api_key=gemini_api_key,
            default_fx=fx,
        )

    @app.post("/api/dime/imap/preview")
    def dime_imap_preview(req: ImapSyncRequest):
        saved = db.get_dime_connection(include_secrets=True)
        email_addr = (
            req.email_address.strip()
            or saved.get("imap_email", "")
            or os.environ.get("DIME_IMAP_EMAIL", "")
        )
        app_pw = re.sub(
            r"\s+",
            "",
            req.app_password.strip()
            or saved.get("imap_app_password", "")
            or os.environ.get("DIME_IMAP_APP_PASSWORD", ""),
        )
        pdf_pw = (
            req.pdf_password.strip()
            or saved.get("pdf_password", "")
            or os.environ.get("DIME_PDF_PASSWORD", "")
        )
        imap_host = (
            req.imap_host.strip()
            or saved.get("imap_host", "")
            or os.environ.get("DIME_IMAP_HOST", "imap.gmail.com")
        )
        if not email_addr or not app_pw:
            raise HTTPException(
                status_code=400,
                detail="กรุณาระบุอีเมลและ App Password เพื่อเชื่อมต่อกล่องจดหมาย Dime!",
            )
        fx, _ = market_data.get_usd_thb_rate()
        return sync_dime_from_imap(
            email_address=email_addr,
            app_password=app_pw,
            imap_host=imap_host,
            imap_port=req.imap_port,
            pdf_password=pdf_pw,
            lookback_days=req.lookback_days,
            default_fx=fx,
        )

    @app.post("/api/dime/imap/sync")
    def dime_imap_sync(req: ImapSyncRequest):
        saved = db.get_dime_connection(include_secrets=True)
        email_addr = (
            req.email_address.strip()
            or saved.get("imap_email", "")
            or os.environ.get("DIME_IMAP_EMAIL", "")
        )
        app_pw = re.sub(
            r"\s+",
            "",
            req.app_password.strip()
            or saved.get("imap_app_password", "")
            or os.environ.get("DIME_IMAP_APP_PASSWORD", ""),
        )
        pdf_pw = (
            req.pdf_password.strip()
            or saved.get("pdf_password", "")
            or os.environ.get("DIME_PDF_PASSWORD", "")
        )
        imap_host = (
            req.imap_host.strip()
            or saved.get("imap_host", "")
            or os.environ.get("DIME_IMAP_HOST", "imap.gmail.com")
        )
        if not email_addr or not app_pw:
            raise HTTPException(
                status_code=400,
                detail="กรุณาระบุอีเมลและ App Password เพื่อซิงก์อีเมลยืนยันซื้อขาย Dime!",
            )
        fx, _ = market_data.get_usd_thb_rate()
        res = sync_dime_from_imap(
            email_address=email_addr,
            app_password=app_pw,
            imap_host=imap_host,
            imap_port=req.imap_port,
            pdf_password=pdf_pw,
            lookback_days=req.lookback_days,
            default_fx=fx,
        )
        if res["status"] != "ok":
            return res

        if req.save_credentials:
            db.update_dime_connection(
                imap_email=email_addr,
                imap_host=imap_host,
                imap_app_password=app_pw,
                pdf_password=pdf_pw,
                imap_auto_sync=req.enable_auto_sync,
            )
            try:
                os.chmod(db.db_path, 0o600)
            except OSError:
                pass

        rows: list[ParsedImportRow] = res["rows"]
        committed_count = 0
        if rows:
            if req.replace_existing:
                db.clear_portfolio(reset_cash=False)

            trade_rows = [r for r in rows if r.action in ("BUY", "SELL")]
            holding_rows = [r for r in rows if r.action == "HOLDING"]

            if trade_rows:
                existing_txs = db.list_transactions(limit=1000)
                existing_keys = {
                    (t["timestamp"][:10], t["ticker"], t["action"], round(float(t["shares"]), 4))
                    for t in existing_txs
                }
                for r in trade_rows:
                    key = (r.date, r.ticker, r.action, round(r.shares, 4))
                    if key in existing_keys:
                        continue
                    db.record_transaction(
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
                            source="dime_gmail_imap",
                            notes=r.notes,
                        ),
                        update_cash=False,
                    )
                    existing_keys.add(key)
                    committed_count += 1
            elif holding_rows:
                for r in holding_rows:
                    db.upsert_holding(
                        HoldingInput(
                            ticker=r.ticker,
                            shares=r.shares,
                            avg_cost_usd=r.price_usd,
                            avg_fx_rate=r.fx_rate,
                            notes=r.notes,
                        )
                    )
                    committed_count += 1

            from backend.database import utc_now_iso

            db.update_dime_connection(
                is_sample=False,
                connection_method="gmail_imap",
                last_synced_at=utc_now_iso(),
            )

        return {
            **res,
            "committed": committed_count,
        }

    @app.get("/api/import/csv-template", response_class=PlainTextResponse)
    def download_csv_template():
        return PlainTextResponse(
            content=generate_sample_csv_template(),
            media_type="text/csv",
            headers={"Content-Disposition": "attachment; filename=dime_import_template.csv"},
        )

    @app.get("/api/export/transactions.csv", response_class=PlainTextResponse)
    def export_transactions_csv():
        txs = db.list_transactions(limit=1000)
        buf = io.StringIO()
        fields = [
            "timestamp", "ticker", "action", "shares", "price_usd",
            "amount_usd", "amount_thb", "fx_rate", "fee_usd", "used_free_trade", "source", "notes",
        ]
        writer = csv.DictWriter(buf, fieldnames=fields)
        writer.writeheader()
        for t in txs:
            writer.writerow({k: t.get(k, "") for k in fields})
        return PlainTextResponse(
            content=buf.getvalue(),
            media_type="text/csv",
            headers={"Content-Disposition": "attachment; filename=dime_transactions_export.csv"},
        )

    # ---------------- Settings, Alerts & Scheduler ----------------

    @app.get("/api/settings")
    def get_settings():
        return {
            "settings": db.get_settings(),
            "presets": STRATEGY_PRESETS,
        }

    @app.put("/api/settings")
    def update_settings(payload: StrategySettings):
        saved = db.save_settings(payload)
        market_data.live_enabled = live_market_data and saved.prefer_live_market_data
        scheduler.reconfigure()
        return {"settings": saved}

    @app.get("/api/alerts")
    def get_alerts(include_ack: bool = Query(default=True)):
        return {"alerts": db.list_alerts(limit=60, include_ack=include_ack)}

    @app.post("/api/alerts/{alert_id}/ack")
    def ack_alert(alert_id: int):
        ok = db.acknowledge_alert(alert_id)
        if not ok:
            raise HTTPException(status_code=404, detail="Alert not found")
        return {"acknowledged": True, "id": alert_id}

    @app.get("/api/scheduler/status")
    def scheduler_status():
        return scheduler.get_status()

    @app.post("/api/scheduler/run-now")
    def scheduler_run_now(refresh: bool = Query(default=False)):
        return scheduler.run_portfolio_scan(force_refresh=refresh, job_name="manual_scan")

    # ---------------- Investment Thesis & News Research Scraper ----------------

    @app.get("/api/research/thesis/{ticker}")
    def get_stock_thesis(ticker: str, refresh: bool = Query(default=False)):
        t = ticker.strip().upper().replace("$", "")
        if not t:
            raise HTTPException(status_code=400, detail="Invalid ticker")
        f = market_data.get_fundamentals(t, force_refresh=False)
        sc = score_stock(f, db.get_settings())
        return thesis_service.get_thesis(sc, force_refresh=refresh)

    @app.post("/api/research/thesis/batch")
    def get_batch_theses(req: BatchThesisRequest):
        settings = db.get_settings()
        unique = sorted({t.strip().upper() for t in req.tickers if t.strip()})[:16]
        fmap = market_data.get_batch_fundamentals(unique, force_refresh=False)
        out = {}
        for t, f in fmap.items():
            sc = score_stock(f, settings)
            out[t] = thesis_service.get_thesis(sc, force_refresh=req.refresh)
        return {"theses": out}

    return app


app = create_app()
