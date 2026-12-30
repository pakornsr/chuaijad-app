import type {
  ImportPreviewResult,
  ParsedImportRow,
  TransactionRecord,
} from "../types";
import { DEFAULT_USD_THB_RATE, OFFLINE_FUNDAMENTALS } from "./seedUniverse";

const NOISE_WORDS = new Set([
  "USD", "THB", "BUY", "SELL", "SEL", "DATE", "TIME", "TOTAL", "NET", "FEE", "VAT",
  "SEC", "TAF", "CAT", "ADR", "ORF", "OCC", "BOT", "SET", "MAI", "WHT", "KKP", "DIME",
  "FCD", "FX", "RATE", "PAGE", "QTY", "PRICE", "STOCK", "SHARE", "SHARES", "ORDER",
  "TRADE", "CASH", "TAX", "REF", "NO", "JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL",
  "AUG", "SEP", "OCT", "NOV", "DEC", "US", "USA", "ETF", "NYSE", "NASDAQ", "AMOUNT",
  "VALUE", "COST", "AVG",
]);

const KNOWN_US_TICKERS = new Set([
  ...Object.keys(OFFLINE_FUNDAMENTALS),
  "AAPL", "TSLA", "PLTR", "SHOP", "ARM", "APP", "SPOT", "ABNB", "SNOW", "DDOG",
  "NET", "ZS", "MDB", "TTD", "COIN", "HOOD", "SOFI", "NU", "RKLB", "ASTS",
  "HIMS", "ELF", "CELH", "ONON", "CAVA", "CMG", "NKE", "SBUX", "DIS", "PYPL",
  "SQ", "XYZ", "ADBE", "CRM", "ORCL", "IBM", "QCOM", "MU", "MRVL", "SMCI",
  "KLAC", "LRCX", "AMAT", "TXN", "INTC", "JPM", "BAC", "GS", "BRK.B", "BLK",
  "UNH", "NVO", "JNJ", "ABBV", "TMO", "VRT", "GEV", "CEG", "VST", "ETN",
  "VOO", "VTI", "QQQM", "SCHD", "VUG", "VTV", "SOXX", "SMH", "IVV", "VXUS",
  "GLD", "IAU", "TLT", "SGOV", "IBIT", "MSTR",
]);

const PASTE_STOPWORDS = new Set([
  ...NOISE_WORDS,
  "STOCKS", "PORTFOLIO", "PROFIT", "LOSS", "GAIN", "RETURN", "TODAY", "MARKET",
  "OPEN", "CLOSE", "ORDERS", "HISTORY", "TRADES", "ETFS", "MY", "ALL", "NEW",
  "EDIT", "SORT", "VIEW", "MORE", "UNIT", "UNITS", "HOLD", "HOLDINGS",
  "AM", "PM", "GMT", "ICT", "BKK", "SET",
]);

function round(v: number, d = 2): number {
  const f = Math.pow(10, d);
  return Math.round((v + Number.EPSILON) * f) / f;
}

function toFloat(raw: string | undefined | null, def = 0): number {
  if (!raw) return def;
  const cleaned = String(raw).trim().replace(/[,฿$\s]/g, "");
  if (!cleaned) return def;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : def;
}

