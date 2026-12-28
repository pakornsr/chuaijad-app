"""Terminal CLI for Dime! US Portfolio — pre-flight email sync, market refresh, thesis scraper & order plans."""

from __future__ import annotations

import argparse
import getpass
import json
import os
import pathlib
import shutil
import subprocess
import sys

from backend.config import BASE_DIR
from backend.database import PortfolioDB, utc_now_iso
from backend.engine.market_data import MarketDataService
from backend.engine.rebalancer import build_portfolio_snapshot, generate_rebalance_plan
from backend.engine.scoring import score_stock
from backend.models import HoldingInput, RebalanceRequest, TransactionInput
from backend.services.dime_connector import parse_eml_bytes, sync_dime_from_imap
from backend.services.importer import parse_csv_bytes, parse_dime_pdf_bytes
from backend.services.thesis_scraper import ThesisResearchService

INBOX_DIR = BASE_DIR / "inbox"
PROCESSED_DIR = INBOX_DIR / "processed"


def _sync_via_gmail_cli(db: PortfolioDB, pdf_password: str, fx_now: float) -> tuple[int, str]:
    """Optional fast path if an external OAuth `gmail` CLI is available on PATH."""
    if not shutil.which("gmail"):
        return 0, "gmail_cli_unavailable"
    try:
        sr = subprocess.run(
            ["gmail", "readonly", "search", 'from:no-reply@dime.co.th "ใบยืนยันการซื้อขาย"', "--max", "15", "--json"],
            capture_output=True,
            text=True,
            timeout=20,
        )
        if sr.returncode != 0:
            return 0, "gmail_cli_error"
        msgs = json.loads(sr.stdout or "[]")
        if not isinstance(msgs, list):
            return 0, "gmail_cli_empty"
    except Exception:
        return 0, "gmail_cli_error"

    existing_txs = db.list_transactions(limit=500)
    existing_keys = {
        (t["timestamp"][:10], t["ticker"], t["action"], round(float(t["shares"]), 4))
        for t in existing_txs
    }
    added = 0
    tmp_dir = BASE_DIR / "data" / "_tmp_sync"
    tmp_dir.mkdir(parents=True, exist_ok=True)
    try:
        for m in msgs[:10]:
            mid = m.get("id")
            if not mid:
                continue
            gr = subprocess.run(["gmail", "readonly", "get", mid, "--json"], capture_output=True, text=True, timeout=15)
            if gr.returncode != 0:
                continue
            payload = json.loads(gr.stdout).get("payload", {})
            atts = []

            def walk(part):
                fn = part.get("filename") or ""
                aid = part.get("body", {}).get("attachmentId")
                if fn.lower().endswith(".pdf") and "offshore" in fn.lower() and aid:
                    atts.append((fn, aid))
                for p in part.get("parts") or []:
                    walk(p)

            walk(payload)
            for fn, aid in atts:
                out_p = tmp_dir / f"{mid}_{fn}"
                dr = subprocess.run(
                    ["gmail", "readonly", "download-attachment", mid, aid, str(out_p)],
                    capture_output=True,
                    text=True,
                    timeout=15,
                )
                if dr.returncode != 0 or not out_p.exists():
                    continue
                try:
                    parsed = parse_dime_pdf_bytes(out_p.read_bytes(), filename=fn, password=pdf_password or None, default_fx=fx_now)
                finally:
                    out_p.unlink(missing_ok=True)
                for r in parsed.rows:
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
                                source="dime_gmail_preflight",
                                notes=r.notes,
                            ),
                            update_cash=False,
                        )
                        existing_keys.add(key)
                        added += 1
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)

    if added > 0:
        db.update_dime_connection(is_sample=False, connection_method="gmail_imap", last_synced_at=utc_now_iso())
    return added, "gmail_cli_ok"


