"""Dime! (KKP) PDF E-Statement & CSV Transaction/Holdings Importer."""

from __future__ import annotations

import csv
import io
import re
from datetime import date

from backend.config import DEFAULT_USD_THB_RATE
from backend.models import ImportPreviewResult, ParsedImportRow


# Common US ticker token (1-5 uppercase letters, excluding common statement noise words)
_NOISE_WORDS = {
    "USD", "THB", "BUY", "SELL", "DATE", "TIME", "TOTAL", "NET", "FEE", "VAT",
    "SEC", "TAF", "KKP", "DIME", "FCD", "FX", "RATE", "PAGE", "QTY", "PRICE",
    "STOCK", "SHARE", "SHARES", "ORDER", "TRADE", "CASH", "TAX", "REF", "NO",
    "JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC",
    "US", "USA", "ETF", "NYSE", "NASDAQ", "AMOUNT", "VALUE", "COST", "AVG",
}


def _to_float(val: str | None, default: float = 0.0) -> float:
    if val is None:
        return default
    cleaned = re.sub(r"[,฿$\s]", "", str(val).strip())
    if not cleaned:
        return default
    try:
        return float(cleaned)
    except ValueError:
        return default


def _normalize_date(raw: str) -> str:
    s = raw.strip()
    if not s:
        return date.today().isoformat()
    # YYYY-MM-DD
    m = re.match(r"(\d{4})[-/](\d{1,2})[-/](\d{1,2})", s)
    if m:
        yr, mo, dy = int(m.group(1)), int(m.group(2)), int(m.group(3))
        if yr > 2400:  # Buddhist Era -> Gregorian
            yr -= 543
        return f"{yr:04d}-{mo:02d}-{dy:02d}"
    # DD/MM/YYYY or DD-MM-YYYY
    m = re.match(r"(\d{1,2})[-/](\d{1,2})[-/](\d{4})", s)
    if m:
        dy, mo, yr = int(m.group(1)), int(m.group(2)), int(m.group(3))
        if yr > 2400:
            yr -= 543
        return f"{yr:04d}-{mo:02d}-{dy:02d}"
    return date.today().isoformat()


def parse_csv_bytes(
    content: bytes,
    filename: str = "upload.csv",
    default_fx: float = DEFAULT_USD_THB_RATE,
) -> ImportPreviewResult:
    """Parses Dime!/Portseido-style transaction CSVs or Holdings snapshot CSVs."""
    text = ""
    for enc in ("utf-8-sig", "utf-8", "cp874", "tis-620", "latin-1"):
        try:
            text = content.decode(enc)
            break
        except UnicodeDecodeError:
            continue

    warnings: list[str] = []
    rows: list[ParsedImportRow] = []

    reader = csv.DictReader(io.StringIO(text.strip()))
    if not reader.fieldnames:
        return ImportPreviewResult(
            filename=filename,
            format_detected="unknown",
            rows=[],
            warnings=["Could not detect CSV headers."],
            raw_text_sample=text[:500],
        )

    headers_norm = {h.strip().lower(): h for h in reader.fieldnames if h}

    def pick(row: dict, *candidates: str) -> str:
        for c in candidates:
            for h_low, h_orig in headers_norm.items():
                if c in h_low:
                    v = row.get(h_orig)
                    if v is not None and str(v).strip() != "":
                        return str(v).strip()
        return ""

    is_holdings_csv = any("avg" in h or "average" in h for h in headers_norm) and not any(
        "action" in h or "side" in h or "type" in h for h in headers_norm
    )

    for idx, raw_row in enumerate(reader, start=2):
        ticker = pick(raw_row, "ticker", "symbol", "stock", "หุ้น").upper().replace("$", "")
        if not ticker or not re.match(r"^[A-Z]{1,6}(\.[A-Z])?$", ticker):
            warnings.append(f"Row {idx}: skipped invalid ticker '{ticker}'.")
            continue

        shares = _to_float(pick(raw_row, "shares", "quantity", "qty", "units", "จำนวน"))
        price_usd = _to_float(pick(raw_row, "avg_cost", "price_usd", "price", "cost", "ราคา"))
        fx_rate = _to_float(pick(raw_row, "fx", "exchange", "rate"), default_fx)
        if fx_rate < 15 or fx_rate > 80:
            fx_rate = default_fx
        amount_usd = _to_float(pick(raw_row, "amount_usd", "total_usd", "value_usd", "amount"))
        amount_thb = _to_float(pick(raw_row, "amount_thb", "total_thb", "thb"))
        fee_usd = _to_float(pick(raw_row, "fee_usd", "commission", "fee"))
        dt = _normalize_date(pick(raw_row, "date", "time", "วันที่"))
        notes = pick(raw_row, "notes", "note", "memo")

        if amount_usd <= 0 and shares > 0 and price_usd > 0:
            amount_usd = round(shares * price_usd, 2)
        elif amount_usd <= 0 and amount_thb > 0:
            amount_usd = round(amount_thb / fx_rate, 2)
        if shares <= 0 and amount_usd > 0 and price_usd > 0:
            shares = round(amount_usd / price_usd, 6)
        if price_usd <= 0 and amount_usd > 0 and shares > 0:
            price_usd = round(amount_usd / shares, 4)
        if amount_thb <= 0 and amount_usd > 0:
            amount_thb = round(amount_usd * fx_rate, 2)

        if shares <= 0 or price_usd <= 0:
            warnings.append(f"Row {idx} ({ticker}): missing shares or price_usd; skipped.")
            continue

        if is_holdings_csv:
            action = "HOLDING"
        else:
            raw_act = pick(raw_row, "action", "side", "type", "รายการ").upper()
            if "SELL" in raw_act or "ขาย" in raw_act:
                action = "SELL"
            else:
                action = "BUY"

        rows.append(
            ParsedImportRow(
                date=dt,
                ticker=ticker,
                action=action,
                shares=round(shares, 6),
                price_usd=round(price_usd, 4),
                amount_usd=round(amount_usd, 2),
                amount_thb=round(amount_thb, 2),
                fx_rate=round(fx_rate, 4),
                fee_usd=round(fee_usd, 4),
                notes=notes or f"Imported from {filename}",
            )
        )

    fmt = "csv_holdings" if is_holdings_csv else "csv_transactions"
    return ImportPreviewResult(
        filename=filename,
        format_detected=fmt,
        rows=rows,
        warnings=warnings,
        raw_text_sample=text[:500],
    )


