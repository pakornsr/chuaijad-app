"""Comprehensive unit & integration tests for Dime! Value + Growth Portfolio Co-Pilot."""

from __future__ import annotations

import os
import tempfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.api import create_app
from backend.database import PortfolioDB
from backend.engine.backtester import run_backtest
from backend.engine.market_data import MarketDataService
from backend.engine.rebalancer import (
    build_portfolio_snapshot,
    calculate_dime_fees,
    generate_rebalance_plan,
)
from backend.engine.scoring import (
    compute_dynamic_cash_target_pct,
    compute_target_weights,
    score_stock,
)
from backend.models import (
    BacktestRequest,
    RebalanceRequest,
    StockFundamentals,
    StrategySettings,
)
from backend.services.importer import (
    _parse_statement_line,
    generate_sample_csv_template,
    parse_csv_bytes,
)


@pytest.fixture()
def isolated_env():
    with tempfile.TemporaryDirectory() as td:
        db_path = Path(td) / "test_dime.db"
        app = create_app(db_path=str(db_path), start_scheduler=False, live_market_data=False)
        client = TestClient(app)
        yield app, client


# ---------------- 1. Scoring & Dynamic Weight Solver ----------------


def test_scoring_distinguishes_garp_vs_overheated_vs_breakdown():
    st = StrategySettings()

    garp = StockFundamentals(
        ticker="GARP",
        name="GARP Compounder",
        sector="Technology",
        price_usd=100.0,
        revenue_growth_yoy=0.28,
        eps_growth_yoy=0.32,
        forward_eps_growth=0.26,
        gross_margin=0.72,
        operating_margin=0.35,
        fcf_margin=0.30,
        roe=0.34,
        forward_pe=21.0,
        peg_ratio=0.85,
        ev_to_ebitda=15.0,
        fcf_yield=0.042,
        forward_eps=4.76,
        fcf_per_share=4.20,
        debt_to_equity=0.20,
        current_ratio=2.4,
        beta=1.05,
    )
    overheated = StockFundamentals(
        ticker="HYPE",
        name="Overheated Growth",
        sector="Technology",
        price_usd=400.0,
        revenue_growth_yoy=0.22,
        eps_growth_yoy=0.18,
        forward_eps_growth=0.20,
        gross_margin=0.75,
        operating_margin=0.18,
        fcf_margin=0.20,
        roe=0.18,
        forward_pe=88.0,
        peg_ratio=4.40,
        ev_to_ebitda=82.0,
        fcf_yield=0.008,
        forward_eps=4.55,
        fcf_per_share=3.20,
        debt_to_equity=0.35,
        current_ratio=1.8,
        beta=1.35,
    )
    broken = StockFundamentals(
        ticker="BRKN",
        name="Broken Business",
        sector="Consumer Discretionary",
        price_usd=25.0,
        revenue_growth_yoy=-0.14,
        eps_growth_yoy=-0.35,
        forward_eps_growth=-0.12,
        gross_margin=0.22,
        operating_margin=-0.08,
        fcf_margin=-0.09,
        roe=-0.12,
        forward_pe=None,
        peg_ratio=None,
        ev_to_ebitda=None,
        fcf_yield=-0.04,
        debt_to_equity=3.4,
        current_ratio=0.65,
        beta=1.95,
    )

    sc_garp = score_stock(garp, st)
    sc_hype = score_stock(overheated, st)
    sc_brkn = score_stock(broken, st)

    assert sc_garp.valuation_regime == "DEEP_GARP_VALUE"
    assert sc_garp.action_signal == "STRONG_BUY"
    assert sc_garp.margin_of_safety_pct > 10.0
    assert sc_garp.composite_score > sc_hype.composite_score + 20.0

    assert sc_hype.valuation_regime == "OVERHEATED"
    assert sc_hype.action_signal == "TRIM"
    assert sc_hype.valuation_tilt_multiplier < 0.65

    assert sc_brkn.fundamental_breakdown is True
    assert sc_brkn.action_signal == "EXIT_RISK"
    assert sc_brkn.valuation_tilt_multiplier == 0.0