def _sync_via_inbox_folder(db: PortfolioDB, pdf_password: str, fx_now: float) -> int:
    """Ingests any Dime! .pdf / .eml / .csv files dropped into dime-portfolio-ai/inbox/."""
    INBOX_DIR.mkdir(parents=True, exist_ok=True)
    PROCESSED_DIR.mkdir(parents=True, exist_ok=True)

    existing_txs = db.list_transactions(limit=500)
    existing_keys = {
        (t["timestamp"][:10], t["ticker"], t["action"], round(float(t["shares"]), 4))
        for t in existing_txs
    }

    added = 0
    for fpath in sorted(INBOX_DIR.iterdir()):
        if not fpath.is_file() or fpath.name.startswith("."):
            continue
        ext = fpath.suffix.lower()
        if ext not in (".pdf", ".eml", ".csv"):
            continue
        raw = fpath.read_bytes()
        if ext == ".pdf":
            res = parse_dime_pdf_bytes(raw, filename=fpath.name, password=pdf_password or None, default_fx=fx_now)
        elif ext == ".eml":
            res = parse_eml_bytes(raw, filename=fpath.name, pdf_password=pdf_password or None, default_fx=fx_now)
        else:
            res = parse_csv_bytes(raw, filename=fpath.name, default_fx=fx_now)

        if res.rows:
            for r in res.rows:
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
                    added += 1
                else:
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
                                source="dime_inbox_sync",
                                notes=r.notes,
                            ),
                            update_cash=False,
                        )
                        existing_keys.add(key)
                        added += 1
            shutil.move(str(fpath), str(PROCESSED_DIR / fpath.name))

    if added > 0:
        db.update_dime_connection(is_sample=False, connection_method="pdf_csv", last_synced_at=utc_now_iso())
    return added


def run_preflight(refresh_market: bool = True, refresh_thesis: bool = False, lookback_days: int = 30) -> None:
    """Runs email sync -> inbox sync -> live market update -> thesis scrape before dashboard launch."""
    db = PortfolioDB()
    md = MarketDataService(db, live_enabled=refresh_market)
    thesis_svc = ThesisResearchService(db, live_enabled=True)

    print("────────────────────────────────────────────────────────────")
    print("  dime. US Portfolio — Pre-Flight Sync")
    print("────────────────────────────────────────────────────────────")

    fx_now, fx_src = md.get_usd_thb_rate(force_refresh=refresh_market)
    conn_cfg = db.get_dime_connection(include_secrets=True)
    imap_email = conn_cfg.get("imap_email") or os.environ.get("DIME_IMAP_EMAIL", "")
    imap_app_pw = (conn_cfg.get("imap_app_password") or os.environ.get("DIME_IMAP_APP_PASSWORD", "")).replace(" ", "")
    imap_host = conn_cfg.get("imap_host") or os.environ.get("DIME_IMAP_HOST", "imap.gmail.com")
    pdf_pw = conn_cfg.get("pdf_password", "") or os.environ.get("DIME_PDF_PASSWORD", "")

    # 1. Email Auto-Sync (IMAP if configured, else optional gmail CLI if available)
    email_synced = 0
    if imap_email and imap_app_pw:
        print(f"  [1/4] Syncing Dime! emails via IMAP ({imap_email})...")
        imap_res = sync_dime_from_imap(
            email_address=imap_email,
            app_password=imap_app_pw,
            imap_host=imap_host,
            pdf_password=pdf_pw,
            lookback_days=lookback_days,
            default_fx=fx_now,
        )
        if imap_res.get("status") == "ok":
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
                            source="dime_imap_preflight",
                            notes=r.notes,
                        ),
                        update_cash=False,
                    )
                    existing_keys.add(key)
                    email_synced += 1
            db.update_dime_connection(
                is_sample=False,
                connection_method="gmail_imap",
                last_synced_at=utc_now_iso(),
            )
            print(f"        Scanned {imap_res.get('emails_scanned', 0)} Dime! email(s) → {email_synced} new trade(s) added.")
        else:
            warn = (imap_res.get("warnings") or ["IMAP unavailable"])[0]
            print(f"        IMAP skipped: {warn}")
    else:
        added_cli, cli_status = _sync_via_gmail_cli(db, pdf_pw, fx_now)
        if cli_status == "gmail_cli_ok":
            email_synced += added_cli
            print(f"  [1/4] Gmail OAuth sync → {added_cli} new trade(s) added.")
        else:
            print("  [1/4] Email auto-sync not configured yet (run `dime setup-email` once to enable automatic Gmail sync).")

    # 2. Local inbox/ folder watcher
    inbox_added = _sync_via_inbox_folder(db, pdf_pw, fx_now)
    if inbox_added > 0:
        print(f"  [2/4] Inbox folder sync → ingested {inbox_added} item(s) from inbox/.")
    else:
        print("  [2/4] Inbox folder checked (no new PDF/EML/CSV files).")

    # 3. Live Market Quotes + Lifetime Performance DB Refresh
    print(f"  [3/4] Updating live US quotes & USD/THB ({fx_now:.2f}, {fx_src})...")
    snap, all_cards = build_portfolio_snapshot(db, md, force_refresh=refresh_market)

    # 4. Pre-scrape Investment Theses for held stocks + top rotation candidates
    target_theses = [h.ticker for h in snap.holdings] + [rc.buy_ticker for rc in snap.rotation_candidates[:3]]
    live_thesis_hits = 0
    for tk in dict.fromkeys(target_theses):
        sc = all_cards.get(tk)
        if sc:
            th = thesis_svc.get_thesis(sc, force_refresh=refresh_thesis)
            if th.scrape_status == "live_scraped":
                live_thesis_hits += 1
    print(f"  [4/4] Investment theses ready for {len(dict.fromkeys(target_theses))} stocks ({live_thesis_hits} live-scraped).")

    lp = snap.lifetime
    print("────────────────────────────────────────────────────────────")
    print(f"  Portfolio Value : ฿{snap.total_portfolio_thb:,.0f} (${snap.total_portfolio_usd:,.2f}) · {len(snap.holdings)} US stocks")
    if lp.total_trades > 0:
        print(
            f"  Since Inception : {lp.cumulative_return_peak_thb_pct:+.2f}% THB (+฿{lp.total_profit_thb:,.0f}) | "
            f"{lp.cumulative_return_peak_usd_pct:+.2f}% USD (${lp.total_profit_usd:+,.2f}) | XIRR {lp.xirr_pct:+.2f}%/yr"
        )
    print(f"  Open Unrealized : {snap.total_unrealized_pnl_pct:+.2f}% (${snap.total_unrealized_pnl_usd:+,.2f}) | Max Drift: {snap.max_abs_drift_pct:.1f}%")
    if snap.rebalance_recommended:
        print(f"  Action Notice   : {snap.rebalance_reason}")
    print("────────────────────────────────────────────────────────────")


