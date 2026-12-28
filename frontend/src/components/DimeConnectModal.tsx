"use client";

import React, { useState } from "react";
import {
  Check,
  ClipboardPaste,
  FileUp,
  Mail,
  Plus,
  RefreshCw,
  Table2,
  Trash2,
  X,
} from "lucide-react";
import type {
  ImapSyncResponse,
  ImportPreviewResult,
  ParsedImportRow,
  PortfolioSnapshot,
} from "@/lib/types";
import { api, fmtUSD } from "@/lib/api";

interface Props {
  open: boolean;
  snapshot: PortfolioSnapshot;
  onClose: () => void;
  onSynced: () => void;
}

type ConnectChannel = "grid" | "paste" | "gmail" | "file";

interface DraftHoldingRow {
  ticker: string;
  shares: string;
  avg_cost_usd: string;
}

const POPULAR_US = ["NVDA", "MSFT", "GOOGL", "AMZN", "META", "AAPL", "TSLA", "PLTR", "VST", "MU", "APP", "LEU"];

const IMAP_PRESETS = [
  { label: "Gmail", host: "imap.gmail.com" },
  { label: "Outlook / Hotmail", host: "outlook.office365.com" },
  { label: "iCloud", host: "imap.mail.me.com" },
  { label: "Yahoo", host: "imap.mail.yahoo.com" },
];

function detectImapHost(email: string): string | null {
  const low = email.trim().toLowerCase();
  if (low.endsWith("@gmail.com") || low.endsWith("@googlemail.com")) return "imap.gmail.com";
  if (low.endsWith("@outlook.com") || low.endsWith("@hotmail.com") || low.endsWith("@live.com")) {
    return "outlook.office365.com";
  }
  if (low.endsWith("@icloud.com") || low.endsWith("@me.com") || low.endsWith("@mac.com")) {
    return "imap.mail.me.com";
  }
  if (low.endsWith("@yahoo.com") || low.endsWith("@yahoo.co.th")) return "imap.mail.yahoo.com";
  return null;
}