def test_target_weight_solver_respects_stock_and_sector_caps():
    st = StrategySettings(
        max_position_weight_pct=18.0,
        min_position_weight_pct=3.0,
        max_sector_weight_pct=40.0,
        target_cash_pct=5.0,
        dynamic_cash_enabled=False,
    )
    with tempfile.TemporaryDirectory() as td:
        db = PortfolioDB(os.path.join(td, "w.db"))
        md = MarketDataService(db, live_enabled=False)
        tickers = ["NVDA", "MSFT", "GOOGL", "META", "AMZN", "MELI", "LLY", "V", "CRWD"]
        cards = [score_stock(md.get_fundamentals(t), st) for t in tickers]

    weights, eff_cash = compute_target_weights(cards, st)
    assert abs(sum(weights.values()) + eff_cash - 100.0) < 0.1

    for t, w in weights.items():
        assert w <= st.max_position_weight_pct + 0.1, f"{t} breached max stock cap: {w}"
        assert w >= st.min_position_weight_pct - 0.1, f"{t} breached min stock floor: {w}"

    # Verify sector exposure cap
    sector_totals: dict[str, float] = {}
    for c in cards:
        sector_totals[c.sector] = sector_totals.get(c.sector, 0.0) + weights[c.ticker]
    for sec, tot in sector_totals.items():
        assert tot <= st.max_sector_weight_pct + 0.5, f"Sector {sec} breached cap: {tot}"


def test_dynamic_cash_buffer_reacts_to_valuation_heat():
    st = StrategySettings(target_cash_pct=5.0, dynamic_cash_enabled=True)
    with tempfile.TemporaryDirectory() as td:
        db = PortfolioDB(os.path.join(td, "c.db"))
        md = MarketDataService(db, live_enabled=False)
        cheap_cards = [score_stock(md.get_fundamentals(t), st) for t in ["GOOGL", "META", "TSM", "UBER"]]
        hot_cards = [score_stock(md.get_fundamentals(t), st) for t in ["CRWD", "AXON", "ISRG", "COST"]]

    cash_cheap = compute_dynamic_cash_target_pct(cheap_cards, st)
    cash_hot = compute_dynamic_cash_target_pct(hot_cards, st)
    assert cash_cheap < st.target_cash_pct
    assert cash_hot > st.target_cash_pct


# ---------------- 2. Dime! Fee Model & Rebalancer ----------------


def test_dime_fee_calculator_smart_commission_and_free_trade():
    st = StrategySettings(include_vat_on_commission=True, fx_spread_pct=0.002)

    # Small buy paid with commission + FX spread
    paid = calculate_dime_fees("BUY", 500.0, 2.5, 34.0, used_free_trade=False, settings=st, needs_fx_conversion=True)
    expected_comm_usd = 500.0 * 0.0015 * 1.07
    assert abs(paid["commission_usd"] - expected_comm_usd) < 0.001
    assert paid["fx_spread_thb"] == pytest.approx(500.0 * 34.0 * 0.002, rel=1e-2)
    assert paid["fee_saved_thb"] == 0.0

    # Same buy using a Free Dime! Trade from FCD USD (no FX spread, zero commission)
    free = calculate_dime_fees("BUY", 500.0, 2.5, 34.0, used_free_trade=True, settings=st, needs_fx_conversion=False)
    assert free["commission_usd"] == 0.0
    assert free["fx_spread_thb"] == 0.0
    assert free["fee_saved_thb"] > 25.0

    # Sell order incurs SEC + TAF regulatory fees even when commission is free
    sell_free = calculate_dime_fees("SELL", 1000.0, 10.0, 34.0, used_free_trade=True, settings=st)
    assert sell_free["commission_usd"] == 0.0
    assert sell_free["regulatory_fee_usd"] > 0.0


