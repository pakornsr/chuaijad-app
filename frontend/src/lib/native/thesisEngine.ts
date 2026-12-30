import type {
  ResearchArticle,
  ResearchQuickLink,
  StockScoreCard,
  StockThesis,
} from "../types";

interface CuratedProfile {
  theme: string;
  bull: string[];
  risk: string[];
  catalysts: string[];
}

const CURATED_THESIS_PROFILES: Record<string, CuratedProfile> = {
  VST: {
    theme: "AI Data-Center Baseload & Nuclear Power Compounder",
    bull: [
      "Zero-carbon nuclear + gas generation fleet uniquely positioned for hyperscaler 24/7 AI power PPAs.",
      "Strong free-cash-flow generation funding aggressive share buybacks and capacity expansion.",
    ],
    risk: [
      "Power-market pricing cyclicality and merchant electricity volatility when forward curves soften.",
      "Elevated debt-to-equity from generation fleet acquisitions; watch interest coverage and concentration.",
    ],
    catalysts: ["Long-term hyperscaler nuclear PPA announcements", "PJM/ERCOT capacity auction pricing"],
  },
  MU: {
    theme: "AI High-Bandwidth Memory (HBM) Structural Supercycle",
    bull: [
      "HBM3E/HBM4 memory supply sold out across AI GPU clusters, lifting gross margins far above legacy DRAM cycles.",
      "Compelling forward earnings multiple relative to explosive data-center revenue and FCF surge.",
    ],
    risk: [
      "Memory remains historically cyclical — watch Samsung/SK Hynix HBM supply additions and inventory digestion.",
      "High volatility and peak-earnings multiple compression risk if AI capex decelerates.",
    ],
    catalysts: ["Next-gen HBM4 qualification ramps", "Quarterly gross margin & bit-shipment guidance"],
  },
  NVDA: {
    theme: "Full-Stack AI Compute Platform (CUDA + Networking + Rubin/Blackwell)",
    bull: [
      "Unmatched software moat (CUDA + NIM + NVLink) sustaining 70%+ gross margins across training and inference clusters.",
      "Trading at a steep valuation compression vs. historical multiples despite elite high-double-digit growth.",
    ],
    risk: [
      "Export control headlines and custom ASIC competition (Google TPU, Amazon Trainium, Broadcom XPUs).",
      "Customer concentration among top 5 cloud hyperscalers.",
    ],
    catalysts: ["Next-gen rack-scale GPU ramp", "Sovereign AI and enterprise inference adoption"],
  },
  META: {
    theme: "AI-Monetized Social Graph & High-Margin Ad Engine",
    bull: [
      "AI recommendation & Advantage+ ad targeting driving 20%+ revenue growth across 3.3B+ daily users.",
      "Reasonable ~21x forward P/E for 80%+ gross margins and massive operating leverage.",
    ],
    risk: [
      "Heavy multi-year AI infrastructure CapEx temporarily pressuring free cash flow conversion.",
      "Reality Labs operating losses and global digital-ad regulatory scrutiny.",
    ],
    catalysts: ["WhatsApp Business & Threads monetization", "AI agent commerce adoption"],
  },
  AMZN: {
    theme: "AWS AI Cloud Acceleration + Retail Margin Inflection",
    bull: [
      "AWS cloud growth re-accelerating on AI workload migration, paired with high-margin Prime advertising.",
      "Regionalized fulfillment robotics steadily expanding retail operating margins.",
    ],
    risk: [
      "Elevated multi-billion AI data-center CapEx compressing near-term FCF yield.",
      "Intense cloud price competition with Azure and Google Cloud.",
    ],
    catalysts: ["AWS Trainium/Bedrock revenue run-rate", "North America retail operating margin expansion"],
  },
  APP: {
    theme: "AXON AI Performance Advertising & E-Commerce Expansion",
    bull: [
      "AXON machine-learning ad engine delivering industry-leading 50%+ operating margins and Rule-of-40 > 90.",
      "Expanding beyond mobile gaming into high-TAM web e-commerce direct-response advertising.",
    ],
    risk: [
      "High beta and ad-tech platform policy changes from Apple/Google mobile ecosystems.",
      "Sustaining hyper-growth as e-commerce pilot cohorts scale against Meta and Google.",
    ],
    catalysts: ["Self-serve e-commerce ad platform rollout", "Software EBITDA margin expansion"],
  },
  LEU: {
    theme: "Sole U.S.-Licensed HALEU Nuclear Fuel Enricher",
    bull: [
      "Strategic U.S. domestic uranium enrichment & HALEU supplier backed by DOE nuclear-independence funding.",
      "Long-term SMR (Small Modular Reactor) fuel backlog aligned with AI nuclear power buildout.",
    ],
    risk: [
      "Lumpy, milestone-driven quarterly revenue and dependence on government appropriations/waivers.",
      "Execution and capex timeline risk in scaling Ohio centrifuge capacity; deep drawdown volatility.",
    ],
    catalysts: ["DOE HALEU task-order awards", "Commercial utility enrichment contract backlog"],
  },
  GOOGL: {
    theme: "Search + YouTube + Google Cloud AI Compounder at Value Multiple",
    bull: [
      "Google Cloud & Gemini enterprise momentum paired with resilient Search/YouTube monetization.",
      "Often trades at the lowest forward P/E among mega-cap AI hyperscalers with fortress net cash.",
    ],
    risk: [
      "DOJ antitrust remedies and generative-search competitive shifts.",
      "Heavy AI CapEx cycle weighing on short-term free cash flow.",
    ],
    catalysts: ["Google Cloud operating margin expansion", "AI Overviews commercial ad lift"],
  },
  MSFT: {
    theme: "Enterprise Cloud & AI Copilot Standard",
    bull: [
      "Deep enterprise lock-in across Azure, M365, and GitHub driving predictable 44%+ operating margins.",
      "Recurring subscription durability provides ballast inside a volatile US growth portfolio.",
    ],
    risk: [
      "Premium multiple requires sustained Azure AI acceleration to justify valuation.",
      "Rising depreciation expense from massive data-center CapEx.",
    ],
    catalysts: ["Azure AI contribution points", "Copilot enterprise seat renewal rates"],
  },
  TSM: {
    theme: "Global Foundry Monopoly for Leading-Edge AI Silicon",
    bull: [
      "Near-100% share of cutting-edge 3nm/2nm AI accelerators for NVIDIA, Apple, AMD, and Broadcom.",
      "Attractive GARP valuation (~15x–21x forward P/E) with strong 55%+ gross margins.",
    ],
    risk: [
      "Geopolitical risk across the Taiwan Strait and higher overseas fab startup costs.",
      "Semiconductor capex intensity during node transitions.",
    ],
    catalysts: ["2nm node ramp & CoWoS packaging capacity expansion", "Foundry pricing power"],
  },
  AVGO: {
    theme: "Custom AI XPUs + High-Margin Infrastructure Software",
    bull: [
      "Dominant custom AI accelerator (ASIC) partner for hyperscalers plus VMware recurring software cash flow.",
      "Best-in-class 40%+ FCF margin funding steady dividend growth.",
    ],
    risk: [
      "Elevated debt from VMware acquisition and reliance on a handful of hyperscaler ASIC programs.",
    ],
    catalysts: ["Next-gen custom XPU ramps", "Ethernet AI networking switch cycle"],
  },
  MELI: {
    theme: "Latin America E-Commerce & Mercado Pago Fintech Flywheel",
    bull: [
      "35%+ top-line compounding with expanding logistics moat and high-margin fintech credit/payments.",
      "Attractive FCF yield relative to structural multi-decade LatAm digital penetration.",
    ],
    risk: [
      "Macro/FX volatility in Argentina, Brazil, and Mexico plus fintech credit-loss cycles.",
    ],
    catalysts: ["Mercado Pago credit-card & deposit growth", "Fulfillment penetration gains"],
  },
};