export default function DimeConnectModal({ open, snapshot, onClose, onSynced }: Props) {
  const [channel, setChannel] = useState<ConnectChannel>("gmail");

  const [rows, setRows] = useState<DraftHoldingRow[]>(() =>
    !snapshot.connection.is_sample && snapshot.holdings.length > 0
      ? snapshot.holdings.map((h) => ({
          ticker: h.ticker,
          shares: String(h.shares),
          avg_cost_usd: String(h.avg_cost_usd),
        }))
      : [
          { ticker: "", shares: "", avg_cost_usd: "" },
          { ticker: "", shares: "", avg_cost_usd: "" },
          { ticker: "", shares: "", avg_cost_usd: "" },
        ]
  );
  const [gridThbCash, setGridThbCash] = useState(
    snapshot.connection.is_sample ? "0" : String(snapshot.cash_thb)
  );
  const [gridUsdFcd, setGridUsdFcd] = useState(
    snapshot.connection.is_sample ? "0" : String(snapshot.cash_usd_fcd)
  );

  const [pasteText, setPasteText] = useState("");
  const [pastePreview, setPastePreview] = useState<ImportPreviewResult | null>(null);
  const [pasteReplace, setPasteReplace] = useState(true);

  const [imapEmail, setImapEmail] = useState(snapshot.connection.imap_email || "");
  const [imapPassword, setImapPassword] = useState("");
  const [imapHost, setImapHost] = useState(snapshot.connection.imap_host || "imap.gmail.com");
  const [imapPdfPw, setImapPdfPw] = useState("");
  const [imapDays, setImapDays] = useState(365);
  const [imapSaveCreds, setImapSaveCreds] = useState(true);
  const [imapAutoSync, setImapAutoSync] = useState(true);
  const [imapReplaceExisting, setImapReplaceExisting] = useState(snapshot.connection.is_sample);
  const [imapResult, setImapResult] = useState<ImapSyncResponse | null>(null);

  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [filePdfPw, setFilePdfPw] = useState("");
  const [geminiKey, setGeminiKey] = useState("");
  const [filePreview, setFilePreview] = useState<ImportPreviewResult | null>(null);
  const [fileReplace, setFileReplace] = useState(true);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  if (!open) return null;

  const isImageFile = (f: File | null) =>
    Boolean(f && /\.(png|jpe?g|webp|heic)$/i.test(f.name));
  const isPdfOrEml = (f: File | null) => Boolean(f && /\.(pdf|eml)$/i.test(f.name));

  const updateRow = (idx: number, field: keyof DraftHoldingRow, val: string) => {
    setRows((prev) =>
      prev.map((r, i) =>
        i === idx ? { ...r, [field]: field === "ticker" ? val.toUpperCase() : val } : r
      )
    );
  };

  const addQuickTicker = (tk: string) => {
    setRows((prev) => {
      const emptyIdx = prev.findIndex((r) => !r.ticker.trim());
      if (emptyIdx >= 0) {
        return prev.map((r, i) => (i === emptyIdx ? { ...r, ticker: tk } : r));
      }
      if (prev.some((r) => r.ticker.toUpperCase() === tk)) return prev;
      return [...prev, { ticker: tk, shares: "", avg_cost_usd: "" }];
    });
  };

  const handleSaveGrid = async () => {
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      const valid = rows
        .map((r) => ({
          ticker: r.ticker.trim().toUpperCase(),
          shares: Number(r.shares),
          avg_cost_usd: Number(r.avg_cost_usd),
          avg_fx_rate: snapshot.usd_thb_rate,
        }))
        .filter((r) => r.ticker && r.shares > 0 && r.avg_cost_usd > 0);

      if (valid.length === 0) {
        setError("กรุณากรอกอย่างน้อย 1 ตัวหุ้น พร้อมจำนวนหุ้นและต้นทุนเฉลี่ย (USD)");
        return;
      }

      const res = await api.bulkSaveDimeHoldings({
        holdings: valid,
        thb_balance: Math.max(0, Number(gridThbCash) || 0),
        usd_fcd_balance: Math.max(0, Number(gridUsdFcd) || 0),
        connection_method: "direct_dime_us",
      });
      setSuccess(`บันทึกพอร์ต Dime! US (${res.holdings_saved} หุ้น) เรียบร้อยแล้ว`);
      onSynced();
      setTimeout(() => onClose(), 650);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "บันทึกพอร์ตไม่สำเร็จ");
    } finally {
      setBusy(false);
    }
  };

  const handleParsePaste = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.smartPasteDime(pasteText);
      setPastePreview(res);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "อ่านข้อความไม่สำเร็จ");
    } finally {
      setBusy(false);
    }
  };

  const updateParsedRow = (
    setter: React.Dispatch<React.SetStateAction<ImportPreviewResult | null>>,
    idx: number,
    field: keyof ParsedImportRow,
    val: string
  ) => {
    setter((prev) => {
      if (!prev) return prev;
      const next = prev.rows.map((r, i) => {
        if (i !== idx) return r;
        if (field === "ticker") return { ...r, ticker: val.toUpperCase() };
        const n = Number(val) || 0;
        if (field === "shares") {
          return { ...r, shares: n, amount_usd: Number((n * r.price_usd).toFixed(2)) };
        }
        if (field === "price_usd") {
          return { ...r, price_usd: n, amount_usd: Number((r.shares * n).toFixed(2)) };
        }
        return r;
      });
      return { ...prev, rows: next };
    });
  };

  const handleCommitParsed = async (
    preview: ImportPreviewResult | null,
    replaceExisting: boolean,
    method: string
  ) => {
    if (!preview || preview.rows.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.commitImport(preview.rows, replaceExisting, false, {
        connection_method: method,
        cash_thb: preview.detected_cash_thb ?? null,
        cash_usd_fcd: preview.detected_cash_usd ?? null,
      });
      setSuccess(`เชื่อมต่อและนำเข้า ${res.rows_imported} รายการเข้าพอร์ต Dime! US แล้ว`);
      onSynced();
      setTimeout(() => onClose(), 700);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "นำเข้าข้อมูลไม่สำเร็จ");
    } finally {
      setBusy(false);
    }
  };

  const handleImapAction = async (commit: boolean) => {
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      const payload = {
        email_address: imapEmail.trim(),
        app_password: imapPassword.replace(/\s+/g, ""),
        imap_host: imapHost.trim() || "imap.gmail.com",
        pdf_password: imapPdfPw.trim(),
        lookback_days: imapDays,
        save_credentials: imapSaveCreds,
        enable_auto_sync: imapAutoSync,
        replace_existing: imapReplaceExisting,
      };
      const res = commit ? await api.imapSync(payload) : await api.imapPreview(payload);
      setImapResult(res);
      if (commit && res.status === "ok" && (res.committed || 0) > 0) {
        setSuccess(`ซิงก์คำสั่งซื้อขายจากอีเมล Dime! จำนวน ${res.committed} รายการเรียบร้อยแล้ว`);
        onSynced();
        setTimeout(() => onClose(), 800);
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "เชื่อมต่อ Gmail/IMAP ไม่สำเร็จ");
    } finally {
      setBusy(false);
    }
  };

  const handleFilePreview = async () => {
    if (!uploadFile) return;
    setBusy(true);
    setError(null);
    try {
      const res = isImageFile(uploadFile)
        ? await api.parseDimeScreenshot(uploadFile, geminiKey)
        : await api.previewImport(uploadFile, filePdfPw);
      setFilePreview(res);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "อ่านไฟล์ไม่สำเร็จ");
    } finally {
      setBusy(false);
    }
  };

  const channelTabs: { id: ConnectChannel; label: string; icon: React.ReactNode }[] = [
    { id: "gmail", label: "ซิงก์อีเมลอัตโนมัติ (IMAP)", icon: <Mail className="h-3.5 w-3.5" /> },
    { id: "grid", label: "กรอกพอร์ตจริง", icon: <Table2 className="h-3.5 w-3.5" /> },
    { id: "paste", label: "แปะข้อความ / Live Text", icon: <ClipboardPaste className="h-3.5 w-3.5" /> },
    { id: "file", label: "ไฟล์ PDF / EML / รูปแคป", icon: <FileUp className="h-3.5 w-3.5" /> },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 overflow-y-auto">
      <div className="w-full max-w-3xl rounded-lg border border-[#2E2E34] bg-[#111113] overflow-hidden my-auto">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#232327]">
          <div>
            <h2 className="text-base font-semibold text-[#F4F4F5]">
              ซิงก์พอร์ตหุ้น US จาก Dime!
            </h2>
            <p className="text-xs text-[#71717A] mt-0.5">
              ข้อมูลทั้งหมดเก็บไว้เฉพาะในฐานข้อมูลบนเครื่องของคุณเท่านั้น
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-md p-1.5 text-[#71717A] hover:bg-[#1C1C20] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex items-center gap-1 px-6 border-b border-[#232327] bg-[#0D0D0F] overflow-x-auto">
          {channelTabs.map((t) => (
            <button
              key={t.id}
              onClick={() => {
                setChannel(t.id);
                setError(null);
                setSuccess(null);
              }}
              className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2.5 text-xs font-medium whitespace-nowrap transition ${
                channel === t.id
                  ? "border-[#F4F4F5] text-[#F4F4F5]"
                  : "border-transparent text-[#71717A] hover:text-[#E4E4E7]"
              }`}
            >
              {t.icon}
              {t.label}
            </button>
          ))}
        </div>

        <div className="p-6 max-h-[72vh] overflow-y-auto space-y-4">
          {error && (
            <div className="rounded-md border border-[#3F1D21] bg-[#190F11] px-3.5 py-2.5 text-xs text-[#EF4444]">
              {error}
            </div>
          )}
          {success && (
            <div className="rounded-md border border-[#143529] bg-[#0D1E18] px-3.5 py-2.5 text-xs text-[#10B981] flex items-center gap-2">
              <Check className="h-4 w-4 shrink-0" />
              {success}
            </div>
          )}

          {channel === "gmail" && (
            <div className="space-y-4 text-xs">
              <div className="rounded-md border border-[#232327] bg-[#0D0D0F] p-3.5 text-[#A1A1AA] leading-relaxed space-y-1.5">
                <div>
                  เชื่อมต่อกับ<strong>อีเมลของคุณเอง</strong>ที่รับใบยืนยันซื้อขายจาก KKP / Dime! (รองรับ Gmail, Outlook, iCloud, Yahoo) ข้อมูลและรหัสผ่านจะเก็บไว้เฉพาะใน SQLite บนเครื่องของคุณเท่านั้น
                </div>
                <div className="text-[11px] text-[#71717A]">
                  สำหรับ Gmail: เปิด 2-Step Verification แล้วสร้าง <strong>App Password 16 หลัก</strong> ที่{" "}
                  <a
                    href="https://myaccount.google.com/apppasswords"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[#10B981] underline hover:text-[#34D399]"
                  >
                    myaccount.google.com/apppasswords
                  </a>{" "}
                  (วางพร้อมเว้นวรรคได้ ระบบตัดช่องว่างให้อัตโนมัติ)
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-[#71717A] mr-1">ผู้ให้บริการอีเมล:</span>
                {IMAP_PRESETS.map((p) => (
                  <button
                    key={p.host}
                    type="button"
                    onClick={() => setImapHost(p.host)}
                    className={`rounded border px-2 py-0.5 text-[11px] transition ${
                      imapHost === p.host
                        ? "border-[#F4F4F5] bg-[#F4F4F5] text-[#0A0A0B] font-medium"
                        : "border-[#232327] bg-[#161619] text-[#A1A1AA] hover:text-white"
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] text-[#A1A1AA] mb-1">อีเมลของคุณที่ผูกกับ Dime!</label>
                  <input
                    type="email"
                    placeholder="you@gmail.com"
                    value={imapEmail}
                    onChange={(e) => {
                      const val = e.target.value;
                      setImapEmail(val);
                      const detected = detectImapHost(val);
                      if (detected) setImapHost(detected);
                    }}
                    className="w-full rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-3 py-2 text-[#F4F4F5]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[#A1A1AA] mb-1">
                    App Password (16 หลัก)
                    {snapshot.connection.has_imap_password && " · บันทึกไว้แล้ว"}
                  </label>
                  <input
                    type="password"
                    placeholder="xxxx xxxx xxxx xxxx"
                    value={imapPassword}
                    onChange={(e) => setImapPassword(e.target.value)}
                    className="w-full rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-3 py-2 text-[#F4F4F5]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[#A1A1AA] mb-1">
                    รหัสเปิด PDF KKP (วันเดือนปีเกิด 8 หลัก พ.ศ. หรือ ค.ศ.)
                  </label>
                  <input
                    type="password"
                    placeholder="เช่น 01012535 หรือ 01011992"
                    value={imapPdfPw}
                    onChange={(e) => setImapPdfPw(e.target.value)}
                    className="w-full rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-3 py-2 text-[#F4F4F5]"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] text-[#A1A1AA] mb-1">IMAP Host</label>
                    <input
                      type="text"
                      value={imapHost}
                      onChange={(e) => setImapHost(e.target.value)}
                      className="w-full rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-2.5 py-2 text-[#F4F4F5]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#A1A1AA] mb-1">ย้อนหลัง (วัน)</label>
                    <input
                      type="number"
                      min={7}
                      max={1825}
                      value={imapDays}
                      onChange={(e) => setImapDays(Number(e.target.value) || 365)}
                      className="w-full rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-2.5 py-2 text-[#F4F4F5] num"
                    />
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap gap-4 text-[#A1A1AA]">
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={imapSaveCreds}
                    onChange={(e) => setImapSaveCreds(e.target.checked)}
                    className="accent-[#10B981]"
                  />
                  จำการตั้งค่าไว้ในเครื่องนี้
                </label>
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={imapAutoSync}
                    onChange={(e) => setImapAutoSync(e.target.checked)}
                    className="accent-[#10B981]"
                  />
                  เปิดซิงก์อัตโนมัติทุกวัน 20:00 น. และปุ่มซิงก์อีเมล
                </label>
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={imapReplaceExisting}
                    onChange={(e) => setImapReplaceExisting(e.target.checked)}
                    className="accent-[#10B981]"
                  />
                  แทนที่พอร์ตเดิมทั้งหมด (แนะนำตอนเชื่อมครั้งแรกจาก Demo)
                </label>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() => handleImapAction(false)}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[#2E2E34] px-4 py-2 font-medium text-[#E4E4E7] hover:bg-[#1C1C20] disabled:opacity-50"
                >
                  {busy && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
                  ทดสอบค้นหาอีเมล Dime!
                </button>
                <button
                  onClick={() => handleImapAction(true)}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[#F4F4F5] px-4 py-2 font-medium text-[#0A0A0B] hover:bg-white disabled:opacity-50"
                >
                  ซิงก์และบันทึกทันที
                </button>
              </div>

              {imapResult && (
                <div className="rounded-md border border-[#232327] bg-[#0D0D0F] p-3.5 space-y-2">
                  <div className="font-semibold text-[#F4F4F5]">
                    สแกนอีเมล KKP/Dime! {imapResult.emails_scanned} ฉบับ · พบ{" "}
                    {imapResult.rows.length} รายการ
                  </div>
                  {imapResult.warnings.map((w, i) => (
                    <div key={i} className="text-[11px] text-[#F59E0B]">
                      • {w}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {channel === "grid" && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-[#71717A] mr-1">เพิ่มเร็ว:</span>
                {POPULAR_US.map((tk) => (
                  <button
                    key={tk}
                    type="button"
                    onClick={() => addQuickTicker(tk)}
                    className="rounded border border-[#232327] bg-[#161619] px-2 py-0.5 text-[11px] font-medium text-[#E4E4E7] hover:border-[#52525B]"
                  >
                    + {tk}
                  </button>
                ))}
              </div>

              <div className="rounded-md border border-[#232327] overflow-hidden">
                <table className="w-full text-xs">
                  <thead className="bg-[#0D0D0F] border-b border-[#232327] text-[11px] text-[#71717A]">
                    <tr>
                      <th className="px-3 py-2 text-left">Ticker</th>
                      <th className="px-3 py-2 text-right">Shares</th>
                      <th className="px-3 py-2 text-right">Avg Cost (USD)</th>
                      <th className="px-2 py-2 w-10"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1C1C20]">
                    {rows.map((r, idx) => (
                      <tr key={idx}>
                        <td className="px-3 py-1.5">
                          <input
                            type="text"
                            placeholder="NVDA"
                            value={r.ticker}
                            onChange={(e) => updateRow(idx, "ticker", e.target.value)}
                            className="w-full rounded border border-[#2E2E34] bg-[#0A0A0B] px-2 py-1.5 text-xs font-semibold uppercase text-[#F4F4F5]"
                          />
                        </td>
                        <td className="px-3 py-1.5">
                          <input
                            type="number"
                            step="0.0001"
                            value={r.shares}
                            onChange={(e) => updateRow(idx, "shares", e.target.value)}
                            className="w-full rounded border border-[#2E2E34] bg-[#0A0A0B] px-2 py-1.5 text-right text-xs num text-[#F4F4F5]"
                          />
                        </td>
                        <td className="px-3 py-1.5">
                          <input
                            type="number"
                            step="0.01"
                            value={r.avg_cost_usd}
                            onChange={(e) => updateRow(idx, "avg_cost_usd", e.target.value)}
                            className="w-full rounded border border-[#2E2E34] bg-[#0A0A0B] px-2 py-1.5 text-right text-xs num text-[#F4F4F5]"
                          />
                        </td>
                        <td className="px-2 py-1.5 text-center">
                          <button
                            type="button"
                            onClick={() => setRows((prev) => prev.filter((_, i) => i !== idx))}
                            className="text-[#52525B] hover:text-[#EF4444]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <button
                type="button"
                onClick={() =>
                  setRows((prev) => [...prev, { ticker: "", shares: "", avg_cost_usd: "" }])
                }
                className="inline-flex items-center gap-1 text-xs text-[#A1A1AA] hover:text-white"
              >
                <Plus className="h-3.5 w-3.5" /> เพิ่มแถวหุ้น
              </button>

              <div className="grid grid-cols-2 gap-4 pt-2 border-t border-[#232327] text-xs">
                <div>
                  <label className="block text-[11px] text-[#A1A1AA] mb-1">THB Wallet</label>
                  <input
                    type="number"
                    value={gridThbCash}
                    onChange={(e) => setGridThbCash(e.target.value)}
                    className="w-full rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-3 py-2 num text-[#F4F4F5]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[#A1A1AA] mb-1">USD FCD ($)</label>
                  <input
                    type="number"
                    value={gridUsdFcd}
                    onChange={(e) => setGridUsdFcd(e.target.value)}
                    className="w-full rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-3 py-2 num text-[#F4F4F5]"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  onClick={onClose}
                  className="rounded-md border border-[#2E2E34] px-4 py-2 text-xs text-[#A1A1AA]"
                >
                  ยกเลิก
                </button>
                <button
                  onClick={handleSaveGrid}
                  disabled={busy}
                  className="rounded-md bg-[#F4F4F5] px-5 py-2 text-xs font-medium text-[#0A0A0B] hover:bg-white disabled:opacity-50"
                >
                  {busy ? "กำลังบันทึก..." : "บันทึกพอร์ต"}
                </button>
              </div>
            </div>
          )}

          {channel === "paste" && (
            <div className="space-y-4">
              <textarea
                rows={6}
                placeholder={`NVDA 5.0000 120.00\nMSFT 2.0000 410.00\nหรือวางข้อความที่คัดลอกจากแคปหน้าจอแอป Dime!`}
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                className="w-full rounded-md border border-[#2E2E34] bg-[#0A0A0B] p-3 text-xs mono-num text-[#F4F4F5]"
              />
              <button
                onClick={handleParsePaste}
                disabled={busy || !pasteText.trim()}
                className="rounded-md bg-[#F4F4F5] px-4 py-2 text-xs font-medium text-[#0A0A0B] hover:bg-white disabled:opacity-50"
              >
                {busy ? "กำลังแยกข้อมูล..." : "อ่านรายการหุ้น"}
              </button>

              {pastePreview && (
                <div className="rounded-md border border-[#232327] bg-[#0D0D0F] p-4 space-y-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-[#F4F4F5]">
                      พบ {pastePreview.rows.length} รายการ
                    </span>
                    <label className="flex items-center gap-1.5 text-[11px] text-[#A1A1AA]">
                      <input
                        type="checkbox"
                        checked={pasteReplace}
                        onChange={(e) => setPasteReplace(e.target.checked)}
                        className="accent-[#10B981]"
                      />
                      แทนที่พอร์ตเดิมทั้งหมด
                    </label>
                  </div>
                  {pastePreview.rows.length > 0 && (
                    <>
                      <div className="rounded border border-[#232327] overflow-hidden">
                        <table className="w-full text-[11px]">
                          <thead className="bg-[#111113] text-[#71717A] border-b border-[#232327]">
                            <tr>
                              <th className="px-2.5 py-1.5 text-left">Ticker</th>
                              <th className="px-2.5 py-1.5 text-right">Shares</th>
                              <th className="px-2.5 py-1.5 text-right">Avg Cost</th>
                              <th className="px-2.5 py-1.5 text-right">Total USD</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#1C1C20]">
                            {pastePreview.rows.map((r, i) => (
                              <tr key={i}>
                                <td className="px-2.5 py-1.5 font-semibold text-[#F4F4F5]">
                                  {r.ticker}
                                </td>
                                <td className="px-2.5 py-1 text-right">
                                  <input
                                    type="number"
                                    step="0.0001"
                                    value={r.shares}
                                    onChange={(e) =>
                                      updateParsedRow(setPastePreview, i, "shares", e.target.value)
                                    }
                                    className="w-24 rounded border border-[#2E2E34] bg-[#0A0A0B] px-1.5 py-0.5 text-right num text-[#F4F4F5]"
                                  />
                                </td>
                                <td className="px-2.5 py-1 text-right">
                                  <input
                                    type="number"
                                    step="0.01"
                                    value={r.price_usd}
                                    onChange={(e) =>
                                      updateParsedRow(
                                        setPastePreview,
                                        i,
                                        "price_usd",
                                        e.target.value
                                      )
                                    }
                                    className="w-24 rounded border border-[#2E2E34] bg-[#0A0A0B] px-1.5 py-0.5 text-right num text-[#F4F4F5]"
                                  />
                                </td>
                                <td className="px-2.5 py-1.5 text-right num text-[#A1A1AA]">
                                  {fmtUSD(r.amount_usd)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <button
                        onClick={() =>
                          handleCommitParsed(pastePreview, pasteReplace, "smart_paste")
                        }
                        disabled={busy}
                        className="rounded-md bg-[#10B981] px-4 py-2 text-xs font-medium text-[#052016]"
                      >
                        ยืนยันนำเข้า {pastePreview.rows.length} รายการ
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          )}

          {channel === "file" && (
            <div className="space-y-4 text-xs">
              <div className="text-[#A1A1AA]">
                รองรับไฟล์ Dime! Monthly Statement (.pdf), Confirmation Note (.pdf / .eml), CSV หรือรูปแคปหน้าจอ (.png/.jpg)
              </div>
              <input
                type="file"
                accept=".pdf,.eml,.csv,.png,.jpg,.jpeg,.webp"
                onChange={(e) => {
                  setUploadFile(e.target.files?.[0] || null);
                  setFilePreview(null);
                }}
                className="block w-full text-xs text-[#A1A1AA] file:mr-3 file:rounded-md file:border file:border-[#2E2E34] file:bg-[#18181B] file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-[#F4F4F5]"
              />
              {isPdfOrEml(uploadFile) && (
                <input
                  type="password"
                  placeholder="รหัสเปิดไฟล์ PDF (DDMMYYYY พ.ศ. หรือ ค.ศ.)"
                  value={filePdfPw}
                  onChange={(e) => setFilePdfPw(e.target.value)}
                  className="w-full rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-3 py-2 text-[#F4F4F5]"
                />
              )}
              {isImageFile(uploadFile) && (
                <input
                  type="password"
                  placeholder="Gemini API Key (สำหรับอ่านรูปแคปหน้าจอ)"
                  value={geminiKey}
                  onChange={(e) => setGeminiKey(e.target.value)}
                  className="w-full rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-3 py-2 text-[#F4F4F5]"
                />
              )}
              <button
                onClick={handleFilePreview}
                disabled={busy || !uploadFile}
                className="rounded-md bg-[#F4F4F5] px-4 py-2 font-medium text-[#0A0A0B] hover:bg-white disabled:opacity-50"
              >
                {busy ? "กำลังอ่านไฟล์..." : "ตรวจสอบรายการในไฟล์"}
              </button>

              {filePreview && (
                <div className="rounded-md border border-[#232327] bg-[#0D0D0F] p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-[#F4F4F5]">
                      พบ {filePreview.rows.length} รายการ
                    </span>
                    <label className="flex items-center gap-1.5 text-[11px] text-[#A1A1AA]">
                      <input
                        type="checkbox"
                        checked={fileReplace}
                        onChange={(e) => setFileReplace(e.target.checked)}
                        className="accent-[#10B981]"
                      />
                      แทนที่พอร์ตเดิมทั้งหมด
                    </label>
                  </div>
                  {filePreview.rows.length > 0 && (
                    <button
                      onClick={() =>
                        handleCommitParsed(
                          filePreview,
                          fileReplace,
                          isImageFile(uploadFile) ? "screenshot" : "pdf_csv"
                        )
                      }
                      disabled={busy}
                      className="rounded-md bg-[#10B981] px-4 py-2 font-medium text-[#052016]"
                    >
                      ยืนยันนำเข้า {filePreview.rows.length} รายการ
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