def _candidate_pdf_passwords(password: str | None) -> list[str]:
    """Generates password candidates, auto-converting Thai Buddhist Era DDMMYYYY <-> AD DDMMYYYY."""
    pw = (password or "").strip()
    if not pw:
        return [""]
    cands = [pw]
    if re.fullmatch(r"\d{8}", pw):
        yr = int(pw[4:8])
        if 2400 <= yr <= 2650:
            cands.append(f"{pw[:4]}{yr - 543:04d}")
        elif 1900 <= yr <= 2100:
            cands.append(f"{pw[:4]}{yr + 543:04d}")
    return cands


def parse_dime_pdf_bytes(
    content: bytes,
    filename: str = "dime_statement.pdf",
    password: str | None = None,
    default_fx: float = DEFAULT_USD_THB_RATE,
) -> ImportPreviewResult:
    """Extracts US stock holdings or trades from official KKP / Dime! PDFs.

    Natively supports both:
    1. KKP Dime! Offshore Securities Monthly Statement (Page 3 holdings table + Page 1 FX/cash)
    2. KKP Dime! Offshore Confirmation Note (BUY / SEL order lines + BOT THB/USD FX)
    Also auto-converts Buddhist Era (DDMMYYYY พ.ศ.) passwords to AD (DDMMYYYY ค.ศ.).
    """
    import pdfplumber

    warnings: list[str] = []
    rows: list[ParsedImportRow] = []
    full_text_parts: list[str] = []
    opened_pdf = None
    last_exc: Exception | None = None

    for cand_pw in _candidate_pdf_passwords(password):
        try:
            opened_pdf = pdfplumber.open(io.BytesIO(content), password=cand_pw)
            break
        except Exception as exc:
            last_exc = exc

    if opened_pdf is None:
        msg = str(last_exc or "Unknown PDF error")
        if "password" in msg.lower() or "encrypted" in msg.lower():
            warnings.append(
                "PDF ล็อกรหัสผ่าน (KKP Dime! ใช้วันเดือนปีเกิด 8 หลัก DDMMYYYY ค.ศ. หรือ พ.ศ. ก็ได้ ระบบแปลงให้อัตโนมัติ)"
            )
        else:
            warnings.append(f"Failed to read PDF: {msg}")
        return ImportPreviewResult(
            filename=filename,
            format_detected="dime_pdf",
            rows=[],
            warnings=warnings,
            raw_text_sample="",
        )

    try:
        with opened_pdf as pdf:
            for page in pdf.pages:
                full_text_parts.append(page.extract_text() or "")
    except Exception as exc:
        return ImportPreviewResult(
            filename=filename,
            format_detected="dime_pdf",
            rows=[],
            warnings=[f"Error reading PDF pages: {exc}"],
            raw_text_sample="",
        )

    full_text = "\n".join(full_text_parts)

    # Detect BOT FX rate from KKP Dime! document (Monthly Statement or Confirmation Note)
    doc_fx = default_fx
    m_fx1 = re.search(r"1\s*USD\s*=\s*(\d{2}\.\d{2,4})\s*THB", full_text, re.I)
    m_fx2 = re.search(r"THB/USD\s*=\s*(\d{2}\.\d{2,4})", full_text, re.I)
    if m_fx2:
        doc_fx = float(m_fx2.group(1))
    elif m_fx1:
        doc_fx = float(m_fx1.group(1))

    # Detect statement date (e.g. "As of 30 November 2026" or "18/12/2026")
    doc_date = date.today().isoformat()
    m_asof = re.search(r"As of\s+(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})", full_text)
    if m_asof:
        months = {
            "january": 1, "february": 2, "march": 3, "april": 4, "may": 5, "june": 6,
            "july": 7, "august": 8, "september": 9, "october": 10, "november": 11, "december": 12,
        }
        mo = months.get(m_asof.group(2).lower())
        if mo:
            doc_date = f"{int(m_asof.group(3)):04d}-{mo:02d}-{int(m_asof.group(1)):02d}"

    # 1. Parse official KKP Dime! Monthly Statement holdings rows:
    # Format: "AMZN 5.00% 2.0000000 200.00 220.00 + 10.00% + 40.00 440.00"
    stmt_re = re.compile(
        r"^([A-Z]{1,5}(?:\.[A-Z])?)\s+"
        r"(\d+(?:\.\d+)?)%\s+"
        r"([\d,]+\.\d+)\s+"
        r"([\d,]+\.\d+)\s+"
        r"([\d,]+\.\d+)\s+"
        r"[+-]\s*[\d,.]+%\s+"
        r"[+-]\s*[\d,.]+\s+"
        r"([\d,]+\.\d+)$"
    )
    for line in full_text.splitlines():
        s = re.sub(r"\s+", " ", line).strip()
        m = stmt_re.match(s)
        if m:
            tk = m.group(1)
            if tk in _NOISE_WORDS:
                continue
            shares = _to_float(m.group(3))
            avg_cost = _to_float(m.group(4))
            mkt_val = _to_float(m.group(6))
            if shares > 0 and avg_cost > 0:
                rows.append(
                    ParsedImportRow(
                        date=doc_date,
                        ticker=tk,
                        action="HOLDING",
                        shares=round(shares, 7),
                        price_usd=round(avg_cost, 4),
                        amount_usd=round(shares * avg_cost, 2),
                        amount_thb=round(shares * avg_cost * doc_fx, 2),
                        fx_rate=round(doc_fx, 4),
                        fee_usd=0.0,
                        notes=f"KKP Dime! Monthly Statement ({doc_date}, Mkt ${mkt_val:,.2f})",
                    )
                )

    # 2. Parse official KKP Dime! Offshore Confirmation Note rows:
    # Format: "100001 15/01/2026 BUY NVDA 2.5000000 130.00 USD 325.00 0.00 0.00 325.00"
    conf_re = re.compile(
        r"^\d+\s+(\d{2}/\d{2}/\d{4})\s+(BUY|SEL|SELL)\s+([A-Z]{1,5}(?:\.[A-Z])?)\s+"
        r"([\d,]+(?:\.\d+)?)\s+([\d,]+(?:\.\d+)?)\s+USD\s+([\d,]+(?:\.\d+)?)\s+"
        r"([\d,]+(?:\.\d+)?)"
    )
    if not rows:
        for line in full_text.splitlines():
            s = re.sub(r"\s+", " ", line).strip()
            mc = conf_re.match(s)
            if mc:
                tx_date = _normalize_date(mc.group(1))
                act = "SELL" if mc.group(2).upper().startswith("SEL") else "BUY"
                tk = mc.group(3).upper()
                shares = _to_float(mc.group(4))
                unit_px = _to_float(mc.group(5))
                gross_usd = _to_float(mc.group(6))
                fee_usd = _to_float(mc.group(7))
                rows.append(
                    ParsedImportRow(
                        date=tx_date,
                        ticker=tk,
                        action=act,
                        shares=round(shares, 7),
                        price_usd=round(unit_px, 4),
                        amount_usd=round(gross_usd, 2),
                        amount_thb=round(gross_usd * doc_fx, 2),
                        fx_rate=round(doc_fx, 4),
                        fee_usd=round(fee_usd, 4),
                        notes=f"KKP Dime! Confirmation Note ({filename})",
                    )
                )

    # 3. Generic fallback line parser
    if not rows:
        for line in full_text.splitlines():
            parsed = _parse_statement_line(line, doc_fx, filename)
            if parsed and not _is_duplicate(parsed, rows):
                rows.append(parsed)

    if not rows:
        warnings.append(
            "ไม่พบรายการซื้อขายหุ้น US ในไฟล์ PDF นี้ กรุณาตรวจสอบข้อความตัวอย่างด้านล่างหรือใช้ Smart Paste"
        )

    return ImportPreviewResult(
        filename=filename,
        format_detected="dime_pdf",
        rows=rows,
        warnings=warnings,
        raw_text_sample=full_text[:1000],
    )