def test_smart_hybrid_and_cash_flow_rebalance_modes(isolated_env):
    app, _ = isolated_env
    snapshot, all_cards = build_portfolio_snapshot(app.state.db, app.state.market_data)

    # 1. Smart Hybrid trims overheated CRWD, sells first, assigns free trade to largest order
    hybrid_plan = generate_rebalance_plan(
        snapshot,
        RebalanceRequest(mode="smart_hybrid", new_deposit_thb=15000.0, free_trades_available=1),
        all_cards,
    )
    assert len(hybrid_plan.tickets) >= 3
    assert hybrid_plan.drift_after_l1_pct < hybrid_plan.drift_before_l1_pct
    assert hybrid_plan.free_trades_used == 1
    assert hybrid_plan.total_fee_saved_by_free_trades_thb > 0

    # Verify SELL tickets appear before BUY tickets
    actions = [t.action for t in hybrid_plan.tickets]
    assert "SELL" in actions and "BUY" in actions
    first_buy_idx = actions.index("BUY")
    assert all(a == "SELL" for a in actions[:first_buy_idx])

    # Verify the single free trade was assigned to the LARGEST dollar order
    max_order = max(hybrid_plan.tickets, key=lambda tk: tk.amount_usd)
    assert max_order.used_free_trade is True

    # 2. Cash-Flow DCA Only triggers zero sells when no holding is broken
    dca_plan = generate_rebalance_plan(
        snapshot,
        RebalanceRequest(mode="cash_flow_only", new_deposit_thb=15000.0, free_trades_available=1),
        all_cards,
    )
    assert dca_plan.total_sell_usd == 0.0
    assert all(t.action == "BUY" for t in dca_plan.tickets)
    assert dca_plan.total_buy_thb >= 14500.0


# ---------------- 3. Importer & Backtester ----------------


def test_csv_and_pdf_line_parsers():
    csv_text = generate_sample_csv_template().encode("utf-8")
    res = parse_csv_bytes(csv_text, filename="dime_tx.csv")
    assert res.format_detected == "csv_transactions"
    assert len(res.rows) == 3
    assert res.rows[0].ticker == "NVDA"
    assert res.rows[0].shares == 2.5

    # Holdings snapshot CSV with Buddhist Era year
    hold_csv = b"date,ticker,shares,avg_cost_usd,fx_rate\n15/03/2569,GOOGL,4.5,172.00,34.50\n"
    h_res = parse_csv_bytes(hold_csv, filename="holdings.csv")
    assert h_res.format_detected == "csv_holdings"
    assert h_res.rows[0].date == "2026-03-15"
    assert h_res.rows[0].action == "HOLDING"

    # Dime! PDF confirmation line parser (English & Thai)
    row_en = _parse_statement_line("2026-04-10 BUY MSFT 1.5000 440.00 660.00 0.99 FX 34.30", 34.25, "stmt.pdf")
    assert row_en is not None
    assert row_en.ticker == "MSFT"
    assert row_en.action == "BUY"
    assert row_en.fx_rate == 34.30

    row_th = _parse_statement_line("15/04/2569 ขาย CRWD 0.80 365.00 292.00", 34.25, "stmt_th.pdf")
    assert row_th is not None
    assert row_th.ticker == "CRWD"
    assert row_th.action == "SELL"
    assert row_th.date == "2026-04-15"


def test_backtester_runs_cleanly(isolated_env):
    app, _ = isolated_env
    res = run_backtest(
        BacktestRequest(
            tickers=["NVDA", "MSFT", "GOOGL", "META", "AMZN", "MELI"],
            years=3,
            initial_capital_thb=200000.0,
            monthly_dca_thb=15000.0,
            rebalance_frequency="monthly",
            rebalance_mode="smart_hybrid",
            benchmark="QQQ",
        ),
        market_data=app.state.market_data,
        default_tickers=["NVDA", "MSFT"],
        base_settings=app.state.db.get_settings(),
    )
    assert len(res.equity_curve) >= 30
    assert res.strategy_metrics.final_value_thb > 0
    assert res.strategy_metrics.total_invested_thb > 200000.0
    assert res.strategy_metrics.max_drawdown_pct <= 0.0
    assert res.rebalance_events_count >= 30


