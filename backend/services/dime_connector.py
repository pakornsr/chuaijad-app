"""Dime! (KKP Thailand) US Portfolio Connector.

Supports real-world ingestion channels for Dime! US stock portfolios:
1. Gmail / IMAP Auto-Sync: fetches KKP/Dime! US trade confirmation emails & PDF attachments
2. Smart Paste / Apple Live Text: parses copied text from Dime! app screenshots, emails, or tables
3. Dime! App Screenshot Vision Import: parses uploaded mobile screenshots (optional Gemini Vision API key)
4. .eml Email File & Multi-PDF Statement Parser (including encrypted KKP PDFs)
"""

from __future__ import annotations

import base64
import email
import imaplib
import json
import os
import re
from datetime import date, datetime, timedelta, timezone
from email.header import decode_header
from typing import Any

import requests

from backend.config import DEFAULT_USD_THB_RATE
from backend.engine.seed_universe import OFFLINE_FUNDAMENTALS
from backend.models import ImportPreviewResult, ParsedImportRow
from backend.services.importer import _normalize_date, _parse_statement_line, parse_dime_pdf_bytes

KNOWN_US_TICKERS = set(OFFLINE_FUNDAMENTALS.keys()) | {
    "AAPL", "TSLA", "PLTR", "SHOP", "ARM", "APP", "SPOT", "ABNB", "SNOW", "DDOG",
    "NET", "ZS", "MDB", "TTD", "COIN", "HOOD", "SOFI", "NU", "RKLB", "ASTS",
    "HIMS", "ELF", "CELH", "ONON", "CAVA", "CMG", "NKE", "SBUX", "DIS", "PYPL",
    "SQ", "XYZ", "ADBE", "CRM", "ORCL", "IBM", "QCOM", "MU", "MRVL", "SMCI",
    "KLAC", "LRCX", "AMAT", "TXN", "INTC", "JPM", "BAC", "GS", "BRK.B", "BLK",
    "UNH", "NVO", "JNJ", "ABBV", "TMO", "VRT", "GEV", "CEG", "VST", "ETN",
    "VOO", "VTI", "QQQM", "SCHD", "VUG", "VTV", "SOXX", "SMH", "IVV", "VXUS",
    "GLD", "IAU", "TLT", "SGOV", "IBIT", "MSTR",
}

_PASTE_STOPWORDS = {
    "USD", "THB", "BUY", "SELL", "AVG", "COST", "PRICE", "VALUE", "TOTAL", "NET",
    "QTY", "SHARES", "SHARE", "STOCK", "STOCKS", "PORTFOLIO", "DIME", "KKP",
    "FCD", "CASH", "PROFIT", "LOSS", "GAIN", "RETURN", "TODAY", "MARKET", "OPEN",
    "CLOSE", "ORDER", "ORDERS", "HISTORY", "TRADE", "TRADES", "US", "USA", "ETF",
    "ETFS", "MY", "ALL", "NEW", "EDIT", "SORT", "VIEW", "MORE", "DATE", "TIME",
    "FEE", "VAT", "FX", "RATE", "PAGE", "UNIT", "UNITS", "HOLD", "HOLDINGS",
    "AM", "PM", "GMT", "ICT", "BKK", "SET", "NYSE", "NASDAQ",
}


def _clean_num(raw: str) -> float | None:
    s = re.sub(r"[,฿$\s]", "", raw.strip())
    if not s:
        return None
    try:
        return float(s)
    except ValueError:
        return None