def _is_duplicate(candidate: ParsedImportRow, existing: list[ParsedImportRow]) -> bool:
    for r in existing:
        if (
            r.ticker == candidate.ticker
            and r.action == candidate.action
            and r.date == candidate.date
            and abs(r.shares - candidate.shares) < 1e-4
        ):
            return True
    return False


def _parse_statement_line(
    line: str, default_fx: float, filename: str
) -> ParsedImportRow | None:
    """Matches common KKP / Dime! US Stock Trade Confirmation or E-Statement lines.

    Example supported patterns:
      2026-03-15 BUY NVDA 1.250000 142.50 178.13 0.27
      15/03/2026 Buy GOOGL Qty: 2.50 @ 180.20 USD FX 34.40
      SELL CRWD 0.50 365.00 182.50
    """
    clean = re.sub(r"\s+", " ", line).strip()
    if not clean or len(clean) < 10:
        return None

    act_match = re.search(r"\b(BUY|SELL|ซื้อ|ขาย)\b", clean, re.IGNORECASE)
    if not act_match:
        return None

    raw_act = act_match.group(1).upper()
    action = "SELL" if raw_act in ("SELL", "ขาย") else "BUY"

    # Extract date if present
    date_match = re.search(r"(\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{4})", clean)
    tx_date = _normalize_date(date_match.group(1)) if date_match else date.today().isoformat()

    # Extract US ticker token after or near BUY/SELL
    after_act = clean[act_match.end() :]
    ticker = ""
    for tok in re.findall(r"\b([A-Z]{1,5})\b", after_act):
        if tok not in _NOISE_WORDS:
            ticker = tok
            break
    if not ticker:
        for tok in re.findall(r"\b([A-Z]{1,5})\b", clean):
            if tok not in _NOISE_WORDS:
                ticker = tok
                break
    if not ticker:
        return None

    # Extract numeric values appearing after ticker
    pos = clean.find(ticker)
    num_segment = clean[pos + len(ticker) :] if pos >= 0 else after_act
    # Strip date tokens from numeric segment before grabbing numbers
    num_segment = re.sub(r"\d{1,4}[-/]\d{1,2}[-/]\d{1,4}", " ", num_segment)
    nums = [_to_float(n) for n in re.findall(r"[\$฿]?\d[\d,]*(?:\.\d+)?", num_segment)]
    nums = [n for n in nums if n > 0]
    if len(nums) < 2:
        return None

    shares = nums[0]
    price_usd = nums[1]
    amount_usd = nums[2] if len(nums) >= 3 else round(shares * price_usd, 2)
    fee_usd = nums[3] if len(nums) >= 4 and nums[3] < amount_usd * 0.05 else 0.0

    # Sanity check: if shares * price ~= amount_usd, great; otherwise detect swapped order
    if len(nums) >= 3 and abs(shares * price_usd - amount_usd) > max(5.0, amount_usd * 0.15):
        # Could be [amount_usd, price_usd, shares]
        if abs(nums[2] * nums[1] - nums[0]) <= max(5.0, nums[0] * 0.15):
            amount_usd, price_usd, shares = nums[0], nums[1], nums[2]

    # Look for FX rate on line (typically 28..45)
    fx_match = re.search(r"(?:FX|RATE|THB/USD)[^\d]*(\d{2}\.\d{1,4})", clean, re.IGNORECASE)
    fx_rate = float(fx_match.group(1)) if fx_match else default_fx

    return ParsedImportRow(
        date=tx_date,
        ticker=ticker,
        action=action,
        shares=round(shares, 6),
        price_usd=round(price_usd, 4),
        amount_usd=round(amount_usd, 2),
        amount_thb=round(amount_usd * fx_rate, 2),
        fx_rate=round(fx_rate, 4),
        fee_usd=round(fee_usd, 4),
        notes=f"Parsed from Dime! PDF ({filename})",
    )


def generate_sample_csv_template() -> str:
    return (
        "date,ticker,action,shares,price_usd,amount_usd,amount_thb,fx_rate,fee_usd,notes\n"
        "2026-01-15,NVDA,BUY,2.500000,138.20,345.50,11833.38,34.25,0.00,Dime free monthly trade\n"
        "2026-02-15,GOOGL,BUY,3.200000,179.40,574.08,19662.24,34.25,0.92,Monthly DCA\n"
        "2026-03-15,MSFT,BUY,1.000000,432.00,432.00,14796.00,34.25,0.69,Core growth add\n"
    )