# ---------------- 4. End-to-End FastAPI Integration ----------------


def test_api_end_to_end_workflow(isolated_env):
    _, client = isolated_env

    # Health & Snapshot
    assert client.get("/api/health").status_code == 200
    snap = client.get("/api/portfolio/snapshot").json()
    assert len(snap["holdings"]) == 8

    # Screener & custom US ticker add
    scr = client.get("/api/universe/screener").json()
    assert scr["count"] >= 24
    added = client.post("/api/universe/add", json={"ticker": "PLTR"}).json()
    assert added["added"] == "PLTR"

    # Generate Rebalance Plan -> Mark Executed -> Verify ledger & free trades updated
    plan = client.post(
        "/api/rebalance/plan",
        json={"mode": "smart_hybrid", "new_deposit_thb": 15000, "free_trades_available": 1},
    ).json()
    plan_id = plan["plan_id"]
    exec_res = client.post(f"/api/rebalance/plans/{plan_id}/execute", json={"record_deposit": True})
    assert exec_res.status_code == 200
    assert exec_res.json()["transactions_recorded"] == len(plan["tickets"])

    # Executing same plan twice must return 400
    dup = client.post(f"/api/rebalance/plans/{plan_id}/execute", json={"record_deposit": True})
    assert dup.status_code == 400

    # Verify drift dropped after executing plan
    snap_after = client.get("/api/portfolio/snapshot").json()
    assert snap_after["total_abs_drift_pct"] < snap["total_abs_drift_pct"]

    # CSV upload preview -> commit
    csv_bytes = generate_sample_csv_template().encode("utf-8")
    prev = client.post(
        "/api/import/preview",
        files={"file": ("dime.csv", csv_bytes, "text/csv")},
        data={"password": ""},
    )
    assert prev.status_code == 200
    rows = prev.json()["rows"]
    assert len(rows) == 3

    commit = client.post(
        "/api/import/commit",
        json={"rows": rows, "replace_existing_holdings": False, "update_cash_balance": False},
    )
    assert commit.status_code == 200
    assert commit.json()["rows_imported"] == 3

    # Manual scheduler scan & alerts
    scan = client.post("/api/scheduler/run-now").json()
    assert scan["status"] == "SUCCESS"
    alerts = client.get("/api/alerts").json()["alerts"]
    assert isinstance(alerts, list)
    if alerts:
        ack = client.post(f"/api/alerts/{alerts[0]['id']}/ack")
        assert ack.status_code == 200

    # Backtest endpoint
    bt = client.post(
        "/api/backtest/run",
        json={"years": 2, "initial_capital_thb": 150000, "monthly_dca_thb": 10000},
    )
    assert bt.status_code == 200
    assert len(bt.json()["equity_curve"]) >= 20

    # Settings & Reset endpoints
    st = client.get("/api/settings").json()["settings"]
    st["drift_threshold_pct"] = 6.0
    upd = client.put("/api/settings", json=st)
    assert upd.status_code == 200
    assert upd.json()["settings"]["drift_threshold_pct"] == 6.0

    clr = client.post("/api/portfolio/reset", json={"action": "clear", "reset_cash": True})
    assert clr.status_code == 200
    assert len(client.get("/api/portfolio/snapshot").json()["holdings"]) == 0

    rst = client.post("/api/portfolio/reset", json={"action": "sample"})
    assert rst.status_code == 200
    assert len(client.get("/api/portfolio/snapshot").json()["holdings"]) == 8