def _detect_imap_host(email_addr: str) -> str:
    low = email_addr.strip().lower()
    if low.endswith(("@outlook.com", "@hotmail.com", "@live.com")):
        return "outlook.office365.com"
    if low.endswith(("@icloud.com", "@me.com", "@mac.com")):
        return "imap.mail.me.com"
    if low.endswith(("@yahoo.com", "@yahoo.co.th")):
        return "imap.mail.yahoo.com"
    return "imap.gmail.com"


def run_setup_email() -> None:
    """Interactive one-time setup for automatic Email IMAP + KKP PDF decryption on every `dime` launch."""
    db = PortfolioDB()
    cur = db.get_dime_connection(include_secrets=True)

    print("────────────────────────────────────────────────────────────")
    print("  dime. Email Auto-Sync Setup (Stored locally in SQLite only)")
    print("────────────────────────────────────────────────────────────")
    print("  1. For Gmail: create a 16-char Google App Password at:")
    print("     https://myaccount.google.com/apppasswords")
    print("     (Outlook / iCloud / Yahoo IMAP also supported)")
    print("  2. KKP Dime! PDF password is your 8-digit DOB (DDMMYYYY พ.ศ. or ค.ศ.)")
    print()

    default_email = cur.get("imap_email") or os.environ.get("DIME_IMAP_EMAIL", "")
    email_prompt = f"  Email address [{default_email}]: " if default_email else "  Email address (e.g. you@gmail.com): "
    email_in = input(email_prompt).strip() or default_email
    if not email_in:
        print("  Cancelled: Email address cannot be empty.")
        sys.exit(1)

    default_host = cur.get("imap_host") or _detect_imap_host(email_in)
    host_in = input(f"  IMAP Host [{default_host}]: ").strip() or default_host

    app_pw = getpass.getpass("  Email App Password (16 chars, hidden): ").strip().replace(" ", "")
    pdf_pw = getpass.getpass("  KKP Dime! PDF Password DDMMYYYY (hidden, Enter to keep): ").strip()
    if not pdf_pw:
        pdf_pw = cur.get("pdf_password", "") or os.environ.get("DIME_PDF_PASSWORD", "")

    if not app_pw:
        print("  Cancelled: App Password cannot be empty.")
        sys.exit(1)

    print(f"\n  Testing IMAP connection to {host_in}...")
    res = sync_dime_from_imap(
        email_address=email_in,
        app_password=app_pw,
        imap_host=host_in,
        pdf_password=pdf_pw,
        lookback_days=365,
    )
    if res.get("status") != "ok":
        print("  Connection failed:", "; ".join(res.get("warnings", [])))
        sys.exit(1)

    db.update_dime_connection(
        imap_email=email_in,
        imap_host=host_in,
        imap_app_password=app_pw,
        pdf_password=pdf_pw,
        imap_auto_sync=True,
    )
    # Lock down SQLite file permissions to owner read/write only
    try:
        os.chmod(db.db_path, 0o600)
    except OSError:
        pass
    print(f"  Connected! Scanned {res.get('emails_scanned', 0)} Dime! email(s). Auto-sync enabled for every `dime` run.")