def parse_dime_pasted_text(
    raw_text: str,
    default_fx: float = DEFAULT_USD_THB_RATE,
    price_lookup: dict[str, float] | None = None,
) -> dict[str, Any]:
    """Parses pasted Dime! US portfolio text from Live Text (screenshot copy), emails, or sheets.

    Handles:
    - Tabular lines:  NVDA  8.5  112.40   (or CSV/TSV with commas/tabs)
    - Trade lines:    2026-03-15 BUY NVDA 1.5 142.00
    - Mobile Live Text multi-line blocks copied from the Dime! US Portfolio screen:
        NVDA
        NVIDIA Corp.
        8.5234 หุ้น (or 8.5234 shares)
        ต้นทุนเฉลี่ย $112.40 (or Avg $112.40)
        มูลค่า $1,263.17 (+31.8%)
    """
    text = (raw_text or "").strip()
    warnings: list[str] = []
    rows: list[ParsedImportRow] = []
    detected_cash_thb: float | None = None
    detected_cash_usd: float | None = None
    today_str = date.today().isoformat()
    prices = price_lookup or {k: float(v["price_usd"]) for k, v in OFFLINE_FUNDAMENTALS.items()}

    if not text:
        return {
            "format_detected": "smart_paste",
            "rows": [],
            "warnings": ["กรุณาวางข้อความรายการหุ้นจากแอป Dime! หรืออีเมลยืนยันซื้อขาย"],
            "detected_cash_thb": None,
            "detected_cash_usd": None,
        }

    # Check for cash hints in pasted text
    m_thb = re.search(r"(?:THB\s*Wallet|เงินสด|Dime!\s*Save|บาท)[^\d฿]*฿?\s*([\d,]+(?:\.\d{1,2})?)", text, re.I)
    if m_thb:
        detected_cash_thb = _clean_num(m_thb.group(1))
    m_fcd = re.search(r"(?:USD\s*FCD|FCD|Buying\s*Power|อำนาจซื้อ)[^\d$]*\$?\s*([\d,]+(?:\.\d{1,2})?)", text, re.I)
    if m_fcd:
        detected_cash_usd = _clean_num(m_fcd.group(1))

    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]

    # Pass 1: Try trade confirmation lines (BUY/SELL/ซื้อ/ขาย)
    trade_hits: list[ParsedImportRow] = []
    for ln in lines:
        parsed = _parse_statement_line(ln, default_fx, "pasted_text")
        if parsed:
            trade_hits.append(parsed)
    if trade_hits:
        return {
            "format_detected": "pasted_trades",
            "rows": trade_hits,
            "warnings": warnings,
            "detected_cash_thb": detected_cash_thb,
            "detected_cash_usd": detected_cash_usd,
        }

    # Pass 2: Single-line holding format ("NVDA 8.5 112.40" or "NVDA, 8.5, $112.40" or tab-separated)
    single_line_hits: list[ParsedImportRow] = []
    seen_tickers: set[str] = set()
    for ln in lines:
        # Remove percentage tokens like (+24.5%) or -3.2% so they don't get confused with prices/shares
        cleaned_ln = re.sub(r"\(?[+-]?\d+(?:\.\d+)?%\)?", " ", ln)
        parts = re.split(r"[\t,|]+|\s{2,}|\s+", cleaned_ln.strip())
        if not parts:
            continue
        first_tok = parts[0].upper().replace("$", "")
        if not re.match(r"^[A-Z]{1,5}(\.[A-Z])?$", first_tok) or first_tok in _PASTE_STOPWORDS:
            continue

        nums = []
        for p in parts[1:]:
            if re.match(r"^[฿$]?\d[\d,]*(?:\.\d+)?$", p):
                val = _clean_num(p)
                if val is not None and val > 0:
                    nums.append(val)

        if len(nums) >= 2:
            shares, avg_cost = nums[0], nums[1]
            # Heuristic: if user pasted "$1500" as first number and "10.5" shares second, check market price
            ref_px = prices.get(first_tok)
            if ref_px and avg_cost > 0 and shares > 0:
                # If shares * avg_cost seems way off vs ref_px, check if format was [ticker, avg_cost, shares]
                pass
            amt_usd = round(shares * avg_cost, 2)
            single_line_hits.append(
                ParsedImportRow(
                    date=today_str,
                    ticker=first_tok,
                    action="HOLDING",
                    shares=round(shares, 6),
                    price_usd=round(avg_cost, 4),
                    amount_usd=amt_usd,
                    amount_thb=round(amt_usd * default_fx, 2),
                    fx_rate=default_fx,
                    notes="Imported via Smart Paste",
                )
            )
            seen_tickers.add(first_tok)
        elif len(nums) == 1 and first_tok in KNOWN_US_TICKERS:
            shares = nums[0]
            est_px = prices.get(first_tok, 100.0)
            amt_usd = round(shares * est_px, 2)
            warnings.append(
                f"{first_tok}: ไม่พบราคาต้นทุนเฉลี่ย จึงใช้ราคาตลาดอ้างอิง (${est_px:.2f}) ชั่วคราว — สามารถแก้ไขก่อนบันทึกได้"
            )
            single_line_hits.append(
                ParsedImportRow(
                    date=today_str,
                    ticker=first_tok,
                    action="HOLDING",
                    shares=round(shares, 6),
                    price_usd=round(est_px, 4),
                    amount_usd=amt_usd,
                    amount_thb=round(amt_usd * default_fx, 2),
                    fx_rate=default_fx,
                    notes="Imported via Smart Paste (estimated avg cost)",
                )
            )
            seen_tickers.add(first_tok)

    if single_line_hits:
        return {
            "format_detected": "pasted_holdings_table",
            "rows": single_line_hits,
            "warnings": warnings,
            "detected_cash_thb": detected_cash_thb,
            "detected_cash_usd": detected_cash_usd,
        }

    # Pass 3: Multi-line Mobile App / Apple Live Text block parser (e.g. copied from Dime! iPhone screenshot)
    blocks: list[tuple[str, list[str]]] = []
    cur_ticker: str | None = None
    cur_lines: list[str] = []

    for ln in lines:
        # Standalone ticker line: e.g. "NVDA" or "NVDA  $148.20"
        m_tk = re.match(r"^\$?([A-Z]{1,5}(?:\.[A-Z])?)(?:\s+.*)?$", ln)
        cand = m_tk.group(1) if m_tk else None
        is_ticker_header = (
            cand is not None
            and cand not in _PASTE_STOPWORDS
            and (cand in KNOWN_US_TICKERS or re.fullmatch(r"[A-Z]{2,5}", ln.strip()))
        )
        if is_ticker_header and cand:
            if cur_ticker:
                blocks.append((cur_ticker, cur_lines))
            cur_ticker = cand
            cur_lines = [ln]
        elif cur_ticker:
            cur_lines.append(ln)

    if cur_ticker:
        blocks.append((cur_ticker, cur_lines))

    for tk, blk_lines in blocks:
        blk_text = " ".join(blk_lines)
        blk_no_pct = re.sub(r"\(?[+-]?\d+(?:\.\d+)?%\)?", " ", blk_text)

        # Look for explicit shares ("8.5234 หุ้น" / "8.5234 shares" / "Qty 8.52")
        sh_match = re.search(r"(\d[\d,]*(?:\.\d+)?)\s*(?:หุ้น|shares?|sh\b|units?)", blk_no_pct, re.I)
        if not sh_match:
            sh_match = re.search(r"(?:จำนวน|qty|shares?)\s*[:=]?\s*(\d[\d,]*(?:\.\d+)?)", blk_no_pct, re.I)
        shares = _clean_num(sh_match.group(1)) if sh_match else None

        # Look for explicit avg cost ("ต้นทุนเฉลี่ย $112.40" / "Avg. $112.40" / "Cost $112.40")
        avg_match = re.search(
            r"(?:ต้นทุนเฉลี่ย|ต้นทุน|avg\.?\s*cost|avg\.?|cost)\s*[:=]?\s*\$?\s*(\d[\d,]*(?:\.\d+)?)",
            blk_no_pct,
            re.I,
        )
        avg_cost = _clean_num(avg_match.group(1)) if avg_match else None

        # Look for dollar amounts ($1,263.17)
        usd_vals = [
            _clean_num(x)
            for x in re.findall(r"\$\s*(\d[\d,]*(?:\.\d+)?)", blk_no_pct)
        ]
        usd_vals = [v for v in usd_vals if v is not None and v > 0]

        # Look for THB amounts (฿42,500)
        thb_vals = [
            _clean_num(x)
            for x in re.findall(r"฿\s*(\d[\d,]*(?:\.\d+)?)", blk_no_pct)
        ]
        thb_vals = [v for v in thb_vals if v is not None and v > 0]

        ref_px = prices.get(tk)

        # Infer missing shares or avg_cost if market value is given
        if shares is None and usd_vals and ref_px and ref_px > 0:
            # Largest USD value is usually total position value
            pos_usd = max(usd_vals)
            shares = round(pos_usd / ref_px, 6)
            warnings.append(f"{tk}: คำนวณจำนวนหุ้นโดยประมาณจากมูลค่า ${pos_usd:,.2f} ÷ ราคาตลาด ${ref_px:.2f}")
        elif shares is None and thb_vals and ref_px and ref_px > 0:
            pos_usd = max(thb_vals) / default_fx
            shares = round(pos_usd / ref_px, 6)
            warnings.append(f"{tk}: คำนวณจำนวนหุ้นโดยประมาณจากมูลค่า ฿{max(thb_vals):,.0f}")

        if avg_cost is None:
            if usd_vals and shares and shares > 0:
                # Pick a USD value closest to ref_px if multiple exist, else pos_usd / shares
                if ref_px:
                    closest = min(usd_vals, key=lambda v: abs(v - ref_px))
                    if abs(closest - ref_px) / max(1.0, ref_px) < 0.65:
                        avg_cost = closest
                    else:
                        avg_cost = max(usd_vals) / shares
                else:
                    avg_cost = min(usd_vals)
            elif ref_px:
                avg_cost = ref_px
                warnings.append(f"{tk}: ใช้ราคาตลาดอ้างอิง ${ref_px:.2f} แทนต้นทุนเฉลี่ย (แก้ไขได้ในตาราง)")

        if shares and shares > 0 and avg_cost and avg_cost > 0:
            amt_usd = round(shares * avg_cost, 2)
            rows.append(
                ParsedImportRow(
                    date=today_str,
                    ticker=tk,
                    action="HOLDING",
                    shares=round(shares, 6),
                    price_usd=round(avg_cost, 4),
                    amount_usd=amt_usd,
                    amount_thb=round(amt_usd * default_fx, 2),
                    fx_rate=default_fx,
                    notes="Parsed from Dime! Live Text",
                )
            )

    if not rows:
        warnings.append(
            "ไม่พบรูปแบบหุ้นในข้อความ ลองพิมพ์ทีละบรรทัด เช่น: NVDA 8.5 112.40 หรือแคปหน้าจอพอร์ต Dime! แล้วคัดลอกข้อความมาวาง"
        )

    return {
        "format_detected": "dime_live_text",
        "rows": rows,
        "warnings": warnings,
        "detected_cash_thb": detected_cash_thb,
        "detected_cash_usd": detected_cash_usd,
    }