def test_dime_us_smart_paste_and_bulk_sync(isolated_env):
    _, client = isolated_env

    # Initially sample mode
    snap0 = client.get("/api/portfolio/snapshot").json()
    assert snap0["connection"]["is_sample"] is True

    # 1. Smart Paste with Dime! iPhone Live Text (Thai + English)
    live_text = """
    NVDA
    NVIDIA Corp.
    12.5000 หุ้น
    ต้นทุนเฉลี่ย $118.40
    $1,852.50 (+25.1%)

    GOOGL
    Alphabet Inc.
    6.25 shares
    Avg. $164.20

    เงินสด ฿12,500
    USD FCD $180.50
    """
    paste_res = client.post("/api/dime/smart-paste", json={"raw_text": live_text})
    assert paste_res.status_code == 200
    pdata = paste_res.json()
    assert len(pdata["rows"]) == 2
    by_tk = {r["ticker"]: r for r in pdata["rows"]}
    assert by_tk["NVDA"]["shares"] == pytest.approx(12.5, rel=1e-4)
    assert by_tk["NVDA"]["price_usd"] == pytest.approx(118.40, rel=1e-4)
    assert by_tk["GOOGL"]["shares"] == pytest.approx(6.25, rel=1e-4)
    assert pdata["detected_cash_thb"] == pytest.approx(12500.0, rel=1e-3)
    assert pdata["detected_cash_usd"] == pytest.approx(180.50, rel=1e-3)

    # 2. Bulk direct save real Dime! US holdings -> flips is_sample to False
    bulk = client.put(
        "/api/dime/holdings/bulk",
        json={
            "holdings": [
                {"ticker": "NVDA", "shares": 12.5, "avg_cost_usd": 118.40, "avg_fx_rate": 34.25},
                {"ticker": "GOOGL", "shares": 6.25, "avg_cost_usd": 164.20, "avg_fx_rate": 34.25},
                {"ticker": "PLTR", "shares": 10.0, "avg_cost_usd": 52.00, "avg_fx_rate": 34.25},
            ],
            "thb_balance": 12500.0,
            "usd_fcd_balance": 180.50,
            "connection_method": "direct_dime_us",
        },
    )
    assert bulk.status_code == 200
    assert bulk.json()["holdings_saved"] == 3

    snap1 = client.get("/api/portfolio/snapshot").json()
    assert snap1["connection"]["is_sample"] is False
    assert snap1["connection"]["connection_method"] == "direct_dime_us"
    assert len(snap1["holdings"]) == 3
    assert snap1["cash_thb"] == 12500.0
    assert snap1["cash_usd_fcd"] == 180.50

    # 3. .eml trade confirmation file upload preview
    eml_raw = (
        b"From: noreply@kkpfg.com\r\n"
        b"Subject: Dime! US Trade Confirmation\r\n"
        b"Content-Type: text/plain; charset=utf-8\r\n\r\n"
        b"2026-05-12 BUY MSFT 2.0000 435.50 871.00 1.31 FX 34.40\r\n"
    )
    eml_prev = client.post(
        "/api/import/preview",
        files={"file": ("dime_confirm.eml", eml_raw, "message/rfc822")},
        data={"password": ""},
    )
    assert eml_prev.status_code == 200
    assert len(eml_prev.json()["rows"]) == 1
    assert eml_prev.json()["rows"][0]["ticker"] == "MSFT"