function cleanNum(raw: string): number | null {
  const cleaned = raw.trim().replace(/[,฿$\s]/g, "");
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export function normalizeDate(raw: string): string {
  const s = (raw || "").trim();
  if (!s) return todayIso();

  let m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(s);
  if (m) {
    let yr = Number(m[1]);
    if (yr > 2400) yr -= 543;
    return `${String(yr).padStart(4, "0")}-${String(Number(m[2])).padStart(2, "0")}-${String(
      Number(m[3])
    ).padStart(2, "0")}`;
  }

  m = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/.exec(s);
  if (m) {
    let yr = Number(m[3]);
    if (yr > 2400) yr -= 543;
    return `${String(yr).padStart(4, "0")}-${String(Number(m[2])).padStart(2, "0")}-${String(
      Number(m[1])
    ).padStart(2, "0")}`;
  }

  return todayIso();
}

export function dedupeImportRows(rows: ParsedImportRow[]): ParsedImportRow[] {
  const seen = new Set<string>();
  const out: ParsedImportRow[] = [];
  for (const r of rows) {
    const key = r.ref_id
      ? r.ref_id
      : `${r.date}|${r.ticker}|${r.action}|${r.shares.toFixed(6)}|${r.price_usd.toFixed(4)}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(r);
    }
  }
  return out;
}

export function parseStatementLine(
  line: string,
  defaultFx: number,
  filename: string
): ParsedImportRow | null {
  const clean = line.replace(/\s+/g, " ").trim();
  if (!clean || clean.length < 10) return null;

  const actMatch = /\b(BUY|SELL|ซื้อ|ขาย)\b/i.exec(clean);
  if (!actMatch) return null;

  const rawAct = actMatch[1].toUpperCase();
  const action: "BUY" | "SELL" = rawAct === "SELL" || rawAct === "ขาย" ? "SELL" : "BUY";

  const dateMatch = /(\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{4})/.exec(clean);
  const txDate = dateMatch ? normalizeDate(dateMatch[1]) : todayIso();

  const afterAct = clean.slice(actMatch.index + actMatch[0].length);
  let ticker = "";
  for (const m of afterAct.matchAll(/\b([A-Z]{1,5})\b/g)) {
    if (!NOISE_WORDS.has(m[1])) {
      ticker = m[1];
      break;
    }
  }
  if (!ticker) {
    for (const m of clean.matchAll(/\b([A-Z]{1,5})\b/g)) {
      if (!NOISE_WORDS.has(m[1])) {
        ticker = m[1];
        break;
      }
    }
  }
  if (!ticker) return null;

  const pos = clean.indexOf(ticker);
  let numSegment = pos >= 0 ? clean.slice(pos + ticker.length) : afterAct;
  numSegment = numSegment.replace(/\d{1,4}[-/]\d{1,2}[-/]\d{1,4}/g, " ");
  const nums = Array.from(numSegment.matchAll(/[$฿]?\d[\d,]*(?:\.\d+)?/g))
    .map((m) => toFloat(m[0], 0))
    .filter((n) => n > 0);

  if (nums.length < 2) return null;

  let shares = nums[0];
  let priceUsd = nums[1];
  let amountUsd = nums.length >= 3 ? nums[2] : round(shares * priceUsd, 2);
  const feeUsd = nums.length >= 4 && nums[3] < amountUsd * 0.05 ? nums[3] : 0.0;

  if (nums.length >= 3 && Math.abs(shares * priceUsd - amountUsd) > Math.max(5, amountUsd * 0.15)) {
    if (Math.abs(nums[2] * nums[1] - nums[0]) <= Math.max(5, nums[0] * 0.15)) {
      amountUsd = nums[0];
      priceUsd = nums[1];
      shares = nums[2];
    }
  }

  const fxMatch = /(?:FX|RATE|THB\/USD)[^\d]*(\d{2}\.\d{1,4})/i.exec(clean);
  const fxRate = fxMatch ? Number(fxMatch[1]) : defaultFx;

  return {
    date: txDate,
    ticker,
    action,
    shares: round(shares, 6),
    price_usd: round(priceUsd, 4),
    amount_usd: round(amountUsd, 2),
    amount_thb: round(amountUsd * fxRate, 2),
    fx_rate: round(fxRate, 4),
    fee_usd: round(feeUsd, 4),
    notes: `Parsed from Dime! PDF (${filename})`,
  };
}

const MONTH_MAP: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

const THAI_MONTH_MAP: Record<string, number> = {
  "มกราคม": 1, "ม.ค.": 1, "ม.ค": 1,
  "กุมภาพันธ์": 2, "ก.พ.": 2, "ก.พ": 2,
  "มีนาคม": 3, "มี.ค.": 3, "มี.ค": 3,
  "เมษายน": 4, "เม.ย.": 4, "เม.ย": 4,
  "พฤษภาคม": 5, "พ.ค.": 5, "พ.ค": 5,
  "มิถุนายน": 6, "มิ.ย.": 6, "มิ.ย": 6,
  "กรกฎาคม": 7, "ก.ค.": 7, "ก.ค": 7,
  "สิงหาคม": 8, "ส.ค.": 8, "ส.ค": 8,
  "กันยายน": 9, "ก.ย.": 9, "ก.ย": 9,
  "ตุลาคม": 10, "ต.ค.": 10, "ต.ค": 10,
  "พฤศจิกายน": 11, "พ.ย.": 11, "พ.ย": 11,
  "ธันวาคม": 12, "ธ.ค.": 12, "ธ.ค": 12,
};

function lastDayOfMonthIso(year: number, month: number): string {
  const dt = new Date(Date.UTC(year, month, 0));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(
    dt.getUTCDate()
  ).padStart(2, "0")}`;
}

function detectStatementDate(text: string, filename = "", fallbackDate?: string): string {
  // 1. "As of 30 November 2026" or "As of 30 Nov 2026"
  const m1 = /(?:As of|Statement Date|Date)\s*:?\s*(\d{1,2})\s+([A-Za-z]+)\.?\s+(\d{4})/i.exec(text);
  if (m1) {
    const mo = MONTH_MAP[m1[2].toLowerCase()];
    if (mo) {
      let yr = Number(m1[3]);
      if (yr > 2400) yr -= 543;
      return `${String(yr).padStart(4, "0")}-${String(mo).padStart(2, "0")}-${String(
        Number(m1[1])
      ).padStart(2, "0")}`;
    }
  }
  // 2. "As of November 30, 2026" or "As of Nov 30, 2026"
  const m2 = /(?:As of|Statement Date|Date)\s*:?\s*([A-Za-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})/i.exec(text);
  if (m2) {
    const mo = MONTH_MAP[m2[1].toLowerCase()];
    if (mo) {
      let yr = Number(m2[3]);
      if (yr > 2400) yr -= 543;
      return `${String(yr).padStart(4, "0")}-${String(mo).padStart(2, "0")}-${String(
        Number(m2[2])
      ).padStart(2, "0")}`;
    }
  }
  // 3. "As of 30/11/2026" or "Statement Date: 30-11-2026"
  const m3 = /(?:As of|Statement Date)\s*:?\s*(\d{1,2}[-/]\d{1,2}[-/]\d{4})/i.exec(text);
  if (m3) {
    return normalizeDate(m3[1]);
  }
  // 4. Thai date: "ณ วันที่ 31 ธันวาคม 2568" or "31 ธ.ค. 2568"
  const head = text.slice(0, 1500);
  const mThai = /(\d{1,2})\s+(มกราคม|กุมภาพันธ์|มีนาคม|เมษายน|พฤษภาคม|มิถุนายน|กรกฎาคม|สิงหาคม|กันยายน|ตุลาคม|พฤศจิกายน|ธันวาคม|ม\.ค\.?|ก\.พ\.?|มี\.ค\.?|เม\.ย\.?|พ\.ค\.?|มิ\.ย\.?|ก\.ค\.?|ส\.ค\.?|ก\.ย\.?|ต\.ค\.?|พ\.ย\.?|ธ\.ค\.?)\s+(\d{4})/.exec(head);
  if (mThai) {
    const mo = THAI_MONTH_MAP[mThai[2]];
    if (mo) {
      let yr = Number(mThai[3]);
      if (yr > 2400) yr -= 543;
      return `${String(yr).padStart(4, "0")}-${String(mo).padStart(2, "0")}-${String(
        Number(mThai[1])
      ).padStart(2, "0")}`;
    }
  }
  // 5. Filename YYYYMM (e.g. Dime_monthly_statement_202512.pdf -> 2025-12-31)
  const mFn = /(20\d{2})[_-]?([01]\d)(?!\d)/.exec(filename);
  if (mFn) {
    const yr = Number(mFn[1]);
    const mo = Number(mFn[2]);
    if (mo >= 1 && mo <= 12) {
      return lastDayOfMonthIso(yr, mo);
    }
  }
  if (fallbackDate && /^\d{4}-\d{2}-\d{2}$/.test(fallbackDate)) {
    return fallbackDate;
  }
  return todayIso();
}

function normalizePdfRowSpacing(raw: string): string {
  return raw
    .replace(/\u00A0/g, " ")
    .replace(/\u2212/g, "-")
    .replace(/(\d)(USD|BUY|SELL|SEL)(?=\b|\d|[A-Z])/gi, "$1 $2")
    .replace(/(USD)(\d)/gi, "$1 $2")
    .replace(/\b(BUY|SELL|SEL)([A-Z]{1,5}\b)/g, "$1 $2")
    .replace(/(\b[A-Z]{1,5})(\d[\d,]*\.\d+)/g, "$1 $2")
    .replace(/(\d{1,2}[/-]\d{1,2}[/-]\d{4})(?=\S)/g, "$1 ")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseDimePdfText(
  fullText: string,
  filename = "dime_statement.pdf",
  defaultFx = DEFAULT_USD_THB_RATE,
  opts?: { fallbackDate?: string; allowLooseFallback?: boolean }
): ImportPreviewResult {
  const warnings: string[] = [];
  const rows: ParsedImportRow[] = [];
  const allowLooseFallback = opts?.allowLooseFallback ?? true;

  const normalizedText = fullText.replace(/\u00A0/g, " ").replace(/\u2212/g, "-");

  // Strict US-Offshore gate: KKP/Dime! sends separate PDFs for Thai stocks (SET/THB) & Mutual Funds.
  // Never import THB-only Thai equity (e.g. AOT, PTT, KBANK) as USD US stocks!
  const isOffshoreByFilename = /(?:offshore|dimeos|us[_-]?stock|foreign)/i.test(filename);
  const hasUsdMarker =
    isOffshoreByFilename ||
    /(?<![A-Z])USD(?![A-Z])|Offshore|Foreign\s+Securit|US\s+Stock|US\s+Equit|NASDAQ|NYSE|THB\/USD|1\s*USD\s*=|หลักทรัพย์ต่างประเทศ|หุ้นอเมริกา|หุ้นสหรัฐ/i.test(
      normalizedText
    );
  const isThaiOnlyDoc =
    !hasUsdMarker ||
    (!isOffshoreByFilename &&
      /\b(SET|MAI)\b|ตลาดหลักทรัพย์แห่งประเทศไทย|กองทุนรวม|Mutual\s+Fund|Unit\s+Trust|หุ้นไทย/i.test(
        normalizedText
      ) &&
      !/(?<![A-Z])USD(?![A-Z])|Offshore|Foreign\s+Securit|หลักทรัพย์ต่างประเทศ|หุ้นสหรัฐ|หุ้นอเมริกา/i.test(
        normalizedText
      ));

  if (isThaiOnlyDoc) {
    return {
      filename,
      format_detected: "non_us_skipped",
      rows: [],
      warnings: [],
      raw_text_sample: "",
    };
  }

  let docFx = defaultFx;
  const mFx2 = /THB\/USD\s*=\s*(\d{2}\.\d{2,4})/i.exec(normalizedText);
  const mFx1 = /1\s*USD\s*=\s*(\d{2}\.\d{2,4})\s*THB/i.exec(normalizedText);
  if (mFx2) docFx = Number(mFx2[1]);
  else if (mFx1) docFx = Number(mFx1[1]);

  const docDate = detectStatementDate(normalizedText, filename, opts?.fallbackDate);
  const lines = normalizedText.split(/\r?\n/);

  // 1. Official KKP Dime! Monthly Statement holdings rows (US Offshore USD section ONLY):
  // e.g. "AMZN 5.00% 2.0000000 200.00 220.00 + 10.00% + 40.00 440.00"
  const stmtRe =
    /^([A-Z]{1,6}(?:[.-][A-Z])?)\s+(\d+(?:\.\d+)?)%\s+\$?([\d,]+(?:\.\d+)?)\s+\$?([\d,]+(?:\.\d+)?)\s+\$?([\d,]+(?:\.\d+)?)\s+(?:[+-]?\s*[\d,.]+%|\([\d,.]+%\)|N\/A|-)\s+(?:[+-]?\s*\$?[\d,.]+|\(\$?[\d,.]+\)|N\/A|-)\s+\$?([\d,]+(?:\.\d+)?)(?:\s+USD)?$/;
  let inNonUsSection = false;
  for (const line of lines) {
    const s = line.replace(/\s+/g, " ").trim();
    // Only enter non-US section on explicit Thai/Mutual Fund section titles (NOT generic "(THB)" FX/summary lines!)
    if (
      /^(?:Thai\s+(?:Stock|Equit|Securit)|Domestic\s+Equit|Mutual\s+Fund|Unit\s+Trust|Fixed\s+Income|Debenture|หุ้นไทย|กองทุนรวม|ตราสารหนี้)/i.test(
        s
      ) &&
      !/Offshore|Foreign|US\s+Stock|หลักทรัพย์ต่างประเทศ|หุ้นสหรัฐ|หุ้นอเมริกา/i.test(s)
    ) {
      inNonUsSection = true;
      continue;
    }
    if (
      /Offshore|Foreign\s+Securit|US\s+(?:Stock|Equit)|หลักทรัพย์ต่างประเทศ|หุ้นสหรัฐ|หุ้นอเมริกา/i.test(
        s
      )
    ) {
      inNonUsSection = false;
    }
    if (inNonUsSection) continue;

    const m = stmtRe.exec(s);
    if (m) {
      const tk = m[1].replace("-", ".");
      if (NOISE_WORDS.has(tk)) continue;
      const shares = toFloat(m[3]);
      const avgCost = toFloat(m[4]);
      const mktVal = toFloat(m[6]);
      if (shares > 0 && avgCost > 0) {
        rows.push({
          date: docDate,
          ticker: tk,
          action: "HOLDING",
          shares: round(shares, 7),
          price_usd: round(avgCost, 4),
          amount_usd: round(shares * avgCost, 2),
          amount_thb: round(shares * avgCost * docFx, 2),
          fx_rate: round(docFx, 4),
          fee_usd: 0,
          notes: `KKP Dime! Monthly Statement (${docDate}, Mkt $${mktVal.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })})`,
          ref_id: `STMT|${docDate}|${tk}`,
        });
      }
    }
  }

  // 1b. Cumulative US dividends from official KKP Dime! Monthly Statement:
  // e.g. "( ไม่รวมเงินปันผลตั้งแต่ลงทุน 25.19 USD ≈ 849.72 THB )"
  if (rows.length > 0) {
    const divMatch =
      /(?:เงินปันผลตั้งแต่ลงทุน|Cumulative\s+Dividends?|Dividends?\s+since\s+inception)[^\d$]*\$?([\d,]+(?:\.\d+)?)\s*USD(?:\s*[≈=~]\s*฿?([\d,]+(?:\.\d+)?)\s*THB)?/i.exec(
        normalizedText
      );
    if (divMatch) {
      const divUsd = toFloat(divMatch[1]);
      const divThb = divMatch[2] ? toFloat(divMatch[2]) : round(divUsd * docFx, 2);
      if (divUsd > 0) {
        rows.push({
          date: docDate,
          ticker: "DIVIDENDS",
          action: "DIVIDEND",
          shares: 0,
          price_usd: 0,
          amount_usd: round(divUsd, 2),
          amount_thb: round(divThb > 0 ? divThb : divUsd * docFx, 2),
          fx_rate: round(docFx, 4),
          fee_usd: 0,
          notes: `Cumulative US dividends since inception (KKP Dime! Statement ${docDate})`,
          ref_id: `STMT_DIV|${docDate}`,
        });
      }
    }
  }

  // 2. Official KKP Dime! Offshore Confirmation Note rows:
  // Handles BOTH:
  //   a) Single-line rows (pdfplumber): "553639 17/12/2026 BUY NVDA 3.3599690 130.65 USD 438.98 0.00 0.00 438.98"
  //   b) Split-ticker rows (Android PDFBox): JasperReports shifts the ticker cell ~3pt higher than the data row,
  //      emitting "NVDA" (or "NVDA 05.19" with wrapped trailing digits) on the adjacent line and
  //      "553639 18/12/2026 BUY 3.3599690 130.65 USD 438.98 0.00 0.00 438.98" on the data line!
  const datePat = "(?:\\d{1,2}[/-]\\d{1,2}[/-]\\d{4}|\\d{4}[/-]\\d{1,2}[/-]\\d{1,2})";
  const confFlexRe = new RegExp(
    `(?:(?:^|\\s)(?:Order\\s*#?\\s*)?([A-Z0-9-]{4,14})\\s+)?` +
      `(${datePat})(?:\\s+${datePat})?\\s+` +
      `(BUY|SEL|SELL)\\s+` +
      `([A-Z]{1,6}(?:[.-][A-Z])?)(?:\\s+(?:US|USA|NASDAQ|NYSE|ARCA|AMEX))?\\s+` +
      `\\$?([\\d,]+(?:\\.\\d+)?)\\s+` +
      `\\$?([\\d,]+(?:\\.\\d+)?)\\s+` +
      `(?:USD\\s+)?` +
      `\\$?([\\d,]+(?:\\.\\d+)?)` +
      `(?:\\s+\\$?([\\d,]+(?:\\.\\d+)?))?` +
      `(?:\\s+\\$?([\\d,]+(?:\\.\\d+)?))?`,
    "gi"
  );
  const confTickerFirstRe = new RegExp(
    `(?:(?:^|\\s)([A-Z0-9-]{4,14})\\s+)?` +
      `([A-Z]{1,6}(?:[.-][A-Z])?)\\s+` +
      `(BUY|SEL|SELL)\\s+` +
      `(${datePat})(?:\\s+${datePat})?\\s+` +
      `\\$?([\\d,]+(?:\\.\\d+)?)\\s+` +
      `\\$?([\\d,]+(?:\\.\\d+)?)\\s+` +
      `(?:USD\\s+)?` +
      `\\$?([\\d,]+(?:\\.\\d+)?)` +
      `(?:\\s+\\$?([\\d,]+(?:\\.\\d+)?))?`,
    "gi"
  );
  const confNoTickerRe =
    /^(\S+)\s+(\d{1,2}[/-]\d{1,2}[/-]\d{4}|\d{4}[/-]\d{1,2}[/-]\d{1,2})\s+(BUY|SEL|SELL)\s+\$?([\d,]+(?:\.\d+)?)\s+\$?([\d,]+(?:\.\d+)?)\s+USD\s+\$?([\d,]+(?:\.\d+)?)(?:\s+\$?([\d,]+(?:\.\d+)?))?(?:\s+\$?([\d,]+(?:\.\d+)?))?/i;

  const isConfirmationDoc =
    isOffshoreByFilename ||
    /confirmation\s*note|contract\s*note|ใบยืนยันการซื้อขาย|trade\s*confirmation/i.test(
      normalizedText
    );

  const nonEmptyLines = lines.map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);

  // Detect exact Trade Date from confirmation header "DD/MM/YYYY DD/MM/YYYY" (Trade Date + Settlement/Doc Date)
  let docTradeDate = "";
  const pairDateRe = /\b(\d{1,2}[/-]\d{1,2}[/-]\d{4})\s+(\d{1,2}[/-]\d{1,2}[/-]\d{4})\b/;
  for (const ln of nonEmptyLines.slice(0, 15)) {
    const dm = pairDateRe.exec(ln);
    if (dm) {
      const d1 = normalizeDate(dm[1]);
      const d2 = normalizeDate(dm[2]);
      const diffDays = (Date.parse(d2) - Date.parse(d1)) / 86400000;
      if (diffDays >= 0 && diffDays <= 7) {
        docTradeDate = d1;
        break;
      }
    }
  }

  const resolveTradeDate = (rowDateIso: string): string => {
    if (!docTradeDate) return rowDateIso;
    const diffDays = (Date.parse(rowDateIso) - Date.parse(docTradeDate)) / 86400000;
    return diffDays >= 0 && diffDays <= 7 ? docTradeDate : rowDateIso;
  };

  const extractAdjacentTicker = (ln: string): string => {
    const clean = ln.replace(/\s+/g, " ").trim();
    if (!clean || clean.length > 32) return "";
    // Must not contain Thai or lowercase prose
    if (/[\u0E00-\u0E7Fa-z]/.test(clean)) return "";
    // Match standalone ticker or ticker followed by wrapped right-column digits (e.g. "NVDA", "NVDA 05.19", "MU 0", "AAPL 1.80", "VST .57")
    const m = /^([A-Z]{1,6}(?:[.-][A-Z])?)(?:\s+(?:US|USA|[.,\d]+))?$/.exec(clean);
    if (!m) return "";
    const cand = m[1].replace("-", ".");
    if (NOISE_WORDS.has(cand)) return "";
    return cand;
  };

  const tryExtractConfMatches = (
    textChunk: string,
    sourceTag: string,
    requireMathCheck: boolean
  ) => {
    const cleanChunk = normalizePdfRowSpacing(textChunk);
    const seenLocal = new Set<string>();

    const pushCandidate = (
      refRaw: string | undefined,
      dateRaw: string,
      actRaw: string,
      tkRaw: string,
      shRaw: string,
      pxRaw: string,
      grossRaw: string,
      fee1Raw?: string,
      fee2Raw?: string
    ) => {
      const tk = tkRaw.toUpperCase().replace("-", ".");
      if (!tk || NOISE_WORDS.has(tk)) return;
      const shares = toFloat(shRaw);
      const unitPx = toFloat(pxRaw);
      const grossUsd = toFloat(grossRaw);
      if (shares <= 0 || unitPx <= 0 || grossUsd <= 0) return;
      const expected = shares * unitPx;
      const tol = Math.max(2.0, grossUsd * 0.05);
      if (requireMathCheck && Math.abs(expected - grossUsd) > tol) return;
      if (Math.abs(expected - grossUsd) > Math.max(5.0, grossUsd * 0.12)) return;

      const f1 = toFloat(fee1Raw, 0);
      const f2 = toFloat(fee2Raw, 0);
      let feeUsd = 0;
      if (f1 >= 0 && f1 <= Math.max(15, grossUsd * 0.05)) {
        feeUsd += f1;
        if (f2 >= 0 && f2 <= Math.max(5, grossUsd * 0.02)) {
          feeUsd += f2;
        }
      }

      const txDate = resolveTradeDate(normalizeDate(dateRaw));
      const act: "BUY" | "SELL" = actRaw.toUpperCase().startsWith("SEL") ? "SELL" : "BUY";
      const refNo = refRaw && !/^(?:USD|THB|BUY|SELL|SEL|DATE|NO|REF)$/i.test(refRaw) ? refRaw : "";
      const dedupeKey = `${txDate}|${act}|${tk}|${round(shares, 6).toFixed(6)}|${round(unitPx, 2).toFixed(2)}`;
      if (seenLocal.has(dedupeKey)) return;
      seenLocal.add(dedupeKey);

      rows.push({
        date: txDate,
        ticker: tk,
        action: act,
        shares: round(shares, 7),
        price_usd: round(unitPx, 4),
        amount_usd: round(grossUsd, 2),
        amount_thb: round(grossUsd * docFx, 2),
        fx_rate: round(docFx, 4),
        fee_usd: round(feeUsd, 4),
        notes: refNo
          ? `KKP Dime! Confirmation #${refNo} (${filename})`
          : `KKP Dime! Confirmation Note (${filename}${sourceTag})`,
        ref_id: refNo
          ? `CONF|${refNo}|${txDate}|${act}|${tk}|${round(shares, 6).toFixed(6)}`
          : `CONF|${filename}|${txDate}|${act}|${tk}|${round(shares, 6).toFixed(6)}`,
      });
    };

    confFlexRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = confFlexRe.exec(cleanChunk)) !== null) {
      pushCandidate(m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8], m[9]);
    }
    if (rows.length === 0) {
      confTickerFirstRe.lastIndex = 0;
      while ((m = confTickerFirstRe.exec(cleanChunk)) !== null) {
        pushCandidate(m[1], m[4], m[3], m[2], m[5], m[6], m[7], m[8]);
      }
    }
  };

  if (rows.length === 0) {
    // Pass 2a: Line-by-line scan (handles normal single-line pdfplumber rows with inline ticker)
    for (let i = 0; i < nonEmptyLines.length; i++) {
      tryExtractConfMatches(nonEmptyLines[i], "", false);
    }

    // Pass 2b: Android PDFBox split-ticker KKP Offshore Confirmation Note rows!
    // Data line has "<OrderNo> <Date> <BUY|SEL> <Shares> <Price> USD <Gross> <Fee> <WHT> ...",
    // while Ticker ("NVDA", "NVDA 05.19", "MU 0", "MRVL") sits on the adjacent line.
    if (rows.length === 0) {
      const usedTickerLines = new Set<number>();
      for (let i = 0; i < nonEmptyLines.length; i++) {
        const cleanLn = normalizePdfRowSpacing(nonEmptyLines[i]);
        const mn = confNoTickerRe.exec(cleanLn);
        if (!mn) continue;

        const shares = toFloat(mn[4]);
        const unitPx = toFloat(mn[5]);
        const grossUsd = toFloat(mn[6]);
        if (shares <= 0 || unitPx <= 0 || grossUsd <= 0) continue;
        if (Math.abs(shares * unitPx - grossUsd) > Math.max(5.0, grossUsd * 0.1)) continue;

        // Search adjacent lines in exact PDFBox priority: i-1 (above), i+1 (below), i-2, i+2
        let foundTicker = "";
        for (const offset of [-1, 1, -2, 2, -3, 3]) {
          const j = i + offset;
          if (j < 0 || j >= nonEmptyLines.length || usedTickerLines.has(j)) continue;
          const tk = extractAdjacentTicker(nonEmptyLines[j]);
          if (tk) {
            foundTicker = tk;
            usedTickerLines.add(j);
            break;
          }
        }
        if (!foundTicker) continue;

        const refNo = mn[1];
        const txDate = resolveTradeDate(normalizeDate(mn[2]));
        const act: "BUY" | "SELL" = mn[3].toUpperCase().startsWith("SEL") ? "SELL" : "BUY";
        const f1 = toFloat(mn[7], 0);
        const f2 = toFloat(mn[8], 0);
        let feeUsd = 0;
        if (f1 >= 0 && f1 <= Math.max(15, grossUsd * 0.05)) {
          feeUsd += f1;
          if (f2 >= 0 && f2 <= Math.max(5, grossUsd * 0.02)) feeUsd += f2;
        }

        rows.push({
          date: txDate,
          ticker: foundTicker,
          action: act,
          shares: round(shares, 7),
          price_usd: round(unitPx, 4),
          amount_usd: round(grossUsd, 2),
          amount_thb: round(grossUsd * docFx, 2),
          fx_rate: round(docFx, 4),
          fee_usd: round(feeUsd, 4),
          notes: `KKP Dime! Confirmation #${refNo} (${filename})`,
          ref_id: `CONF|${refNo}|${txDate}|${act}|${foundTicker}|${round(shares, 6).toFixed(6)}`,
        });
      }
    }

    // Pass 2c: Multi-line sliding window fallback for any other wrapped confirmation formats
    if (rows.length === 0 && isConfirmationDoc) {
      for (let i = 0; i < nonEmptyLines.length; i++) {
        const win2 = nonEmptyLines.slice(i, i + 2).join(" ");
        tryExtractConfMatches(win2, " w2", true);
        if (i + 2 < nonEmptyLines.length) {
          const win3 = nonEmptyLines.slice(i, i + 3).join(" ");
          tryExtractConfMatches(win3, " w3", true);
        }
      }
    }

    // Refine historical FX rate on confirmation notes directly from "รวมมูลค่าซื้อ/ขาย (THB)"
    if (rows.length > 0 && !mFx2 && !mFx1) {
      const mBuyThb = /รวมมูลค่าซื้อ\s*\(THB\)\s*([\d,]+\.\d+)/i.exec(normalizedText);
      const mSellThb = /รวมมูลค่าขาย\s*\(THB\)\s*([\d,]+\.\d+)/i.exec(normalizedText);
      const buyThb = mBuyThb ? toFloat(mBuyThb[1]) : 0;
      const sellThb = mSellThb ? toFloat(mSellThb[1]) : 0;
      const buyNetUsd = rows
        .filter((r) => r.action === "BUY")
        .reduce((s, r) => s + r.amount_usd + r.fee_usd, 0);
      const sellNetUsd = rows
        .filter((r) => r.action === "SELL")
        .reduce((s, r) => s + Math.max(0, r.amount_usd - r.fee_usd), 0);
      let inferredFx = 0;
      if (buyThb > 0 && buyNetUsd > 0) inferredFx = buyThb / buyNetUsd;
      else if (sellThb > 0 && sellNetUsd > 0) inferredFx = sellThb / sellNetUsd;
      if (inferredFx >= 25 && inferredFx <= 45) {
        for (const r of rows) {
          r.fx_rate = round(inferredFx, 4);
          r.amount_thb = round(r.amount_usd * inferredFx, 2);
        }
      }
    }
  }

  // 3. Generic line parser fallback (only when allowed & line is USD, never THB/SET!)
  if (rows.length === 0 && allowLooseFallback) {
    for (const line of lines) {
      if (/\b(THB|SET|MAI|NVDR)\b/i.test(line) && !/\bUSD\b/i.test(line)) continue;
      const parsed = parseStatementLine(line, docFx, filename);
      if (parsed) rows.push(parsed);
    }
  }

  const deduped = dedupeImportRows(rows);
  if (deduped.length === 0) {
    warnings.push(
      "ไม่พบรายการซื้อขายหุ้น US ในไฟล์ PDF นี้ กรุณาตรวจสอบข้อความตัวอย่างหรือใช้ Smart Paste"
    );
  }

  return {
    filename,
    format_detected: "dime_pdf",
    rows: deduped,
    warnings,
    raw_text_sample: fullText.slice(0, 1000),
  };
}