def parse_eml_bytes(
    content: bytes,
    filename: str = "dime_trade.eml",
    pdf_password: str | None = None,
    default_fx: float = DEFAULT_USD_THB_RATE,
) -> ImportPreviewResult:
    """Parses a raw .eml email exported from Gmail/Apple Mail containing KKP/Dime! confirmations."""
    msg = email.message_from_bytes(content)
    rows: list[ParsedImportRow] = []
    warnings: list[str] = []
    text_samples: list[str] = []

    for part in msg.walk():
        ctype = part.get_content_type()
        disp = str(part.get("Content-Disposition") or "")
        part_fname = part.get_filename() or ""
        if part_fname:
            decoded_parts = decode_header(part_fname)
            part_fname = "".join(
                p.decode(enc or "utf-8", errors="ignore") if isinstance(p, bytes) else str(p)
                for p, enc in decoded_parts
            )

        if ctype == "application/pdf" or part_fname.lower().endswith(".pdf"):
            payload = part.get_payload(decode=True)
            if payload:
                pdf_res = parse_dime_pdf_bytes(
                    payload,
                    filename=part_fname or filename,
                    password=pdf_password,
                    default_fx=default_fx,
                )
                rows.extend(pdf_res.rows)
                warnings.extend(pdf_res.warnings)
                if pdf_res.raw_text_sample:
                    text_samples.append(pdf_res.raw_text_sample)
        elif ctype in ("text/plain", "text/html") and "attachment" not in disp.lower():
            payload = part.get_payload(decode=True)
            if payload:
                body = payload.decode(part.get_content_charset() or "utf-8", errors="ignore")
                if ctype == "text/html":
                    body = re.sub(r"<[^>]+>", " ", body)
                    body = re.sub(r"\s+", " ", body)
                text_samples.append(body[:500])
                for ln in body.splitlines():
                    parsed = _parse_statement_line(ln, default_fx, filename)
                    if parsed:
                        rows.append(parsed)

    # Deduplicate
    deduped = _dedupe_rows(rows)
    return ImportPreviewResult(
        filename=filename,
        format_detected="dime_pdf",
        rows=deduped,
        warnings=warnings,
        raw_text_sample="\n".join(text_samples)[:1000],
    )


