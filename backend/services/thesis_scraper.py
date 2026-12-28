"""Investment Thesis & Public Financial Research Scraper (Yahoo Finance RSS, Google News RSS, yfinance).

Collects real-time public articles & investment thesis commentary with direct outbound
links (link-outs), caches results in SQLite (6-hour TTL), and synthesizes structured
Bull / Bear / Catalyst thesis summaries grounded in live fundamentals.
"""

from __future__ import annotations

import logging
import re
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from typing import Any
from urllib.parse import quote_plus

import requests

from backend.database import PortfolioDB, utc_now_iso
from backend.models import ResearchArticle, ResearchQuickLink, StockScoreCard, StockThesis

logger = logging.getLogger(__name__)

THESIS_CACHE_TTL_HOURS = 6
_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept": "application/rss+xml, application/xml, text/xml, */*",
}

# Domain-grounded thesis pillars for popular US growth stocks & core universe
CURATED_THESIS_PROFILES: dict[str, dict[str, Any]] = {
    "VST": {
        "theme": "AI Data-Center Baseload & Nuclear Power Compounder",
        "bull": [
            "Zero-carbon nuclear + gas generation fleet uniquely positioned for hyperscaler 24/7 AI power PPAs (e.g. Amazon / data-center colocation).",
            "Strong free-cash-flow generation funding aggressive share buybacks and capacity expansion (Cogentrix / nuclear uprates).",
        ],
        "risk": [
            "Power-market pricing cyclicality and merchant electricity volatility when forward curves soften.",
            "Elevated debt-to-equity from generation fleet acquisitions; watch interest coverage and single-stock concentration.",
        ],
        "catalysts": ["Long-term hyperscaler nuclear PPA announcements", "PJM/ERCOT capacity auction pricing"],
    },
    "MU": {
        "theme": "AI High-Bandwidth Memory (HBM) Structural Supercycle",
        "bull": [
            "HBM3E/HBM4 memory supply sold out across AI GPU clusters, lifting gross margins far above legacy DRAM cycles.",
            "Compelling forward earnings multiple relative to explosive data-center revenue and FCF surge.",
        ],
        "risk": [
            "Memory remains historically cyclical — watch Samsung/SK Hynix HBM supply additions and hyperscaler inventory digestion.",
            "High volatility and peak-earnings multiple compression risk if AI capex decelerates.",
        ],
        "catalysts": ["Next-gen HBM4 qualification ramps", "Quarterly gross margin & bit-shipment guidance"],
    },
    "NVDA": {
        "theme": "Full-Stack AI Compute Platform (CUDA + Networking + Rubin/Blackwell)",
        "bull": [
            "Unmatched software moat (CUDA + NIM + NVLink) sustaining 70%+ gross margins across training and inference clusters.",
            "Trading at a steep valuation compression vs. historical multiples despite elite triple-digit/high-double-digit growth.",
        ],
        "risk": [
            "Export control headlines and custom ASIC competition (Google TPU, Amazon Trainium, Broadcom XPUs).",
            "Customer concentration among top 5 cloud hyperscalers.",
        ],
        "catalysts": ["Next-gen rack-scale GPU ramp", "Sovereign AI and enterprise inference adoption"],
    },
    "META": {
        "theme": "AI-Monetized Social Graph & High-Margin Ad Engine",
        "bull": [
            "AI recommendation & Advantage+ ad targeting driving 20%+ revenue growth across 3.3B+ daily users.",
            "Reasonable ~21x forward P/E for 80%+ gross margins and massive operating leverage.",
        ],
        "risk": [
            "Heavy multi-year AI infrastructure CapEx temporarily pressuring free cash flow conversion.",
            "Reality Labs operating losses and global digital-ad regulatory scrutiny.",
        ],
        "catalysts": ["WhatsApp Business & Threads monetization", "AI agent commerce adoption"],
    },
    "AMZN": {
        "theme": "AWS AI Cloud Acceleration + Retail Margin Inflection",
        "bull": [
            "AWS cloud growth re-accelerating on AI workload migration, paired with high-margin Prime advertising.",
            "Regionalized fulfillment robotics steadily expanding retail operating margins.",
        ],
        "risk": [
            "Elevated multi-billion AI data-center CapEx compressing near-term FCF yield.",
            "Intense cloud price competition with Azure and Google Cloud.",
        ],
        "catalysts": ["AWS Trainium/Bedrock revenue run-rate", "North America retail operating margin expansion"],
    },
    "APP": {
        "theme": "AXON AI Performance Advertising & E-Commerce Expansion",
        "bull": [
            "AXON machine-learning ad engine delivering industry-leading 50%+ operating margins and Rule-of-40 > 90.",
            "Expanding beyond mobile gaming into high-TAM web e-commerce direct-response advertising.",
        ],
        "risk": [
            "High beta and ad-tech platform policy changes from Apple/Google mobile ecosystems.",
            "Sustaining hyper-growth as e-commerce pilot cohorts scale against Meta and Google.",
        ],
        "catalysts": ["Self-serve e-commerce ad platform rollout", "Software EBITDA margin expansion"],
    },
    "LEU": {
        "theme": "Sole U.S.-Licensed HALEU Nuclear Fuel Enricher",
        "bull": [
            "Strategic U.S. domestic uranium enrichment & HALEU supplier backed by DOE nuclear-independence funding.",
            "Long-term SMR (Small Modular Reactor) fuel backlog aligned with AI nuclear power buildout.",
        ],
        "risk": [
            "Lumpy, milestone-driven quarterly revenue and dependence on government appropriations/waivers.",
            "Execution and capex timeline risk in scaling Ohio centrifuge capacity; deep drawdown volatility.",
        ],
        "catalysts": ["DOE HALEU task-order awards", "Commercial utility enrichment contract backlog"],
    },
    "GOOGL": {
        "theme": "Search + YouTube + Google Cloud AI Compounder at Value Multiple",
        "bull": [
            "Google Cloud & Gemini enterprise momentum paired with resilient Search/YouTube monetization.",
            "Often trades at the lowest forward P/E among mega-cap AI hyperscalers with fortress net cash.",
        ],
        "risk": [
            "DOJ antitrust remedies and generative-search competitive shifts.",
            "Heavy AI CapEx cycle weighing on short-term free cash flow.",
        ],
        "catalysts": ["Google Cloud operating margin expansion", "AI Overviews commercial ad lift"],
    },
    "MSFT": {
        "theme": "Enterprise Cloud & AI Copilot Standard",
        "bull": [
            "Deep enterprise lock-in across Azure, M365, and GitHub driving predictable 44%+ operating margins.",
            "Recurring subscription durability provides ballast inside a volatile US growth portfolio.",
        ],
        "risk": [
            "Premium multiple requires sustained Azure AI acceleration to justify valuation.",
            "Rising depreciation expense from massive data-center CapEx.",
        ],
        "catalysts": ["Azure AI contribution points", "Copilot enterprise seat renewal rates"],
    },
    "TSM": {
        "theme": "Global Foundry Monopoly for Leading-Edge AI Silicon",
        "bull": [
            "Near-100% share of cutting-edge 3nm/2nm AI accelerators for NVIDIA, Apple, AMD, and Broadcom.",
            "Attractive GARP valuation (~15x–21x forward P/E) with strong 55%+ gross margins.",
        ],
        "risk": [
            "Geopolitical risk across the Taiwan Strait and higher overseas fab startup costs.",
            "Semiconductor capex intensity during node transitions.",
        ],
        "catalysts": ["2nm node ramp & CoWoS packaging capacity expansion", "Foundry pricing power"],
    },
    "AVGO": {
        "theme": "Custom AI XPUs + High-Margin Infrastructure Software",
        "bull": [
            "Dominant custom AI accelerator (ASIC) partner for hyperscalers plus VMware recurring software cash flow.",
            "Best-in-class 40%+ FCF margin funding steady dividend growth.",
        ],
        "risk": [
            "Elevated debt from VMware acquisition and reliance on a handful of hyperscaler ASIC programs.",
        ],
        "catalysts": ["Next-gen custom XPU ramps", "Ethernet AI networking switch cycle"],
    },
    "MELI": {
        "theme": "Latin America E-Commerce & Mercado Pago Fintech Flywheel",
        "bull": [
            "35%+ top-line compounding with expanding logistics moat and high-margin fintech credit/payments.",
            "Attractive FCF yield relative to structural multi-decade LatAm digital penetration.",
        ],
        "risk": [
            "Macro/FX volatility in Argentina, Brazil, and Mexico plus fintech credit-loss cycles.",
        ],
        "catalysts": ["Mercado Pago credit-card & deposit growth", "Fulfillment penetration gains"],
    },
}


def build_quick_links(ticker: str) -> list[ResearchQuickLink]:
    t_up = ticker.upper()
    t_lo = ticker.lower()
    return [
        ResearchQuickLink(
            label="Seeking Alpha",
            url=f"https://seekingalpha.com/symbol/{t_up}",
        ),
        ResearchQuickLink(
            label="Yahoo Analysis",
            url=f"https://finance.yahoo.com/quote/{t_up}/analysis/",
        ),
        ResearchQuickLink(
            label="StockAnalysis",
            url=f"https://stockanalysis.com/stocks/{t_lo}/",
        ),
        ResearchQuickLink(
            label="SEC Filings",
            url=f"https://www.sec.gov/edgar/search/#/q={quote_plus(t_up)}&forms=10-K%2C10-Q",
        ),
    ]


def _classify_headline(title: str) -> str:
    low = title.lower()
    if any(k in low for k in ("thesis", "bull", "bear", "why i", "deep dive", "moat", "buy", "sell", "upgrade", "downgrade")):
        return "THESIS"
    if any(k in low for k in ("earning", "q1", "q2", "q3", "q4", "revenue", "eps", "guidance", "beat")):
        return "EARNINGS"
    if any(k in low for k in ("valuation", "cheap", "overvalued", "p/e", "peg", "fair value", "target")):
        return "VALUATION"
    if any(k in low for k in ("risk", "warning", "lawsuit", "tariff", "probe", "drop", "plunge")):
        return "RISK"
    return "NEWS"


def _fmt_pub_date(raw: str) -> str:
    if not raw:
        return ""
    try:
        dt = parsedate_to_datetime(raw)
        return dt.strftime("%Y-%m-%d")
    except Exception:
        return raw[:10]


def _scrape_yahoo_rss(ticker: str, limit: int = 5) -> list[ResearchArticle]:
    url = f"https://feeds.finance.yahoo.com/rss/2.0/headline?s={quote_plus(ticker)}&region=US&lang=en-US"
    out: list[ResearchArticle] = []
    try:
        resp = requests.get(url, headers=_HEADERS, timeout=6)
        if resp.status_code != 200 or not resp.text.strip():
            return out
        root = ET.fromstring(resp.content)
        for item in root.findall(".//item")[:limit]:
            title = (item.findtext("title") or "").strip()
            link = (item.findtext("link") or "").strip()
            pub = _fmt_pub_date((item.findtext("pubDate") or "").strip())
            if title and link.startswith("http"):
                out.append(
                    ResearchArticle(
                        title=title,
                        publisher="Yahoo Finance",
                        published_at=pub,
                        url=link,
                        tag=_classify_headline(title),
                    )
                )
    except Exception as exc:
        logger.debug("Yahoo RSS skipped for %s: %s", ticker, exc)
    return out


def _scrape_google_news_rss(ticker: str, company_name: str, limit: int = 5) -> list[ResearchArticle]:
    # Focused query to surface investment thesis, valuation, and analyst pieces
    short_name = re.sub(r"\b(Inc\.?|Corp\.?|Corporation|Holdings|Class A|N\.V\.?|Ltd\.?)\b", "", company_name, flags=re.I).strip()
    q = f'"{ticker}" stock ("investment thesis" OR valuation OR earnings OR "price target" OR moat)'
    if short_name and len(short_name) <= 22:
        q = f'({ticker} OR "{short_name}") stock (thesis OR valuation OR earnings OR analyst)'
    url = f"https://news.google.com/rss/search?q={quote_plus(q)}&hl=en-US&gl=US&ceid=US:en"
    out: list[ResearchArticle] = []
    try:
        resp = requests.get(url, headers=_HEADERS, timeout=6)
        if resp.status_code != 200 or not resp.text.strip():
            return out
        root = ET.fromstring(resp.content)
        for item in root.findall(".//item")[:limit]:
            raw_title = (item.findtext("title") or "").strip()
            link = (item.findtext("link") or "").strip()
            pub = _fmt_pub_date((item.findtext("pubDate") or "").strip())
            source_el = item.find("source")
            publisher = (source_el.text or "").strip() if source_el is not None and source_el.text else "Google News"
            # Strip trailing " - Publisher" suffix from Google News titles
            title = re.sub(r"\s+-\s+[^-]+$", "", raw_title).strip() if " - " in raw_title else raw_title
            if title and link.startswith("http"):
                out.append(
                    ResearchArticle(
                        title=title,
                        publisher=publisher,
                        published_at=pub,
                        url=link,
                        tag=_classify_headline(title),
                    )
                )
    except Exception as exc:
        logger.debug("Google News RSS skipped for %s: %s", ticker, exc)
    return out


def _scrape_yfinance_news(ticker: str, limit: int = 4) -> list[ResearchArticle]:
    out: list[ResearchArticle] = []
    try:
        import yfinance as yf

        items = yf.Ticker(ticker).news or []
        for raw in items[:limit]:
            content = raw.get("content") if isinstance(raw.get("content"), dict) else raw
            title = str(content.get("title") or "").strip()
            canonical = content.get("canonicalUrl") or {}
            click = content.get("clickThroughUrl") or {}
            link = str(
                (canonical.get("url") if isinstance(canonical, dict) else "")
                or (click.get("url") if isinstance(click, dict) else "")
                or raw.get("link")
                or ""
            ).strip()
            prov = content.get("provider") or {}
            publisher = str(
                (prov.get("displayName") if isinstance(prov, dict) else "")
                or raw.get("publisher")
                or "Yahoo Finance"
            ).strip()
            pub_raw = str(content.get("pubDate") or "")
            pub_date = pub_raw[:10] if len(pub_raw) >= 10 else ""
            if title and link.startswith("http"):
                out.append(
                    ResearchArticle(
                        title=title,
                        publisher=publisher,
                        published_at=pub_date,
                        url=link,
                        tag=_classify_headline(title),
                    )
                )
    except Exception as exc:
        logger.debug("yfinance news skipped for %s: %s", ticker, exc)
    return out


def _dedupe_articles(articles: list[ResearchArticle], max_items: int = 7) -> list[ResearchArticle]:
    seen_keys: set[str] = set()
    out: list[ResearchArticle] = []
    for a in articles:
        norm = re.sub(r"[^a-z0-9]+", "", a.title.lower())[:42]
        if norm and norm not in seen_keys:
            seen_keys.add(norm)
            out.append(a)
        if len(out) >= max_items:
            break
    return out


class ThesisResearchService:
    """Scrapes, synthesizes, and caches investment theses with outbound source links."""

    def __init__(self, db: PortfolioDB, live_enabled: bool = True) -> None:
        self.db = db
        self.live_enabled = live_enabled

    def _is_fresh(self, scraped_at: str) -> bool:
        try:
            dt = datetime.fromisoformat(scraped_at)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return (datetime.now(timezone.utc) - dt) < timedelta(hours=THESIS_CACHE_TTL_HOURS)
        except Exception:
            return False

    def get_thesis(
        self,
        scorecard: StockScoreCard,
        force_refresh: bool = False,
    ) -> StockThesis:
        tk = scorecard.ticker.upper()
        cached = self.db.get_cached_thesis(tk)
        articles: list[ResearchArticle] = []
        scrape_status = "curated_only"

        if cached and not force_refresh and self._is_fresh(cached["scraped_at"]):
            cached_arts = [ResearchArticle.model_validate(a) for a in cached.get("articles", [])]
            if cached_arts or not self.live_enabled:
                articles = cached_arts
                scrape_status = str(cached.get("scrape_status") or "cached")
                return self._compose_thesis(scorecard, articles, scrape_status, cached["scraped_at"])

        if self.live_enabled:
            scraped: list[ResearchArticle] = []
            scraped.extend(_scrape_google_news_rss(tk, scorecard.name, limit=5))
            scraped.extend(_scrape_yahoo_rss(tk, limit=4))
            if len(scraped) < 4:
                scraped.extend(_scrape_yfinance_news(tk, limit=4))
            articles = _dedupe_articles(scraped, max_items=7)
            scrape_status = "live_scraped" if articles else "offline_fallback"
        else:
            scrape_status = "offline_fallback"

        now = utc_now_iso()
        if articles or not cached:
            self.db.set_cached_thesis(
                tk,
                {
                    "articles": [a.model_dump() for a in articles],
                    "scrape_status": scrape_status,
                },
                now,
            )
        elif cached:
            articles = [ResearchArticle.model_validate(a) for a in cached.get("articles", [])]
            scrape_status = str(cached.get("scrape_status") or "cached")
            now = cached["scraped_at"]

        return self._compose_thesis(scorecard, articles, scrape_status, now)

    def _compose_thesis(
        self,
        sc: StockScoreCard,
        articles: list[ResearchArticle],
        scrape_status: str,
        scraped_at: str,
    ) -> StockThesis:
        tk = sc.ticker.upper()
        prof = CURATED_THESIS_PROFILES.get(tk)

        # Build concise fundamental-backed thesis summary
        peg_txt = f"PEG {sc.computed_peg:.2f}x" if sc.computed_peg else "N/A PEG"
        fpe_txt = f"Fwd P/E {sc.forward_pe:.1f}x" if sc.forward_pe else "N/A P/E"
        theme = prof["theme"] if prof else f"{sc.sector} US Growth Compounder"

        if sc.fundamental_breakdown:
            stance = "EXIT / AVOID"
            summary = (
                f"{theme} — สัญญาณพื้นฐานอ่อนแอ ({'; '.join(sc.breakdown_reasons[:2])}) "
                f"ควรลดน้ำหนักหรือตัดขายเพื่อปกป้องเงินต้น"
            )
        elif sc.valuation_regime == "DEEP_GARP_VALUE":
            stance = "ACCUMULATE (GARP)"
            summary = (
                f"{theme} — โตแข็งแกร่ง (Rev {sc.revenue_growth_pct:+.1f}%, R40 {sc.rule_of_40:.0f}) "
                f"ในระดับราคาคุ้มค่า ({fpe_txt}, {peg_txt}, MoS {sc.margin_of_safety_pct:+.1f}%)"
            )
        elif sc.valuation_regime == "OVERHEATED":
            stance = "TRIM ON STRENGTH"
            summary = (
                f"{theme} — ธุรกิจเติบโตดีแต่ราคาตลาดตึงตัว ({fpe_txt}, {peg_txt}, "
                f"MoS {sc.margin_of_safety_pct:+.1f}%) เหมาะสำหรับทยอยแบ่งขายทำกำไรเมื่อเกินสัดส่วน"
            )
        else:
            stance = sc.action_signal.replace("_", " ")
            summary = (
                f"{theme} — Growth {sc.growth_score:.0f} / Value {sc.value_score:.0f} "
                f"({fpe_txt}, {peg_txt}, Fair Value ${sc.fair_value_usd:.2f})"
            )

        bull_points = list(prof["bull"]) if prof else []
        if not bull_points:
            bull_points.append(
                f"Revenue growing {sc.revenue_growth_pct:+.1f}% YoY with {sc.operating_margin_pct:.1f}% operating margin (Rule of 40: {sc.rule_of_40:.0f})."
            )
            bull_points.append(
                f"Capital efficiency ROE {sc.roe_pct:.1f}% and estimated owner-earnings fair value of ${sc.fair_value_usd:.2f}."
            )

        risk_points = list(prof["risk"]) if prof else []
        if not risk_points:
            if sc.margin_of_safety_pct < -10:
                risk_points.append(
                    f"Trading above conservative DCF fair value (MoS {sc.margin_of_safety_pct:.1f}%); multiple compression risk if growth slows."
                )
            else:
                risk_points.append(
                    f"Watch quarterly revenue deceleration and competitive margin pressure in {sc.sector}."
                )
            if sc.debt_to_equity is not None and sc.debt_to_equity > 1.2:
                risk_points.append(f"Elevated leverage (Debt/Equity {sc.debt_to_equity:.2f}x).")

        catalysts = list(prof["catalysts"]) if prof else [
            "Upcoming quarterly earnings & forward revenue guidance",
            "Margin trajectory and capital allocation updates",
        ]

        # If offline / no live RSS articles, provide direct curated outbound search links as readable entries
        final_articles = list(articles)
        if not final_articles:
            final_articles = [
                ResearchArticle(
                    title=f"{tk} Latest Investment Thesis & Analyst Ratings — Seeking Alpha",
                    publisher="Seeking Alpha",
                    published_at=scraped_at[:10],
                    url=f"https://seekingalpha.com/symbol/{tk}",
                    tag="THESIS",
                ),
                ResearchArticle(
                    title=f"{tk} Forward EPS Estimates & Valuation Multiples — Yahoo Finance",
                    publisher="Yahoo Finance",
                    published_at=scraped_at[:10],
                    url=f"https://finance.yahoo.com/quote/{tk}/analysis/",
                    tag="VALUATION",
                ),
                ResearchArticle(
                    title=f"{tk} Financial Statements, Revenue & FCF History — StockAnalysis",
                    publisher="StockAnalysis",
                    published_at=scraped_at[:10],
                    url=f"https://stockanalysis.com/stocks/{tk.lower()}/financials/",
                    tag="EARNINGS",
                ),
                ResearchArticle(
                    title=f"{tk} Official 10-K / 10-Q SEC EDGAR Filings",
                    publisher="SEC EDGAR",
                    published_at=scraped_at[:10],
                    url=f"https://www.sec.gov/edgar/search/#/q={quote_plus(tk)}&forms=10-K%2C10-Q",
                    tag="NEWS",
                ),
            ]

        return StockThesis(
            ticker=tk,
            name=sc.name,
            theme=theme,
            stance=stance,
            summary=summary,
            bull_points=bull_points,
            risk_points=risk_points,
            catalysts=catalysts,
            articles=final_articles,
            quick_links=build_quick_links(tk),
            scrape_status=scrape_status,
            scraped_at=scraped_at,
        )