function splitCsvLine(line: string): string[] {
  const result: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      result.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  result.push(cur.trim());
  return result;
}

export function parseCsvText(
  text: string,
  filename = "upload.csv",
  defaultFx = DEFAULT_USD_THB_RATE
): ImportPreviewResult {
  const cleanText = text.replace(/^\uFEFF/, "").trim();
  const lines = cleanText.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) {
    return {
      filename,
      format_detected: "unknown",
      rows: [],
      warnings: ["ไม่พบหัวตาราง CSV หรือไม่มีแถวข้อมูล"],
      raw_text_sample: cleanText.slice(0, 500),
    };
  }

  const headers = splitCsvLine(lines[0]);
  const headersNorm = headers.map((h) => h.trim().toLowerCase());
  const warnings: string[] = [];
  const rows: ParsedImportRow[] = [];

  const isHoldingsCsv =
    headersNorm.some((h) => h.includes("avg") || h.includes("average")) &&
    !headersNorm.some((h) => h.includes("action") || h.includes("side") || h.includes("type"));

  for (let idx = 1; idx < lines.length; idx++) {
    const cols = splitCsvLine(lines[idx]);
    const pick = (...candidates: string[]) => {
      for (const c of candidates) {
        const hi = headersNorm.findIndex((h) => h.includes(c));
        if (hi >= 0 && cols[hi] && cols[hi].trim() !== "") return cols[hi].trim();
      }
      return "";
    };

    const ticker = pick("ticker", "symbol", "stock", "หุ้น").toUpperCase().replace("$", "");
    if (!ticker || !/^[A-Z]{1,6}(\.[A-Z])?$/.test(ticker)) {
      warnings.push(`แถวที่ ${idx + 1}: ข้าม ticker '${ticker}'`);
      continue;
    }

    let shares = toFloat(pick("shares", "quantity", "qty", "units", "จำนวน"));
    let priceUsd = toFloat(pick("avg_cost", "price_usd", "price", "cost", "ราคา"));
    let fxRate = toFloat(pick("fx", "exchange", "rate"), defaultFx);
    if (fxRate < 15 || fxRate > 80) fxRate = defaultFx;
    let amountUsd = toFloat(pick("amount_usd", "total_usd", "value_usd", "amount"));
    let amountThb = toFloat(pick("amount_thb", "total_thb", "thb"));
    const feeUsd = toFloat(pick("fee_usd", "commission", "fee"));
    const dt = normalizeDate(pick("date", "time", "วันที่"));
    const notes = pick("notes", "note", "memo");

    if (amountUsd <= 0 && shares > 0 && priceUsd > 0) amountUsd = round(shares * priceUsd, 2);
    else if (amountUsd <= 0 && amountThb > 0) amountUsd = round(amountThb / fxRate, 2);
    if (shares <= 0 && amountUsd > 0 && priceUsd > 0) shares = round(amountUsd / priceUsd, 6);
    if (priceUsd <= 0 && amountUsd > 0 && shares > 0) priceUsd = round(amountUsd / shares, 4);
    if (amountThb <= 0 && amountUsd > 0) amountThb = round(amountUsd * fxRate, 2);

    if (shares <= 0 || priceUsd <= 0) {
      warnings.push(`แถวที่ ${idx + 1} (${ticker}): ขาดจำนวนหุ้นหรือราคา`);
      continue;
    }

    let action: "BUY" | "SELL" | "HOLDING" = "BUY";
    if (isHoldingsCsv) {
      action = "HOLDING";
    } else {
      const rawAct = pick("action", "side", "type", "รายการ").toUpperCase();
      action = rawAct.includes("SELL") || rawAct.includes("ขาย") ? "SELL" : "BUY";
    }

    rows.push({
      date: dt,
      ticker,
      action,
      shares: round(shares, 6),
      price_usd: round(priceUsd, 4),
      amount_usd: round(amountUsd, 2),
      amount_thb: round(amountThb, 2),
      fx_rate: round(fxRate, 4),
      fee_usd: round(feeUsd, 4),
      notes: notes || `Imported from ${filename}`,
    });
  }

  return {
    filename,
    format_detected: isHoldingsCsv ? "csv_holdings" : "csv_transactions",
    rows,
    warnings,
    raw_text_sample: cleanText.slice(0, 500),
  };
}