def sync_dime_from_imap(
    email_address: str,
    app_password: str,
    imap_host: str = "imap.gmail.com",
    imap_port: int = 993,
    pdf_password: str = "",
    lookback_days: int = 365,
    default_fx: float = DEFAULT_USD_THB_RATE,
) -> dict[str, Any]:
    """Connects via IMAP SSL to fetch KKP / Dime! US stock trade confirmation emails & PDFs."""
    warnings: list[str] = []
    rows: list[ParsedImportRow] = []
    emails_scanned = 0
    matched_subjects: list[str] = []

    since_date = (datetime.now(timezone.utc) - timedelta(days=max(1, lookback_days))).strftime(
        "%d-%b-%Y"
    )

    clean_email = email_address.strip()
    clean_app_pw = re.sub(r"\s+", "", app_password or "")

    try:
        mail = imaplib.IMAP4_SSL(imap_host, imap_port, timeout=20)
        mail.login(clean_email, clean_app_pw)
    except imaplib.IMAP4.error as exc:
        return {
            "status": "auth_error",
            "emails_scanned": 0,
            "matched_subjects": [],
            "rows": [],
            "warnings": [
                f"เข้าสู่ระบบ IMAP ไม่สำเร็จ ({exc}) — สำหรับ Gmail ต้องใช้ Google App Password 16 หลัก (ไม่ใช่รหัสผ่าน Gmail ปกติ)"
            ],
        }
    except Exception as exc:
        return {
            "status": "connection_error",
            "emails_scanned": 0,
            "matched_subjects": [],
            "rows": [],
            "warnings": [f"เชื่อมต่อเซิร์ฟเวอร์อีเมล {imap_host}:{imap_port} ไม่ได้: {exc}"],
        }

    try:
        search_queries = [
            f'(SINCE "{since_date}" FROM "kkpfg")',
            f'(SINCE "{since_date}" FROM "dime")',
            f'(SINCE "{since_date}" SUBJECT "Dime")',
            f'(SINCE "{since_date}" SUBJECT "Trade Confirmation")',
            f'(SINCE "{since_date}" SUBJECT "Contract Note")',
        ]
        mailboxes = ["INBOX"]
        if "gmail" in imap_host.lower():
            mailboxes.append('"[Gmail]/All Mail"')

        msg_ids: set[bytes] = set()
        active_mailbox = "INBOX"
        for mbox in mailboxes:
            try:
                sel_status, _ = mail.select(mbox, readonly=True)
                if sel_status != "OK":
                    continue
                active_mailbox = mbox
                for q in search_queries:
                    try:
                        status, data = mail.search(None, q)
                        if status == "OK" and data and data[0]:
                            msg_ids.update(data[0].split())
                    except Exception:
                        continue
                if msg_ids:
                    break
            except Exception:
                continue

        if active_mailbox:
            mail.select(active_mailbox, readonly=True)

        sorted_ids = sorted(msg_ids, key=lambda x: int(x))[-150:]  # Cap to latest 150 matching emails
        for mid in sorted_ids:
            status, msg_data = mail.fetch(mid, "(RFC822)")
            if status != "OK" or not msg_data or not msg_data[0]:
                continue
            raw_bytes = msg_data[0][1]
            if not isinstance(raw_bytes, (bytes, bytearray)):
                continue
            emails_scanned += 1
            parsed_msg = email.message_from_bytes(raw_bytes)
            subj_raw = parsed_msg.get("Subject", "")
            subj = "".join(
                p.decode(enc or "utf-8", errors="ignore") if isinstance(p, bytes) else str(p)
                for p, enc in decode_header(subj_raw)
            )
            matched_subjects.append(subj[:120])

            eml_res = parse_eml_bytes(
                bytes(raw_bytes),
                filename=f"email_{mid.decode()}.eml",
                pdf_password=pdf_password or None,
                default_fx=default_fx,
            )
            rows.extend(eml_res.rows)
            for w in eml_res.warnings:
                if w not in warnings:
                    warnings.append(w)
    finally:
        try:
            mail.logout()
        except Exception:
            pass

    deduped = _dedupe_rows(rows)
    deduped.sort(key=lambda r: r.date)

    if emails_scanned == 0:
        warnings.append(
            f"ไม่พบอีเมลจาก KKP / Dime! ในช่วง {lookback_days} วันที่ผ่านมาใน Inbox (หากเก็บไว้ในโฟลเดอร์อื่น ลองเพิ่ม lookback หรือส่งออกเป็น PDF/EML)"
        )

    return {
        "status": "ok",
        "emails_scanned": emails_scanned,
        "matched_subjects": matched_subjects[-10:],
        "rows": deduped,
        "warnings": warnings[:10],
    }