def test_lifetime_performance_persists_realized_dividends_and_xirr(isolated_env):
    app, client = isolated_env
    client.post("/api/portfolio/reset", json={"action": "clear", "reset_cash": True})

    # Buy NVDA then sell for a realized profit, plus buy META and record a dividend
    client.post(
        "/api/portfolio/transactions",
        json={
            "timestamp": "2025-01-10T14:30:00+00:00",
            "ticker": "NVDA",
            "action": "BUY",
            "shares": 10.0,
            "price_usd": 100.0,
            "amount_usd": 1000.0,
            "amount_thb": 34000.0,
            "fx_rate": 34.0,
            "fee_usd": 0.0,
        },
    )
    client.post(
        "/api/portfolio/transactions",
        json={
            "timestamp": "2026-01-10T14:30:00+00:00",
            "ticker": "NVDA",
            "action": "SELL",
            "shares": 10.0,
            "price_usd": 150.0,
            "amount_usd": 1500.0,
            "amount_thb": 51000.0,
            "fx_rate": 34.0,
            "fee_usd": 2.0,
        },
    )
    client.post(
        "/api/portfolio/transactions",
        json={
            "timestamp": "2026-06-01T14:30:00+00:00",
            "ticker": "DIVIDENDS",
            "action": "DIVIDEND",
            "amount_usd": 25.0,
            "amount_thb": 850.0,
            "fx_rate": 34.0,
        },
    )

    perf_res = client.get("/api/portfolio/performance")
    assert perf_res.status_code == 200
    lp = perf_res.json()
    assert lp["realized_pnl_usd"] == pytest.approx(498.0, rel=1e-3)
    assert lp["dividends_usd"] == pytest.approx(25.0, rel=1e-3)
    assert lp["total_profit_usd"] == pytest.approx(523.0, rel=1e-3)
    assert lp["cumulative_return_peak_usd_pct"] == pytest.approx(52.3, rel=1e-2)
    assert lp["win_rate_pct"] == 100.0
    assert len(lp["realized_by_ticker"]) == 1
    assert lp["realized_by_ticker"][0]["ticker"] == "NVDA"

    # Confirm persisted in SQLite lifetime_performance table
    saved = app.state.db.get_lifetime_performance()
    assert saved is not None
    assert saved["total_profit_usd"] == pytest.approx(523.0, rel=1e-3)


def test_investment_thesis_endpoint_and_batch_linkouts(isolated_env):
    _, client = isolated_env
    res = client.get("/api/research/thesis/VST")
    assert res.status_code == 200
    th = res.json()
    assert th["ticker"] == "VST"
    assert len(th["bull_points"]) >= 2
    assert len(th["risk_points"]) >= 1
    assert len(th["articles"]) >= 3
    assert all(a["url"].startswith("https://") for a in th["articles"])
    assert len(th["quick_links"]) == 4

    batch = client.post("/api/research/thesis/batch", json={"tickers": ["NVDA", "MU", "APP"]})
    assert batch.status_code == 200
    bdata = batch.json()["theses"]
    assert set(bdata.keys()) == {"NVDA", "MU", "APP"}
    assert "HBM" in bdata["MU"]["theme"]


def test_three_model_fair_value_handles_cyclical_peak_and_analyst_blend():
    st = StrategySettings()

    # 1. Cyclical memory peak (e.g. MU at fPE 3.7x & +366% YoY growth) must not blow up like naive 5Y DCF
    mu_peak = StockFundamentals(
        ticker="MU",
        name="Micron Technology",
        sector="Semiconductors",
        price_usd=760.0,
        market_cap_b=860.0,
        revenue_growth_yoy=3.66,
        eps_growth_yoy=4.20,
        forward_eps_growth=0.45,
        gross_margin=0.62,
        operating_margin=0.45,
        fcf_margin=0.22,
        roe=0.42,
        forward_pe=3.69,
        forward_eps=205.74,
        fcf_per_share=41.86,
        beta=2.40,
        analyst_target_mean=1294.0,
        analyst_target_low=361.0,
        analyst_target_high=2100.0,
        analyst_count=36,
    )
    sc_mu = score_stock(mu_peak, st)
    assert sc_mu.dcf_fair_value_usd is not None
    assert sc_mu.garp_pe_fair_value_usd is not None
    assert sc_mu.analyst_target_usd == pytest.approx(1294.0, rel=1e-3)
    assert "Cycle-adjusted peak EPS" in sc_mu.valuation_method_note
    assert 700.0 < sc_mu.fair_value_usd < 1800.0

    # 2. Shrinking revenue caps optimistic DCF/GARP even when Wall St. target is high
    leu_like = StockFundamentals(
        ticker="LEU",
        name="Centrus Energy",
        sector="Energy",
        price_usd=80.0,
        market_cap_b=1.6,
        revenue_growth_yoy=-0.26,
        eps_growth_yoy=-0.10,
        forward_eps_growth=0.25,
        gross_margin=0.35,
        operating_margin=0.18,
        fcf_margin=-0.15,
        roe=0.16,
        forward_pe=15.5,
        forward_eps=5.13,
        fcf_per_share=-11.72,
        beta=1.45,
        analyst_target_mean=150.0,
        analyst_count=8,
    )
    sc_leu = score_stock(leu_like, st)
    assert "Rev contraction growth cap" in sc_leu.valuation_method_note
    assert sc_leu.fair_value_usd < sc_leu.analyst_target_usd
    assert sc_leu.fair_value_usd < 110.0

    # 3. Verify exact 35% DCF + 35% GARP P/E + 30% Wall St. Target blend math
    garp_with_tgt = StockFundamentals(
        ticker="META",
        name="Meta Platforms",
        sector="Communication Services",
        price_usd=736.0,
        market_cap_b=1880.0,
        revenue_growth_yoy=0.26,
        eps_growth_yoy=0.24,
        forward_eps_growth=0.19,
        gross_margin=0.81,
        operating_margin=0.41,
        fcf_margin=0.28,
        roe=0.33,
        forward_pe=20.7,
        forward_eps=35.56,
        fcf_per_share=25.0,
        beta=1.26,
        analyst_target_mean=840.88,
        analyst_count=54,
    )
    sc_meta = score_stock(garp_with_tgt, st)
    expected_blend = (
        0.35 * sc_meta.dcf_fair_value_usd
        + 0.35 * sc_meta.garp_pe_fair_value_usd
        + 0.30 * sc_meta.analyst_target_usd
    )
    assert sc_meta.fair_value_usd == pytest.approx(expected_blend, abs=0.05)