def run_plan_cli(deposit_thb: float, mode: str) -> None:
    db = PortfolioDB()
    md = MarketDataService(db, live_enabled=True)
    snap, all_cards = build_portfolio_snapshot(db, md, force_refresh=False)
    plan = generate_rebalance_plan(
        snap,
        RebalanceRequest(mode=mode, new_deposit_thb=deposit_thb),
        all_cards,
    )
    print(f"\n  Rebalance Plan ({mode}, +฿{deposit_thb:,.0f}) | Drift {plan.drift_before_l1_pct:.1f}% -> {plan.drift_after_l1_pct:.1f}% | Fees ฿{plan.total_fees_thb:.2f}")
    for tk in plan.tickets:
        print(f"  #{tk.step} {tk.dime_instruction}")
        print(f"     └ {tk.reason}")


def run_thesis_cli(ticker: str, refresh: bool = True) -> None:
    db = PortfolioDB()
    md = MarketDataService(db, live_enabled=True)
    ts = ThesisResearchService(db, live_enabled=True)
    f = md.get_fundamentals(ticker.upper(), force_refresh=False)
    sc = score_stock(f, db.get_settings())
    th = ts.get_thesis(sc, force_refresh=refresh)

    print(f"\n  {th.ticker} — {th.name} [{th.stance}]")
    print(f"  Theme   : {th.theme}")
    print(f"  Summary : {th.summary}")
    print("  Bull Case:")
    for b in th.bull_points:
        print(f"    + {b}")
    print("  Key Risks:")
    for r in th.risk_points:
        print(f"    - {r}")
    print(f"  Latest Research & Link-Outs ({th.scrape_status}):")
    for a in th.articles[:6]:
        print(f"    [{a.tag}] {a.title} ({a.publisher}, {a.published_at})")
        print(f"           {a.url}")


def main() -> None:
    parser = argparse.ArgumentParser(prog="dime", description="Dime! US Portfolio Terminal Workflow")
    sub = parser.add_subparsers(dest="cmd")

    p_pre = sub.add_parser("preflight", help="Run email sync, live quotes, and thesis refresh")
    p_pre.add_argument("--offline", action="store_true", help="Skip live network refresh")
    p_pre.add_argument("--refresh-thesis", action="store_true", help="Force re-scrape all theses")
    p_pre.add_argument("--days", type=int, default=30, help="IMAP email lookback days")

    sub.add_parser("setup-email", help="One-time Gmail App Password + KKP PDF password setup")

    p_plan = sub.add_parser("plan", help="Print Dime! rebalance order tickets")
    p_plan.add_argument("deposit", nargs="?", type=float, default=15000.0)
    p_plan.add_argument("--mode", default="smart_hybrid", choices=["smart_hybrid", "cash_flow_only", "full_precision"])

    p_th = sub.add_parser("thesis", help="Scrape & display investment thesis + outbound links")
    p_th.add_argument("ticker", type=str)
    p_th.add_argument("--cached", action="store_true")

    args = parser.parse_args()
    if args.cmd == "setup-email":
        run_setup_email()
    elif args.cmd == "plan":
        run_plan_cli(args.deposit, args.mode)
    elif args.cmd == "thesis":
        run_thesis_cli(args.ticker, refresh=not args.cached)
    else:
        run_preflight(
            refresh_market=not getattr(args, "offline", False),
            refresh_thesis=getattr(args, "refresh_thesis", False),
            lookback_days=getattr(args, "days", 30),
        )


if __name__ == "__main__":
    main()