export function parseDimePastedText(
  rawText: string,
  defaultFx = DEFAULT_USD_THB_RATE,
  priceLookup?: Record<string, number>
): ImportPreviewResult {
  const text = (rawText || "").trim();
  const warnings: string[] = [];
  const rows: ParsedImportRow[] = [];
  let detectedCashThb: number | null = null;
  let detectedCashUsd: number | null = null;
  const todayStr = todayIso();

  const prices: Record<string, number> = priceLookup ?? {};
  if (!priceLookup) {
    for (const [k, v] of Object.entries(OFFLINE_FUNDAMENTALS)) prices[k] = v.price_usd;
  }

  if (!text) {
    return {
      format_detected: "smart_paste",
      rows: [],
      warnings: ["กรุณาวางข้อความรายการหุ้นจากแอป Dime! หรืออีเมลยืนยันซื้อขาย"],
      detected_cash_thb: null,
      detected_cash_usd: null,
    };
  }

  const mThb = /(?:THB\s*Wallet|เงินสด|Dime!\s*Save|บาท)[^\d฿]*฿?\s*([\d,]+(?:\.\d{1,2})?)/i.exec(text);
  if (mThb) detectedCashThb = cleanNum(mThb[1]);
  const mFcd = /(?:USD\s*FCD|FCD|Buying\s*Power|อำนาจซื้อ)[^\d$]*\$?\s*([\d,]+(?:\.\d{1,2})?)/i.exec(text);
  if (mFcd) detectedCashUsd = cleanNum(mFcd[1]);

  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  // Pass 1: trade confirmation lines
  const tradeHits: ParsedImportRow[] = [];
  for (const ln of lines) {
    const parsed = parseStatementLine(ln, defaultFx, "pasted_text");
    if (parsed) tradeHits.push(parsed);
  }
  if (tradeHits.length > 0) {
    return {
      format_detected: "pasted_trades",
      rows: tradeHits,
      warnings,
      detected_cash_thb: detectedCashThb,
      detected_cash_usd: detectedCashUsd,
    };
  }

  // Pass 2: single-line holdings
  const singleLineHits: ParsedImportRow[] = [];
  for (const ln of lines) {
    const cleanedLn = ln.replace(/\(?[+-]?\d+(?:\.\d+)?%\)?/g, " ");
    const parts = cleanedLn.trim().split(/[\t,|]+|\s+/).filter(Boolean);
    if (parts.length === 0) continue;
    const firstTok = parts[0].toUpperCase().replace("$", "");
    if (!/^[A-Z]{1,5}(\.[A-Z])?$/.test(firstTok) || PASTE_STOPWORDS.has(firstTok)) continue;

    const nums: number[] = [];
    for (const p of parts.slice(1)) {
      if (/^[฿$]?\d[\d,]*(?:\.\d+)?$/.test(p)) {
        const val = cleanNum(p);
        if (val !== null && val > 0) nums.push(val);
      }
    }

    if (nums.length >= 2) {
      const [shares, avgCost] = nums;
      const amtUsd = round(shares * avgCost, 2);
      singleLineHits.push({
        date: todayStr,
        ticker: firstTok,
        action: "HOLDING",
        shares: round(shares, 6),
        price_usd: round(avgCost, 4),
        amount_usd: amtUsd,
        amount_thb: round(amtUsd * defaultFx, 2),
        fx_rate: defaultFx,
        fee_usd: 0,
        notes: "Imported via Smart Paste",
      });
    } else if (nums.length === 1 && KNOWN_US_TICKERS.has(firstTok)) {
      const shares = nums[0];
      const estPx = prices[firstTok] ?? 100.0;
      const amtUsd = round(shares * estPx, 2);
      warnings.push(
        `${firstTok}: ไม่พบราคาต้นทุนเฉลี่ย จึงใช้ราคาตลาดอ้างอิง ($${estPx.toFixed(2)}) ชั่วคราว`
      );
      singleLineHits.push({
        date: todayStr,
        ticker: firstTok,
        action: "HOLDING",
        shares: round(shares, 6),
        price_usd: round(estPx, 4),
        amount_usd: amtUsd,
        amount_thb: round(amtUsd * defaultFx, 2),
        fx_rate: defaultFx,
        fee_usd: 0,
        notes: "Imported via Smart Paste (estimated avg cost)",
      });
    }
  }

  if (singleLineHits.length > 0) {
    return {
      format_detected: "pasted_holdings_table",
      rows: singleLineHits,
      warnings,
      detected_cash_thb: detectedCashThb,
      detected_cash_usd: detectedCashUsd,
    };
  }

  // Pass 3: multi-line Live Text blocks
  const blocks: [string, string[]][] = [];
  let curTicker: string | null = null;
  let curLines: string[] = [];

  for (const ln of lines) {
    const mTk = /^\$?([A-Z]{1,5}(?:\.[A-Z])?)(?:\s+.*)?$/.exec(ln);
    const cand = mTk ? mTk[1] : null;
    const isHeader =
      cand !== null &&
      !PASTE_STOPWORDS.has(cand) &&
      (KNOWN_US_TICKERS.has(cand) || /^[A-Z]{2,5}$/.test(ln.trim()));

    if (isHeader && cand) {
      if (curTicker) blocks.push([curTicker, curLines]);
      curTicker = cand;
      curLines = [ln];
    } else if (curTicker) {
      curLines.push(ln);
    }
  }
  if (curTicker) blocks.push([curTicker, curLines]);

  for (const [tk, blkLines] of blocks) {
    const blkNoPct = blkLines.join(" ").replace(/\(?[+-]?\d+(?:\.\d+)?%\)?/g, " ");
    const shMatch =
      /(\d[\d,]*(?:\.\d+)?)\s*(?:หุ้น|shares?|sh\b|units?)/i.exec(blkNoPct) ||
      /(?:จำนวน|qty|shares?)\s*[:=]?\s*(\d[\d,]*(?:\.\d+)?)/i.exec(blkNoPct);
    let shares = shMatch ? cleanNum(shMatch[1]) : null;

    const avgMatch = /(?:ต้นทุนเฉลี่ย|ต้นทุน|avg\.?\s*cost|avg\.?|cost)\s*[:=]?\s*\$?\s*(\d[\d,]*(?:\.\d+)?)/i.exec(
      blkNoPct
    );
    let avgCost = avgMatch ? cleanNum(avgMatch[1]) : null;

    const usdVals = Array.from(blkNoPct.matchAll(/\$\s*(\d[\d,]*(?:\.\d+)?)/g))
      .map((m) => cleanNum(m[1]))
      .filter((v): v is number => v !== null && v > 0);
    const thbVals = Array.from(blkNoPct.matchAll(/฿\s*(\d[\d,]*(?:\.\d+)?)/g))
      .map((m) => cleanNum(m[1]))
      .filter((v): v is number => v !== null && v > 0);

    const refPx = prices[tk];
    if (shares === null && usdVals.length > 0 && refPx && refPx > 0) {
      const posUsd = Math.max(...usdVals);
      shares = round(posUsd / refPx, 6);
      warnings.push(`${tk}: คำนวณจำนวนหุ้นโดยประมาณจากมูลค่า $${posUsd.toFixed(2)}`);
    } else if (shares === null && thbVals.length > 0 && refPx && refPx > 0) {
      const posUsd = Math.max(...thbVals) / defaultFx;
      shares = round(posUsd / refPx, 6);
    }

    if (avgCost === null) {
      if (usdVals.length > 0 && shares && shares > 0) {
        if (refPx) {
          const closest = usdVals.reduce((a, b) =>
            Math.abs(a - refPx) <= Math.abs(b - refPx) ? a : b
          );
          avgCost =
            Math.abs(closest - refPx) / Math.max(1, refPx) < 0.65
              ? closest
              : Math.max(...usdVals) / shares;
        } else {
          avgCost = Math.min(...usdVals);
        }
      } else if (refPx) {
        avgCost = refPx;
      }
    }

    if (shares && shares > 0 && avgCost && avgCost > 0) {
      const amtUsd = round(shares * avgCost, 2);
      rows.push({
        date: todayStr,
        ticker: tk,
        action: "HOLDING",
        shares: round(shares, 6),
        price_usd: round(avgCost, 4),
        amount_usd: amtUsd,
        amount_thb: round(amtUsd * defaultFx, 2),
        fx_rate: defaultFx,
        fee_usd: 0,
        notes: "Parsed from Dime! Live Text",
      });
    }
  }

  if (rows.length === 0) {
    warnings.push(
      "ไม่พบรูปแบบหุ้นในข้อความ ลองพิมพ์ทีละบรรทัด เช่น: NVDA 8.5 112.40 หรือคัดลอกข้อความจากแคปหน้าจอพอร์ต Dime!"
    );
  }

  return {
    format_detected: "dime_live_text",
    rows,
    warnings,
    detected_cash_thb: detectedCashThb,
    detected_cash_usd: detectedCashUsd,
  };
}