def test_dime_sync_now_endpoint_returns_clean_status(isolated_env, monkeypatch):
    import backend.cli as cli_mod

    monkeypatch.setattr(cli_mod, "_sync_via_gmail_cli", lambda db, pw, fx: (0, "gmail_cli_unavailable"))
    monkeypatch.setattr(cli_mod, "_sync_via_inbox_folder", lambda db, pw, fx: 0)

    _, client = isolated_env
    res = client.post("/api/dime/sync-now")
    assert res.status_code == 200
    data = res.json()
    assert data["status"] == "needs_email_setup"
    assert data["new_trades_added"] == 0
    assert data["usd_thb_rate"] > 20.0
    assert isinstance(data["message"], str) and len(data["message"]) > 10


def test_negative_mos_blocks_deep_value_and_rebalance_buy_tickets(isolated_env):
    app, client = isolated_env

    # 1. Hyper-growth stock trading above 3-Model Fair Value (APP-like: MoS < -10%, raw Yahoo PEG 0.12)
    app_like = StockFundamentals(
        ticker="APP",
        name="AppLovin Corp.",
        sector="Communication Services",
        price_usd=505.65,
        market_cap_b=167.5,
        revenue_growth_yoy=0.555,
        eps_growth_yoy=0.755,
        forward_eps_growth=0.457,
        gross_margin=0.80,
        operating_margin=0.48,
        fcf_margin=0.42,
        roe=0.90,
        forward_pe=23.37,
        peg_ratio=0.12,
        ev_to_ebitda=27.8,
        fcf_yield=0.0222,
        forward_eps=21.63,
        fcf_per_share=12.34,
        beta=2.21,
        analyst_target_mean=491.28,
        analyst_count=24,
    )
    sc_app = score_stock(app_like, StrategySettings())
    assert sc_app.margin_of_safety_pct < -10.0
    assert sc_app.valuation_regime == "STRETCHED"
    assert sc_app.action_signal == "HOLD"
    assert sc_app.computed_peg is not None and sc_app.computed_peg > 0.7

    # 2. In a portfolio holding underweight APP (MoS < 0%) + NVDA (MoS > 0%),
    #    rebalancer MUST NOT issue BUY tickets for APP and must explain via Value Guardrail note.
    client.put(
        "/api/dime/holdings/bulk",
        json={
            "holdings": [
                {"ticker": "NVDA", "shares": 10.0, "avg_cost_usd": 120.0, "avg_fx_rate": 34.0},
                {"ticker": "APP", "shares": 0.5, "avg_cost_usd": 450.0, "avg_fx_rate": 34.0},
            ],
            "thb_balance": 0.0,
            "usd_fcd_balance": 0.0,
            "connection_method": "direct_dime_us",
        },
    )
    # Seed cached fundamentals with negative MoS for APP and positive MoS for NVDA
    app.state.db.set_cached_fundamental("APP", app_like.model_dump(), "live_yfinance")

    snap, all_cards = build_portfolio_snapshot(app.state.db, app.state.market_data)
    plan = generate_rebalance_plan(
        snap,
        RebalanceRequest(mode="cash_flow_only", new_deposit_thb=15000.0, free_trades_available=1),
        all_cards,
    )
    buy_tickers = [tk.ticker for tk in plan.tickets if tk.action == "BUY"]
    assert "APP" not in buy_tickers
    assert any("Value Guardrail" in n and "APP" in n for n in plan.summary_notes)


