"""SQLite persistence layer for the Dime! Portfolio Co-Pilot."""

from __future__ import annotations

import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

from backend.config import (
    DB_PATH,
    DEFAULT_US_GROWTH_UNIVERSE,
    SAMPLE_STARTER_HOLDINGS,
)
from backend.models import (
    AlertRecord,
    CashBalance,
    HoldingInput,
    StrategySettings,
    TransactionInput,
)


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


class PortfolioDB:
    """Thread-safe SQLite store for holdings, transactions, cache, plans, and alerts."""

    def __init__(self, db_path: Path | str | None = None) -> None:
        self.db_path = Path(db_path) if db_path else DB_PATH
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_schema()
        self._seed_defaults_if_empty()

    @contextmanager
    def connect(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(str(self.db_path), timeout=15.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA foreign_keys=ON;")
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def _init_schema(self) -> None:
        with self.connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS settings (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    payload_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS cash_accounts (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    thb_balance REAL NOT NULL DEFAULT 15000.0,
                    usd_fcd_balance REAL NOT NULL DEFAULT 150.0,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS holdings (
                    ticker TEXT PRIMARY KEY,
                    shares REAL NOT NULL,
                    avg_cost_usd REAL NOT NULL,
                    avg_fx_rate REAL NOT NULL DEFAULT 34.25,
                    notes TEXT NOT NULL DEFAULT '',
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS transactions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    timestamp TEXT NOT NULL,
                    ticker TEXT NOT NULL,
                    action TEXT NOT NULL,
                    shares REAL NOT NULL DEFAULT 0.0,
                    price_usd REAL NOT NULL DEFAULT 0.0,
                    amount_usd REAL NOT NULL DEFAULT 0.0,
                    amount_thb REAL NOT NULL DEFAULT 0.0,
                    fx_rate REAL NOT NULL DEFAULT 34.25,
                    fee_usd REAL NOT NULL DEFAULT 0.0,
                    used_free_trade INTEGER NOT NULL DEFAULT 0,
                    source TEXT NOT NULL DEFAULT 'manual',
                    notes TEXT NOT NULL DEFAULT ''
                );

                CREATE TABLE IF NOT EXISTS universe (
                    ticker TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    sector TEXT NOT NULL DEFAULT 'Technology',
                    enabled INTEGER NOT NULL DEFAULT 1,
                    added_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS market_cache (
                    ticker TEXT PRIMARY KEY,
                    payload_json TEXT NOT NULL,
                    data_source TEXT NOT NULL,
                    fetched_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS fx_cache (
                    pair TEXT PRIMARY KEY,
                    rate REAL NOT NULL,
                    data_source TEXT NOT NULL,
                    fetched_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS rebalance_plans (
                    plan_id TEXT PRIMARY KEY,
                    created_at TEXT NOT NULL,
                    mode TEXT NOT NULL,
                    new_deposit_thb REAL NOT NULL,
                    status TEXT NOT NULL DEFAULT 'DRAFT',
                    plan_json TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS alerts (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    created_at TEXT NOT NULL,
                    severity TEXT NOT NULL,
                    alert_type TEXT NOT NULL,
                    ticker TEXT NOT NULL,
                    title TEXT NOT NULL,
                    message TEXT NOT NULL,
                    acknowledged INTEGER NOT NULL DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS scheduler_runs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    started_at TEXT NOT NULL,
                    finished_at TEXT NOT NULL,
                    job_name TEXT NOT NULL,
                    status TEXT NOT NULL,
                    summary TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS dime_connection (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    is_sample INTEGER NOT NULL DEFAULT 1,
                    connection_method TEXT NOT NULL DEFAULT 'sample',
                    last_synced_at TEXT NOT NULL DEFAULT '',
                    imap_email TEXT NOT NULL DEFAULT '',
                    imap_host TEXT NOT NULL DEFAULT 'imap.gmail.com',
                    imap_app_password TEXT NOT NULL DEFAULT '',
                    pdf_password TEXT NOT NULL DEFAULT '',
                    imap_auto_sync INTEGER NOT NULL DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS lifetime_performance (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    first_trade_date TEXT NOT NULL DEFAULT '',
                    days_invested INTEGER NOT NULL DEFAULT 0,
                    total_trades INTEGER NOT NULL DEFAULT 0,
                    peak_capital_usd REAL NOT NULL DEFAULT 0.0,
                    peak_capital_thb REAL NOT NULL DEFAULT 0.0,
                    net_capital_usd REAL NOT NULL DEFAULT 0.0,
                    net_capital_thb REAL NOT NULL DEFAULT 0.0,
                    realized_pnl_usd REAL NOT NULL DEFAULT 0.0,
                    unrealized_pnl_usd REAL NOT NULL DEFAULT 0.0,
                    dividends_usd REAL NOT NULL DEFAULT 0.0,
                    dividends_thb REAL NOT NULL DEFAULT 0.0,
                    total_fees_usd REAL NOT NULL DEFAULT 0.0,
                    total_profit_usd REAL NOT NULL DEFAULT 0.0,
                    total_profit_thb REAL NOT NULL DEFAULT 0.0,
                    cumulative_return_peak_usd_pct REAL NOT NULL DEFAULT 0.0,
                    cumulative_return_peak_thb_pct REAL NOT NULL DEFAULT 0.0,
                    cumulative_return_net_usd_pct REAL NOT NULL DEFAULT 0.0,
                    cumulative_return_net_thb_pct REAL NOT NULL DEFAULT 0.0,
                    xirr_pct REAL NOT NULL DEFAULT 0.0,
                    payload_json TEXT NOT NULL DEFAULT '{}',
                    updated_at TEXT NOT NULL DEFAULT ''
                );

                CREATE TABLE IF NOT EXISTS thesis_cache (
                    ticker TEXT PRIMARY KEY,
                    payload_json TEXT NOT NULL,
                    scraped_at TEXT NOT NULL
                );
                """
            )

    def _seed_defaults_if_empty(self) -> None:
        now = utc_now_iso()
        with self.connect() as conn:
            # Default strategy settings
            row = conn.execute("SELECT id FROM settings WHERE id = 1").fetchone()
            if not row:
                default_settings = StrategySettings()
                conn.execute(
                    "INSERT INTO settings (id, payload_json, updated_at) VALUES (1, ?, ?)",
                    (default_settings.model_dump_json(), now),
                )

            # Default cash account
            cash_row = conn.execute("SELECT id FROM cash_accounts WHERE id = 1").fetchone()
            if not cash_row:
                conn.execute(
                    "INSERT INTO cash_accounts (id, thb_balance, usd_fcd_balance, updated_at) VALUES (1, ?, ?, ?)",
                    (18500.0, 220.0, now),
                )

            # Default Dime! connection metadata
            conn_row = conn.execute("SELECT id FROM dime_connection WHERE id = 1").fetchone()
            if not conn_row:
                conn.execute(
                    "INSERT INTO dime_connection (id, is_sample, connection_method, last_synced_at) VALUES (1, 1, 'sample', '')",
                )

            # Curated US growth universe
            uni_count = conn.execute("SELECT COUNT(*) AS c FROM universe").fetchone()["c"]
            if uni_count == 0:
                for item in DEFAULT_US_GROWTH_UNIVERSE:
                    conn.execute(
                        "INSERT OR IGNORE INTO universe (ticker, name, sector, enabled, added_at) VALUES (?, ?, ?, 1, ?)",
                        (item["ticker"], item["name"], item["sector"], now),
                    )

            # Starter demo holdings (only if fresh DB with 0 holdings AND 0 transactions)
            h_count = conn.execute("SELECT COUNT(*) AS c FROM holdings").fetchone()["c"]
            t_count = conn.execute("SELECT COUNT(*) AS c FROM transactions").fetchone()["c"]
            if h_count == 0 and t_count == 0:
                for h in SAMPLE_STARTER_HOLDINGS:
                    conn.execute(
                        """
                        INSERT INTO holdings (ticker, shares, avg_cost_usd, avg_fx_rate, notes, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?)
                        """,
                        (
                            h["ticker"],
                            h["shares"],
                            h["avg_cost_usd"],
                            h["avg_fx_rate"],
                            "Starter sample position (replace or import your Dime! statement)",
                            now,
                        ),
                    )
                    amt_usd = round(float(h["shares"]) * float(h["avg_cost_usd"]), 2)
                    amt_thb = round(amt_usd * float(h["avg_fx_rate"]), 2)
                    conn.execute(
                        """
                        INSERT INTO transactions (
                            timestamp, ticker, action, shares, price_usd,
                            amount_usd, amount_thb, fx_rate, fee_usd, used_free_trade, source, notes
                        ) VALUES (?, ?, 'BUY', ?, ?, ?, ?, ?, 0.0, 1, 'seed', 'Initial sample Dime! holding')
                        """,
                        (
                            now,
                            h["ticker"],
                            h["shares"],
                            h["avg_cost_usd"],
                            amt_usd,
                            amt_thb,
                            h["avg_fx_rate"],
                        ),
                    )

    # ---------------- Settings ----------------

    def get_settings(self) -> StrategySettings:
        with self.connect() as conn:
            row = conn.execute("SELECT payload_json FROM settings WHERE id = 1").fetchone()
            if not row:
                return StrategySettings()
            return StrategySettings.model_validate_json(row["payload_json"])

    def save_settings(self, settings: StrategySettings) -> StrategySettings:
        # Normalize weights so growth + value + quality = 1.0
        total_w = settings.growth_weight + settings.value_weight + settings.quality_weight
        if total_w > 0:
            settings.growth_weight = round(settings.growth_weight / total_w, 4)
            settings.value_weight = round(settings.value_weight / total_w, 4)
            settings.quality_weight = round(
                max(0.0, 1.0 - settings.growth_weight - settings.value_weight), 4
            )
        with self.connect() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO settings (id, payload_json, updated_at) VALUES (1, ?, ?)",
                (settings.model_dump_json(), utc_now_iso()),
            )
        return settings

    # ---------------- Cash ----------------

    def get_cash(self) -> CashBalance:
        with self.connect() as conn:
            row = conn.execute(
                "SELECT thb_balance, usd_fcd_balance, updated_at FROM cash_accounts WHERE id = 1"
            ).fetchone()
            if not row:
                return CashBalance()
            return CashBalance(
                thb_balance=round(float(row["thb_balance"]), 2),
                usd_fcd_balance=round(float(row["usd_fcd_balance"]), 2),
                updated_at=row["updated_at"],
            )

    def set_cash(self, thb_balance: float, usd_fcd_balance: float) -> CashBalance:
        now = utc_now_iso()
        with self.connect() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO cash_accounts (id, thb_balance, usd_fcd_balance, updated_at) VALUES (1, ?, ?, ?)",
                (max(0.0, round(thb_balance, 2)), max(0.0, round(usd_fcd_balance, 2)), now),
            )
        return CashBalance(
            thb_balance=max(0.0, round(thb_balance, 2)),
            usd_fcd_balance=max(0.0, round(usd_fcd_balance, 2)),
            updated_at=now,
        )

    # ---------------- Holdings & Transactions ----------------

    def list_holdings(self) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT ticker, shares, avg_cost_usd, avg_fx_rate, notes, updated_at FROM holdings WHERE shares > 0.0000001 ORDER BY ticker"
            ).fetchall()
            return [dict(r) for r in rows]

    def upsert_holding(self, item: HoldingInput) -> dict[str, Any]:
        now = utc_now_iso()
        with self.connect() as conn:
            if item.shares <= 0.0000001:
                conn.execute("DELETE FROM holdings WHERE ticker = ?", (item.ticker,))
                return {"ticker": item.ticker, "deleted": True}

            conn.execute(
                """
                INSERT INTO holdings (ticker, shares, avg_cost_usd, avg_fx_rate, notes, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(ticker) DO UPDATE SET
                    shares = excluded.shares,
                    avg_cost_usd = excluded.avg_cost_usd,
                    avg_fx_rate = excluded.avg_fx_rate,
                    notes = excluded.notes,
                    updated_at = excluded.updated_at
                """,
                (
                    item.ticker,
                    round(item.shares, 6),
                    round(item.avg_cost_usd, 4),
                    round(item.avg_fx_rate, 4),
                    item.notes,
                    now,
                ),
            )
            # Ensure ticker exists in universe
            conn.execute(
                "INSERT OR IGNORE INTO universe (ticker, name, sector, enabled, added_at) VALUES (?, ?, 'Technology', 1, ?)",
                (item.ticker, item.ticker, now),
            )
        return {
            "ticker": item.ticker,
            "shares": round(item.shares, 6),
            "avg_cost_usd": round(item.avg_cost_usd, 4),
            "avg_fx_rate": round(item.avg_fx_rate, 4),
            "notes": item.notes,
            "updated_at": now,
        }

    def delete_holding(self, ticker: str) -> bool:
        t = ticker.strip().upper()
        with self.connect() as conn:
            cur = conn.execute("DELETE FROM holdings WHERE ticker = ?", (t,))
            return cur.rowcount > 0

    def clear_portfolio(self, reset_cash: bool = False) -> None:
        """Clear sample or existing holdings so user can start fresh with their real Dime! portfolio."""
        with self.connect() as conn:
            conn.execute("DELETE FROM holdings")
            conn.execute("DELETE FROM transactions")
            conn.execute("DELETE FROM rebalance_plans")
            conn.execute(
                "UPDATE dime_connection SET is_sample = 0, connection_method = 'manual', last_synced_at = ? WHERE id = 1",
                (utc_now_iso(),),
            )
            if reset_cash:
                conn.execute(
                    "UPDATE cash_accounts SET thb_balance = 0.0, usd_fcd_balance = 0.0, updated_at = ? WHERE id = 1",
                    (utc_now_iso(),),
                )

    def reset_to_sample(self) -> None:
        self.clear_portfolio(reset_cash=False)
        with self.connect() as conn:
            conn.execute(
                "UPDATE cash_accounts SET thb_balance = 18500.0, usd_fcd_balance = 220.0, updated_at = ? WHERE id = 1",
                (utc_now_iso(),),
            )
            conn.execute(
                "UPDATE dime_connection SET is_sample = 1, connection_method = 'sample', last_synced_at = '' WHERE id = 1"
            )
        self._seed_defaults_if_empty()

    # ---------------- Dime! Connection Metadata & Bulk Replace ----------------

    def get_dime_connection(self, include_secrets: bool = False) -> dict[str, Any]:
        with self.connect() as conn:
            row = conn.execute("SELECT * FROM dime_connection WHERE id = 1").fetchone()
            if not row:
                return {
                    "is_sample": True,
                    "connection_method": "sample",
                    "last_synced_at": "",
                    "imap_email": "",
                    "imap_host": "imap.gmail.com",
                    "imap_auto_sync": False,
                    "has_imap_password": False,
                    "has_pdf_password": False,
                }
            d = {
                "is_sample": bool(row["is_sample"]),
                "connection_method": row["connection_method"],
                "last_synced_at": row["last_synced_at"],
                "imap_email": row["imap_email"],
                "imap_host": row["imap_host"] or "imap.gmail.com",
                "imap_auto_sync": bool(row["imap_auto_sync"]),
                "has_imap_password": bool(row["imap_app_password"]),
                "has_pdf_password": bool(row["pdf_password"]),
            }
            if include_secrets:
                d["imap_app_password"] = row["imap_app_password"]
                d["pdf_password"] = row["pdf_password"]
            return d

    def update_dime_connection(
        self,
        *,
        is_sample: bool | None = None,
        connection_method: str | None = None,
        last_synced_at: str | None = None,
        imap_email: str | None = None,
        imap_host: str | None = None,
        imap_app_password: str | None = None,
        pdf_password: str | None = None,
        imap_auto_sync: bool | None = None,
    ) -> dict[str, Any]:
        cur = self.get_dime_connection(include_secrets=True)
        with self.connect() as conn:
            conn.execute(
                """
                UPDATE dime_connection SET
                    is_sample = ?,
                    connection_method = ?,
                    last_synced_at = ?,
                    imap_email = ?,
                    imap_host = ?,
                    imap_app_password = ?,
                    pdf_password = ?,
                    imap_auto_sync = ?
                WHERE id = 1
                """,
                (
                    1 if (cur["is_sample"] if is_sample is None else is_sample) else 0,
                    cur["connection_method"] if connection_method is None else connection_method,
                    cur["last_synced_at"] if last_synced_at is None else last_synced_at,
                    cur["imap_email"] if imap_email is None else imap_email,
                    cur["imap_host"] if imap_host is None else imap_host,
                    cur.get("imap_app_password", "")
                    if imap_app_password is None
                    else imap_app_password,
                    cur.get("pdf_password", "") if pdf_password is None else pdf_password,
                    1
                    if (cur["imap_auto_sync"] if imap_auto_sync is None else imap_auto_sync)
                    else 0,
                ),
            )
        return self.get_dime_connection(include_secrets=False)

    def bulk_replace_holdings(
        self,
        items: list[HoldingInput],
        thb_balance: float | None = None,
        usd_fcd_balance: float | None = None,
        connection_method: str = "direct_dime_us",
    ) -> int:
        now = utc_now_iso()
        with self.connect() as conn:
            conn.execute("DELETE FROM holdings")
            conn.execute("DELETE FROM rebalance_plans")
            count = 0
            for item in items:
                if item.shares <= 0.0000001:
                    continue
                conn.execute(
                    """
                    INSERT INTO holdings (ticker, shares, avg_cost_usd, avg_fx_rate, notes, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (
                        item.ticker,
                        round(item.shares, 6),
                        round(item.avg_cost_usd, 4),
                        round(item.avg_fx_rate, 4),
                        item.notes or f"Synced from Dime! US ({connection_method})",
                        now,
                    ),
                )
                conn.execute(
                    "INSERT OR IGNORE INTO universe (ticker, name, sector, enabled, added_at) VALUES (?, ?, 'Technology', 1, ?)",
                    (item.ticker, item.ticker, now),
                )
                count += 1

            if thb_balance is not None or usd_fcd_balance is not None:
                c_row = conn.execute(
                    "SELECT thb_balance, usd_fcd_balance FROM cash_accounts WHERE id = 1"
                ).fetchone()
                new_thb = float(c_row["thb_balance"]) if c_row else 0.0
                new_usd = float(c_row["usd_fcd_balance"]) if c_row else 0.0
                if thb_balance is not None:
                    new_thb = max(0.0, round(thb_balance, 2))
                if usd_fcd_balance is not None:
                    new_usd = max(0.0, round(usd_fcd_balance, 2))
                conn.execute(
                    "UPDATE cash_accounts SET thb_balance = ?, usd_fcd_balance = ?, updated_at = ? WHERE id = 1",
                    (new_thb, new_usd, now),
                )

            conn.execute(
                "UPDATE dime_connection SET is_sample = 0, connection_method = ?, last_synced_at = ? WHERE id = 1",
                (connection_method, now),
            )
        return count

    def record_transaction(self, tx: TransactionInput, update_cash: bool = True) -> dict[str, Any]:
        ts = tx.timestamp or utc_now_iso()
        fx = tx.fx_rate if tx.fx_rate > 0 else 34.25
        amt_usd = tx.amount_usd
        amt_thb = tx.amount_thb
        shares = tx.shares
        price_usd = tx.price_usd

        if tx.action in ("BUY", "SELL"):
            if amt_usd <= 0 and shares > 0 and price_usd > 0:
                amt_usd = round(shares * price_usd, 2)
            elif amt_usd <= 0 and amt_thb > 0:
                amt_usd = round(amt_thb / fx, 2)
            if shares <= 0 and amt_usd > 0 and price_usd > 0:
                shares = round(amt_usd / price_usd, 6)
            if amt_thb <= 0 and amt_usd > 0:
                amt_thb = round(amt_usd * fx, 2)

        with self.connect() as conn:
            cur = conn.execute(
                """
                INSERT INTO transactions (
                    timestamp, ticker, action, shares, price_usd,
                    amount_usd, amount_thb, fx_rate, fee_usd, used_free_trade, source, notes
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    ts,
                    tx.ticker,
                    tx.action,
                    round(shares, 6),
                    round(price_usd, 4),
                    round(amt_usd, 2),
                    round(amt_thb, 2),
                    round(fx, 4),
                    round(tx.fee_usd, 4),
                    1 if tx.used_free_trade else 0,
                    tx.source,
                    tx.notes,
                ),
            )
            tx_id = cur.lastrowid

            # Update holding average cost & share count
            if tx.action == "BUY" and shares > 0:
                existing = conn.execute(
                    "SELECT shares, avg_cost_usd, avg_fx_rate FROM holdings WHERE ticker = ?",
                    (tx.ticker,),
                ).fetchone()
                if existing:
                    old_sh = float(existing["shares"])
                    old_cost = float(existing["avg_cost_usd"])
                    old_fx = float(existing["avg_fx_rate"])
                    new_sh = old_sh + shares
                    new_cost = ((old_sh * old_cost) + (shares * price_usd)) / new_sh
                    new_fx = (
                        (old_sh * old_cost * old_fx) + (shares * price_usd * fx)
                    ) / max(1e-9, (old_sh * old_cost) + (shares * price_usd))
                    conn.execute(
                        "UPDATE holdings SET shares = ?, avg_cost_usd = ?, avg_fx_rate = ?, updated_at = ? WHERE ticker = ?",
                        (round(new_sh, 6), round(new_cost, 4), round(new_fx, 4), ts, tx.ticker),
                    )
                else:
                    conn.execute(
                        """
                        INSERT INTO holdings (ticker, shares, avg_cost_usd, avg_fx_rate, notes, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?)
                        """,
                        (tx.ticker, round(shares, 6), round(price_usd, 4), round(fx, 4), tx.notes, ts),
                    )
                    conn.execute(
                        "INSERT OR IGNORE INTO universe (ticker, name, sector, enabled, added_at) VALUES (?, ?, 'Technology', 1, ?)",
                        (tx.ticker, tx.ticker, ts),
                    )

            elif tx.action == "SELL" and shares > 0:
                existing = conn.execute(
                    "SELECT shares FROM holdings WHERE ticker = ?", (tx.ticker,)
                ).fetchone()
                if existing:
                    rem = float(existing["shares"]) - shares
                    if rem <= 0.00001:
                        conn.execute("DELETE FROM holdings WHERE ticker = ?", (tx.ticker,))
                    else:
                        conn.execute(
                            "UPDATE holdings SET shares = ?, updated_at = ? WHERE ticker = ?",
                            (round(rem, 6), ts, tx.ticker),
                        )

            # Optional cash account adjustment
            if update_cash:
                cash = conn.execute(
                    "SELECT thb_balance, usd_fcd_balance FROM cash_accounts WHERE id = 1"
                ).fetchone()
                thb_bal = float(cash["thb_balance"]) if cash else 0.0
                usd_bal = float(cash["usd_fcd_balance"]) if cash else 0.0
                if tx.action == "DEPOSIT_THB":
                    thb_bal += amt_thb
                elif tx.action == "WITHDRAW_THB":
                    thb_bal = max(0.0, thb_bal - amt_thb)
                elif tx.action == "DIVIDEND":
                    usd_bal += amt_usd
                elif tx.action == "BUY":
                    cost_usd = amt_usd + tx.fee_usd
                    if usd_bal >= cost_usd:
                        usd_bal -= cost_usd
                    else:
                        rem_usd = cost_usd - usd_bal
                        usd_bal = 0.0
                        thb_bal = max(0.0, thb_bal - rem_usd * fx)
                elif tx.action == "SELL":
                    usd_bal += max(0.0, amt_usd - tx.fee_usd)

                conn.execute(
                    "UPDATE cash_accounts SET thb_balance = ?, usd_fcd_balance = ?, updated_at = ? WHERE id = 1",
                    (round(thb_bal, 2), round(usd_bal, 2), ts),
                )

            # Decrement free trade counter if used
            if tx.used_free_trade and tx.action in ("BUY", "SELL"):
                s_row = conn.execute("SELECT payload_json FROM settings WHERE id = 1").fetchone()
                if s_row:
                    st = StrategySettings.model_validate_json(s_row["payload_json"])
                    if st.free_trades_remaining > 0:
                        st.free_trades_remaining -= 1
                        conn.execute(
                            "UPDATE settings SET payload_json = ?, updated_at = ? WHERE id = 1",
                            (st.model_dump_json(), ts),
                        )

        return {"id": tx_id, "timestamp": ts, "ticker": tx.ticker, "action": tx.action}

    def list_transactions(self, limit: int = 100) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM transactions ORDER BY timestamp DESC, id DESC LIMIT ?",
                (limit,),
            ).fetchall()
            out = []
            for r in rows:
                d = dict(r)
                d["used_free_trade"] = bool(d["used_free_trade"])
                out.append(d)
            return out

    # ---------------- Universe ----------------

    def list_universe(self, enabled_only: bool = True) -> list[dict[str, Any]]:
        with self.connect() as conn:
            q = "SELECT ticker, name, sector, enabled, added_at FROM universe"
            if enabled_only:
                q += " WHERE enabled = 1"
            q += " ORDER BY ticker"
            return [dict(r) for r in conn.execute(q).fetchall()]

    def add_to_universe(self, ticker: str, name: str = "", sector: str = "Technology") -> dict[str, Any]:
        t = ticker.strip().upper().replace("$", "")
        now = utc_now_iso()
        with self.connect() as conn:
            conn.execute(
                """
                INSERT INTO universe (ticker, name, sector, enabled, added_at)
                VALUES (?, ?, ?, 1, ?)
                ON CONFLICT(ticker) DO UPDATE SET
                    name = CASE WHEN excluded.name != '' THEN excluded.name ELSE universe.name END,
                    sector = CASE WHEN excluded.sector != '' THEN excluded.sector ELSE universe.sector END,
                    enabled = 1
                """,
                (t, name or t, sector or "Technology", now),
            )
        return {"ticker": t, "name": name or t, "sector": sector or "Technology"}

    def remove_from_universe(self, ticker: str) -> bool:
        t = ticker.strip().upper()
        with self.connect() as conn:
            cur = conn.execute("DELETE FROM universe WHERE ticker = ?", (t,))
            return cur.rowcount > 0

    # ---------------- Market & FX Cache ----------------

    def get_cached_fundamental(self, ticker: str) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute(
                "SELECT payload_json, data_source, fetched_at FROM market_cache WHERE ticker = ?",
                (ticker.upper(),),
            ).fetchone()
            if not row:
                return None
            return {
                "payload": json.loads(row["payload_json"]),
                "data_source": row["data_source"],
                "fetched_at": row["fetched_at"],
            }

    def set_cached_fundamental(self, ticker: str, payload: dict[str, Any], data_source: str) -> None:
        with self.connect() as conn:
            conn.execute(
                """
                INSERT OR REPLACE INTO market_cache (ticker, payload_json, data_source, fetched_at)
                VALUES (?, ?, ?, ?)
                """,
                (ticker.upper(), json.dumps(payload), data_source, utc_now_iso()),
            )

    def get_cached_fx(self, pair: str = "USDTHB") -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute(
                "SELECT rate, data_source, fetched_at FROM fx_cache WHERE pair = ?", (pair,)
            ).fetchone()
            return dict(row) if row else None

    def set_cached_fx(self, rate: float, data_source: str, pair: str = "USDTHB") -> None:
        with self.connect() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO fx_cache (pair, rate, data_source, fetched_at) VALUES (?, ?, ?, ?)",
                (pair, round(rate, 4), data_source, utc_now_iso()),
            )

    # ---------------- Rebalance Plans ----------------

    def save_rebalance_plan(
        self, plan_id: str, mode: str, new_deposit_thb: float, plan_json: str, status: str = "DRAFT"
    ) -> None:
        with self.connect() as conn:
            conn.execute(
                """
                INSERT OR REPLACE INTO rebalance_plans (plan_id, created_at, mode, new_deposit_thb, status, plan_json)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (plan_id, utc_now_iso(), mode, new_deposit_thb, status, plan_json),
            )

    def get_rebalance_plan(self, plan_id: str) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute(
                "SELECT * FROM rebalance_plans WHERE plan_id = ?", (plan_id,)
            ).fetchone()
            return dict(row) if row else None

    def list_rebalance_plans(self, limit: int = 20) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT plan_id, created_at, mode, new_deposit_thb, status, plan_json FROM rebalance_plans ORDER BY created_at DESC LIMIT ?",
                (limit,),
            ).fetchall()
            out = []
            for r in rows:
                d = dict(r)
                d["plan"] = json.loads(d.pop("plan_json"))
                out.append(d)
            return out

    def mark_plan_executed(self, plan_id: str) -> None:
        with self.connect() as conn:
            row = conn.execute(
                "SELECT plan_json FROM rebalance_plans WHERE plan_id = ?", (plan_id,)
            ).fetchone()
            if not row:
                return
            plan_data = json.loads(row["plan_json"])
            plan_data["status"] = "EXECUTED"
            conn.execute(
                "UPDATE rebalance_plans SET status = 'EXECUTED', plan_json = ? WHERE plan_id = ?",
                (json.dumps(plan_data), plan_id),
            )

    # ---------------- Alerts & Scheduler Runs ----------------

    def add_alert(
        self,
        severity: str,
        alert_type: str,
        ticker: str,
        title: str,
        message: str,
    ) -> int:
        with self.connect() as conn:
            # Avoid spamming identical unacknowledged alerts within the same day
            existing = conn.execute(
                """
                SELECT id FROM alerts
                WHERE alert_type = ? AND ticker = ? AND acknowledged = 0
                AND substr(created_at, 1, 10) = ?
                """,
                (alert_type, ticker, utc_now_iso()[:10]),
            ).fetchone()
            if existing:
                conn.execute(
                    "UPDATE alerts SET title = ?, message = ?, severity = ?, created_at = ? WHERE id = ?",
                    (title, message, severity, utc_now_iso(), existing["id"]),
                )
                return int(existing["id"])

            cur = conn.execute(
                """
                INSERT INTO alerts (created_at, severity, alert_type, ticker, title, message, acknowledged)
                VALUES (?, ?, ?, ?, ?, ?, 0)
                """,
                (utc_now_iso(), severity, alert_type, ticker, title, message),
            )
            return int(cur.lastrowid)

    def list_alerts(self, limit: int = 50, include_ack: bool = True) -> list[AlertRecord]:
        with self.connect() as conn:
            q = "SELECT * FROM alerts"
            if not include_ack:
                q += " WHERE acknowledged = 0"
            q += " ORDER BY acknowledged ASC, created_at DESC LIMIT ?"
            rows = conn.execute(q, (limit,)).fetchall()
            return [
                AlertRecord(
                    id=int(r["id"]),
                    created_at=r["created_at"],
                    severity=r["severity"],
                    alert_type=r["alert_type"],
                    ticker=r["ticker"],
                    title=r["title"],
                    message=r["message"],
                    acknowledged=bool(r["acknowledged"]),
                )
                for r in rows
            ]

    def acknowledge_alert(self, alert_id: int) -> bool:
        with self.connect() as conn:
            cur = conn.execute("UPDATE alerts SET acknowledged = 1 WHERE id = ?", (alert_id,))
            return cur.rowcount > 0

    def log_scheduler_run(
        self, started_at: str, job_name: str, status: str, summary: str
    ) -> None:
        with self.connect() as conn:
            conn.execute(
                """
                INSERT INTO scheduler_runs (started_at, finished_at, job_name, status, summary)
                VALUES (?, ?, ?, ?, ?)
                """,
                (started_at, utc_now_iso(), job_name, status, summary),
            )

    def list_scheduler_runs(self, limit: int = 20) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM scheduler_runs ORDER BY id DESC LIMIT ?", (limit,)
            ).fetchall()
            return [dict(r) for r in rows]

    # ---------------- Lifetime Performance Snapshot ----------------

    def save_lifetime_performance(self, perf: dict[str, Any]) -> None:
        with self.connect() as conn:
            conn.execute(
                """
                INSERT OR REPLACE INTO lifetime_performance (
                    id, first_trade_date, days_invested, total_trades,
                    peak_capital_usd, peak_capital_thb, net_capital_usd, net_capital_thb,
                    realized_pnl_usd, unrealized_pnl_usd, dividends_usd, dividends_thb,
                    total_fees_usd, total_profit_usd, total_profit_thb,
                    cumulative_return_peak_usd_pct, cumulative_return_peak_thb_pct,
                    cumulative_return_net_usd_pct, cumulative_return_net_thb_pct,
                    xirr_pct, payload_json, updated_at
                ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    perf.get("first_trade_date", ""),
                    int(perf.get("days_invested", 0)),
                    int(perf.get("total_trades", 0)),
                    float(perf.get("peak_capital_usd", 0.0)),
                    float(perf.get("peak_capital_thb", 0.0)),
                    float(perf.get("net_capital_usd", 0.0)),
                    float(perf.get("net_capital_thb", 0.0)),
                    float(perf.get("realized_pnl_usd", 0.0)),
                    float(perf.get("unrealized_pnl_usd", 0.0)),
                    float(perf.get("dividends_usd", 0.0)),
                    float(perf.get("dividends_thb", 0.0)),
                    float(perf.get("total_fees_usd", 0.0)),
                    float(perf.get("total_profit_usd", 0.0)),
                    float(perf.get("total_profit_thb", 0.0)),
                    float(perf.get("cumulative_return_peak_usd_pct", 0.0)),
                    float(perf.get("cumulative_return_peak_thb_pct", 0.0)),
                    float(perf.get("cumulative_return_net_usd_pct", 0.0)),
                    float(perf.get("cumulative_return_net_thb_pct", 0.0)),
                    float(perf.get("xirr_pct", 0.0)),
                    json.dumps(perf),
                    perf.get("updated_at") or utc_now_iso(),
                ),
            )

    def get_lifetime_performance(self) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute(
                "SELECT payload_json FROM lifetime_performance WHERE id = 1"
            ).fetchone()
            if not row:
                return None
            return json.loads(row["payload_json"])

    # ---------------- Thesis Research Cache ----------------

    def get_cached_thesis(self, ticker: str) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute(
                "SELECT payload_json, scraped_at FROM thesis_cache WHERE ticker = ?",
                (ticker.upper(),),
            ).fetchone()
            if not row:
                return None
            data = json.loads(row["payload_json"])
            data["scraped_at"] = row["scraped_at"]
            return data

    def set_cached_thesis(self, ticker: str, payload: dict[str, Any], scraped_at: str) -> None:
        with self.connect() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO thesis_cache (ticker, payload_json, scraped_at) VALUES (?, ?, ?)",
                (ticker.upper(), json.dumps(payload), scraped_at),
            )