def parse_dime_screenshot_bytes(
    image_bytes: bytes,
    filename: str = "dime_screenshot.png",
    gemini_api_key: str = "",
    default_fx: float = DEFAULT_USD_THB_RATE,
) -> dict[str, Any]:
    """Extracts US holdings from a Dime! mobile app screenshot via Gemini Vision REST API."""
    api_key = (gemini_api_key or os.environ.get("GEMINI_API_KEY", "")).strip()
    if not api_key:
        return {
            "filename": filename,
            "format_detected": "dime_screenshot",
            "rows": [],
            "detected_cash_thb": None,
            "detected_cash_usd": None,
            "warnings": [
                "ต้องการ Gemini API Key เพื่ออ่านรูปแคปหน้าจออัตโนมัติ (หรือวิธีที่ไม่ต้องใช้ API Key: เปิดรูปบน iPhone/Mac → คัดลอกข้อความด้วย Live Text → วางในแท็บ Smart Paste ได้ทันที)"
            ],
        }

    ext = filename.lower().rsplit(".", 1)[-1] if "." in filename else "png"
    mime = "image/jpeg" if ext in ("jpg", "jpeg") else ("image/webp" if ext == "webp" else "image/png")
    b64 = base64.b64encode(image_bytes).decode("ascii")

    prompt = (
        "You are reading a screenshot from the Thai Dime! (KKP) investing app showing US stock holdings or order history. "
        "Extract every visible US stock position as strict JSON with keys: "
        '{"holdings": [{"ticker": "NVDA", "shares": 8.5, "avg_cost_usd": 112.40, "market_value_usd": 1259.70}], '
        '"cash_thb": null, "cash_usd_fcd": null}. '
        "If only market_value_usd and current price are shown, compute shares = market_value_usd / price. "
        "If avg_cost_usd is missing, use current price_usd. Return ONLY valid JSON without markdown fences."
    )

    url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key={api_key}"
    payload = {
        "contents": [
            {
                "parts": [
                    {"text": prompt},
                    {"inline_data": {"mime_type": mime, "data": b64}},
                ]
            }
        ],
        "generationConfig": {"temperature": 0.0, "responseMimeType": "application/json"},
    }

    try:
        resp = requests.post(url, json=payload, timeout=30)
        resp.raise_for_status()
        body = resp.json()
        raw_json = body["candidates"][0]["content"]["parts"][0]["text"]
        parsed = json.loads(raw_json)
    except Exception as exc:
        return {
            "filename": filename,
            "format_detected": "dime_screenshot",
            "rows": [],
            "detected_cash_thb": None,
            "detected_cash_usd": None,
            "warnings": [f"อ่านรูปด้วย Gemini Vision ไม่สำเร็จ: {exc}"],
        }

    today_str = date.today().isoformat()
    rows: list[ParsedImportRow] = []
    for item in parsed.get("holdings", []):
        tk = str(item.get("ticker", "")).strip().upper().replace("$", "")
        sh = float(item.get("shares") or 0)
        avg = float(item.get("avg_cost_usd") or 0)
        mv = float(item.get("market_value_usd") or 0)
        if not tk or sh <= 0:
            continue
        if avg <= 0 and mv > 0:
            avg = mv / sh
        if avg <= 0:
            continue
        amt_usd = round(sh * avg, 2)
        rows.append(
            ParsedImportRow(
                date=today_str,
                ticker=tk,
                action="HOLDING",
                shares=round(sh, 6),
                price_usd=round(avg, 4),
                amount_usd=amt_usd,
                amount_thb=round(amt_usd * default_fx, 2),
                fx_rate=default_fx,
                notes=f"Extracted from Dime! screenshot ({filename})",
            )
        )

    return {
        "filename": filename,
        "format_detected": "dime_screenshot",
        "rows": rows,
        "detected_cash_thb": parsed.get("cash_thb"),
        "detected_cash_usd": parsed.get("cash_usd_fcd"),
        "warnings": [] if rows else ["ไม่พบรายการหุ้น US ในรูปนี้ ลองครอปเฉพาะหน้าพอร์ตหุ้นอเมริกาในแอป Dime!"],
    }


def _dedupe_rows(rows: list[ParsedImportRow]) -> list[ParsedImportRow]:
    seen: set[tuple[str, str, str, float, float]] = set()
    out: list[ParsedImportRow] = []
    for r in rows:
        key = (r.date, r.ticker, r.action, round(r.shares, 4), round(r.price_usd, 2))
        if key not in seen:
            seen.add(key)
            out.append(r)
    return out