def test_imap_sync_strips_spaces_and_avoids_double_counting_holdings(isolated_env, monkeypatch):
    import backend.api as api_mod
    from backend.models import ParsedImportRow

    captured: dict[str, str] = {}

    def fake_sync_imap(**kwargs):
        captured["email"] = kwargs["email_address"]
        captured["app_password"] = kwargs["app_password"]
        captured["imap_host"] = kwargs["imap_host"]
        return {
            "status": "ok",
            "emails_scanned": 2,
            "matched_subjects": ["Dime! Trade Confirmation", "Monthly Statement"],
            "rows": [
                ParsedImportRow(
                    date="2026-02-10",
                    ticker="NVDA",
                    action="BUY",
                    shares=2.5,
                    price_usd=130.0,
                    amount_usd=325.0,
                    amount_thb=11050.0,
                    fx_rate=34.0,
                    fee_usd=0.0,
                    notes="Confirmation Note",
                ),
                ParsedImportRow(
                    date="2026-02-28",
                    ticker="NVDA",
                    action="HOLDING",
                    shares=2.5,
                    price_usd=130.0,
                    amount_usd=325.0,
                    amount_thb=11050.0,
                    fx_rate=34.0,
                    fee_usd=0.0,
                    notes="Monthly Statement",
                ),
            ],
            "warnings": [],
        }

    monkeypatch.setattr(api_mod, "sync_dime_from_imap", fake_sync_imap)
    _, client = isolated_env

    # First sync with spaced Google App Password replaces demo data and only commits BUY (not duplicate HOLDING)
    res1 = client.post(
        "/api/dime/imap/sync",
        json={
            "email_address": "investor@gmail.com",
            "app_password": "abcd efgh ijkl mnop",
            "imap_host": "imap.gmail.com",
            "pdf_password": "01011992",
            "lookback_days": 365,
            "save_credentials": True,
            "enable_auto_sync": True,
            "replace_existing": True,
        },
    )
    assert res1.status_code == 200
    assert captured["app_password"] == "abcdefghijklmnop"
    assert res1.json()["committed"] == 1

    snap = client.get("/api/portfolio/snapshot").json()
    assert snap["connection"]["is_sample"] is False
    assert snap["connection"]["imap_email"] == "investor@gmail.com"
    assert len(snap["holdings"]) == 1
    assert snap["holdings"][0]["shares"] == pytest.approx(2.5, rel=1e-4)

    # Second incremental sync (replace_existing=False) deduplicates existing trade
    res2 = client.post(
        "/api/dime/imap/sync",
        json={
            "email_address": "investor@gmail.com",
            "app_password": "abcd efgh ijkl mnop",
            "imap_host": "imap.gmail.com",
            "pdf_password": "01011992",
            "lookback_days": 30,
            "save_credentials": False,
            "enable_auto_sync": True,
            "replace_existing": False,
        },
    )
    assert res2.status_code == 200
    assert res2.json()["committed"] == 0