export function buildQuickLinks(ticker: string): ResearchQuickLink[] {
  const tUp = ticker.toUpperCase();
  const tLo = ticker.toLowerCase();
  return [
    { label: "Seeking Alpha", url: `https://seekingalpha.com/symbol/${tUp}` },
    { label: "Yahoo Analysis", url: `https://finance.yahoo.com/quote/${tUp}/analysis/` },
    { label: "StockAnalysis", url: `https://stockanalysis.com/stocks/${tLo}/` },
    {
      label: "SEC Filings",
      url: `https://www.sec.gov/edgar/search/#/q=${encodeURIComponent(tUp)}&forms=10-K%2C10-Q`,
    },
  ];
}

export function composeThesis(
  sc: StockScoreCard,
  articles: ResearchArticle[],
  scrapeStatus: string,
  scrapedAt: string
): StockThesis {
  const tk = sc.ticker.toUpperCase();
  const prof = CURATED_THESIS_PROFILES[tk];
  const pegTxt = sc.computed_peg ? `PEG ${sc.computed_peg.toFixed(2)}x` : "N/A PEG";
  const fpeTxt = sc.forward_pe ? `Fwd P/E ${sc.forward_pe.toFixed(1)}x` : "N/A P/E";
  const theme = prof ? prof.theme : `${sc.sector} US Growth Compounder`;

  let stance: string;
  let summary: string;
  const revSign = sc.revenue_growth_pct >= 0 ? "+" : "";
  const mosSign = sc.margin_of_safety_pct >= 0 ? "+" : "";

  if (sc.fundamental_breakdown) {
    stance = "EXIT / AVOID";
    summary = `${theme} — สัญญาณพื้นฐานอ่อนแอ (${sc.breakdown_reasons
      .slice(0, 2)
      .join("; ")}) ควรลดน้ำหนักหรือตัดขายเพื่อปกป้องเงินต้น`;
  } else if (sc.valuation_regime === "DEEP_GARP_VALUE") {
    stance = "ACCUMULATE (GARP)";
    summary = `${theme} — โตแข็งแกร่ง (Rev ${revSign}${sc.revenue_growth_pct.toFixed(
      1
    )}%, R40 ${sc.rule_of_40.toFixed(0)}) ในระดับราคาคุ้มค่า (${fpeTxt}, ${pegTxt}, MoS ${mosSign}${sc.margin_of_safety_pct.toFixed(
      1
    )}%)`;
  } else if (sc.valuation_regime === "OVERHEATED") {
    stance = "TRIM ON STRENGTH";
    summary = `${theme} — ธุรกิจเติบโตดีแต่ราคาตลาดตึงตัว (${fpeTxt}, ${pegTxt}, MoS ${mosSign}${sc.margin_of_safety_pct.toFixed(
      1
    )}%) เหมาะสำหรับทยอยแบ่งขายทำกำไรเมื่อเกินสัดส่วน`;
  } else {
    stance = sc.action_signal.replaceAll("_", " ");
    summary = `${theme} — Growth ${sc.growth_score.toFixed(0)} / Value ${sc.value_score.toFixed(
      0
    )} (${fpeTxt}, ${pegTxt}, Fair Value $${sc.fair_value_usd.toFixed(2)})`;
  }

  const bullPoints = prof
    ? [...prof.bull]
    : [
        `Revenue growing ${revSign}${sc.revenue_growth_pct.toFixed(
          1
        )}% YoY with ${sc.operating_margin_pct.toFixed(1)}% operating margin (Rule of 40: ${sc.rule_of_40.toFixed(
          0
        )}).`,
        `Capital efficiency ROE ${sc.roe_pct.toFixed(
          1
        )}% and estimated owner-earnings fair value of $${sc.fair_value_usd.toFixed(2)}.`,
      ];

  const riskPoints = prof ? [...prof.risk] : [];
  if (riskPoints.length === 0) {
    if (sc.margin_of_safety_pct < -10) {
      riskPoints.push(
        `Trading above conservative DCF fair value (MoS ${sc.margin_of_safety_pct.toFixed(
          1
        )}%); multiple compression risk if growth slows.`
      );
    } else {
      riskPoints.push(
        `Watch quarterly revenue deceleration and competitive margin pressure in ${sc.sector}.`
      );
    }
    if (sc.debt_to_equity !== null && sc.debt_to_equity > 1.2) {
      riskPoints.push(`Elevated leverage (Debt/Equity ${sc.debt_to_equity.toFixed(2)}x).`);
    }
  }

  const catalysts = prof
    ? [...prof.catalysts]
    : [
        "Upcoming quarterly earnings & forward revenue guidance",
        "Margin trajectory and capital allocation updates",
      ];

  const finalArticles: ResearchArticle[] =
    articles.length > 0
      ? articles
      : [
          {
            title: `${tk} Latest Investment Thesis & Analyst Ratings — Seeking Alpha`,
            publisher: "Seeking Alpha",
            published_at: scrapedAt.slice(0, 10),
            url: `https://seekingalpha.com/symbol/${tk}`,
            tag: "THESIS",
          },
          {
            title: `${tk} Forward EPS Estimates & Valuation Multiples — Yahoo Finance`,
            publisher: "Yahoo Finance",
            published_at: scrapedAt.slice(0, 10),
            url: `https://finance.yahoo.com/quote/${tk}/analysis/`,
            tag: "VALUATION",
          },
          {
            title: `${tk} Financial Statements, Revenue & FCF History — StockAnalysis`,
            publisher: "StockAnalysis",
            published_at: scrapedAt.slice(0, 10),
            url: `https://stockanalysis.com/stocks/${tk.toLowerCase()}/financials/`,
            tag: "EARNINGS",
          },
          {
            title: `${tk} Official 10-K / 10-Q SEC EDGAR Filings`,
            publisher: "SEC EDGAR",
            published_at: scrapedAt.slice(0, 10),
            url: `https://www.sec.gov/edgar/search/#/q=${encodeURIComponent(tk)}&forms=10-K%2C10-Q`,
            tag: "NEWS",
          },
        ];

  return {
    ticker: tk,
    name: sc.name,
    theme,
    stance,
    summary,
    bull_points: bullPoints,
    risk_points: riskPoints,
    catalysts,
    articles: finalArticles,
    quick_links: buildQuickLinks(tk),
    scrape_status: scrapeStatus,
    scraped_at: scrapedAt,
  };
}