export async function parseDimeScreenshotWithGemini(
  base64Data: string,
  filename: string,
  geminiApiKey: string,
  defaultFx = DEFAULT_USD_THB_RATE
): Promise<ImportPreviewResult> {
  const apiKey = geminiApiKey.trim();
  if (!apiKey) {
    return {
      filename,
      format_detected: "dime_screenshot",
      rows: [],
      detected_cash_thb: null,
      detected_cash_usd: null,
      warnings: [
        "ต้องการ Gemini API Key เพื่ออ่านรูปแคปหน้าจออัตโนมัติ (หรือคัดลอกข้อความจากรูปด้วย Live Text แล้ววางในแท็บแปะข้อความได้ทันที)",
      ],
    };
  }

  const ext = filename.toLowerCase().split(".").pop() || "png";
  const mime =
    ext === "jpg" || ext === "jpeg"
      ? "image/jpeg"
      : ext === "webp"
      ? "image/webp"
      : "image/png";

  const prompt =
    'You are reading a screenshot from the Thai Dime! (KKP) investing app showing US stock holdings or order history. Extract every visible US stock position as strict JSON with keys: {"holdings": [{"ticker": "NVDA", "shares": 8.5, "avg_cost_usd": 112.40, "market_value_usd": 1259.70}], "cash_thb": null, "cash_usd_fcd": null}. If only market_value_usd and current price are shown, compute shares = market_value_usd / price. If avg_cost_usd is missing, use current price_usd. Return ONLY valid JSON without markdown fences.';

  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(
      apiKey
    )}`;
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: prompt },
              { inline_data: { mime_type: mime, data: base64Data } },
            ],
          },
        ],
        generationConfig: { temperature: 0, responseMimeType: "application/json" },
      }),
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const body = await resp.json();
    const rawJson = body?.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
    const parsed = JSON.parse(rawJson);

    const todayStr = todayIso();
    const rows: ParsedImportRow[] = [];
    for (const item of parsed.holdings || []) {
      const tk = String(item.ticker || "").trim().toUpperCase().replace("$", "");
      const sh = Number(item.shares) || 0;
      let avg = Number(item.avg_cost_usd) || 0;
      const mv = Number(item.market_value_usd) || 0;
      if (!tk || sh <= 0) continue;
      if (avg <= 0 && mv > 0) avg = mv / sh;
      if (avg <= 0) continue;
      const amtUsd = round(sh * avg, 2);
      rows.push({
        date: todayStr,
        ticker: tk,
        action: "HOLDING",
        shares: round(sh, 6),
        price_usd: round(avg, 4),
        amount_usd: amtUsd,
        amount_thb: round(amtUsd * defaultFx, 2),
        fx_rate: defaultFx,
        fee_usd: 0,
        notes: `Extracted from Dime! screenshot (${filename})`,
      });
    }

    return {
      filename,
      format_detected: "dime_screenshot",
      rows,
      detected_cash_thb: parsed.cash_thb ?? null,
      detected_cash_usd: parsed.cash_usd_fcd ?? null,
      warnings:
        rows.length > 0
          ? []
          : ["ไม่พบรายการหุ้น US ในรูปนี้ ลองครอปเฉพาะหน้าพอร์ตหุ้นอเมริกาในแอป Dime!"],
    };
  } catch (err) {
    return {
      filename,
      format_detected: "dime_screenshot",
      rows: [],
      detected_cash_thb: null,
      detected_cash_usd: null,
      warnings: [
        `อ่านรูปด้วย Gemini Vision ไม่สำเร็จ: ${err instanceof Error ? err.message : String(err)}`,
      ],
    };
  }
}

export function generateSampleCsvTemplate(): string {
  return (
    "date,ticker,action,shares,price_usd,amount_usd,amount_thb,fx_rate,fee_usd,notes\n" +
    "2026-01-15,NVDA,BUY,2.500000,138.20,345.50,11833.38,34.25,0.00,Dime free monthly trade\n" +
    "2026-02-15,GOOGL,BUY,3.200000,179.40,574.08,19662.24,34.25,0.92,Monthly DCA\n" +
    "2026-03-15,MSFT,BUY,1.000000,432.00,432.00,14796.00,34.25,0.69,Core growth add\n"
  );
}

export function buildTransactionsCsv(txs: TransactionRecord[]): string {
  const fields: (keyof TransactionRecord)[] = [
    "timestamp", "ticker", "action", "shares", "price_usd",
    "amount_usd", "amount_thb", "fx_rate", "fee_usd", "used_free_trade", "source", "notes",
  ];
  const esc = (v: unknown) => {
    const s = String(v ?? "");
    return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return [
    fields.join(","),
    ...txs.map((t) => fields.map((f) => esc(t[f])).join(",")),
  ].join("\n");
}
