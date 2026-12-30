"use client";

import React, { useEffect, useState } from "react";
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
import { api, fmtUSD, openExternalLink } from "@/lib/api";
import { pushBackHandler } from "@/lib/backNav";

interface Props {
  open: boolean;
  snapshot: PortfolioSnapshot;
  onClose: () => void;
  onSynced: () => void;
}

type ConnectChannel = "gmail" | "grid" | "paste" | "file";

interface DraftHoldingRow {
  ticker: string;
  shares: string;
  avg_cost_usd: string;
}

const POPULAR_US = ["NVDA", "MSFT", "GOOGL", "AMZN", "META", "AAPL", "TSLA", "PLTR", "VST", "MU"];

const IMAP_PRESETS = [
  { label: "Gmail", host: "imap.gmail.com" },
  { label: "Outlook", host: "outlook.office365.com" },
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
  const [imapDaysInput, setImapDaysInput] = useState("1825");
  const [imapSaveCreds, setImapSaveCreds] = useState(true);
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

  useEffect(() => {
    if (!open) return;
    return pushBackHandler(() => {
      onClose();
      return true;
    });
  }, [open, onClose]);

  if (!open) return null;

  const isImageFile = (f: File | null) => Boolean(f && /\.(png|jpe?g|webp|heic)$/i.test(f.name));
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
        setError("กรุณากรอกอย่างน้อย 1 หุ้น");
        return;
      }

      const res = await api.bulkSaveDimeHoldings({
        holdings: valid,
        thb_balance: Math.max(0, Number(gridThbCash) || 0),
        usd_fcd_balance: Math.max(0, Number(gridUsdFcd) || 0),
        connection_method: "direct_dime_us",
      });
      setSuccess(`บันทึก ${res.holdings_saved} หุ้นแล้ว`);
      onSynced();
      setTimeout(() => onClose(), 600);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "บันทึกไม่สำเร็จ");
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
      setSuccess(`นำเข้า ${res.rows_imported} รายการแล้ว`);
      onSynced();
      setTimeout(() => onClose(), 650);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "นำเข้าไม่สำเร็จ");
    } finally {
      setBusy(false);
    }
  };

  const handleImapAction = async (commit: boolean) => {
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      const parsedDays = Math.max(7, Math.min(3650, Number.parseInt(imapDaysInput, 10) || 365));
      setImapDaysInput(String(parsedDays));
      const payload = {
        email_address: imapEmail.trim(),
        app_password: imapPassword.replace(/\s+/g, ""),
        imap_host: imapHost.trim() || "imap.gmail.com",
        pdf_password: imapPdfPw.trim(),
        lookback_days: parsedDays,
        save_credentials: imapSaveCreds,
        enable_auto_sync: true,
        replace_existing: imapReplaceExisting,
      };
      const res = commit ? await api.imapSync(payload) : await api.imapPreview(payload);
      setImapResult(res);
      if (res.status !== "ok") {
        setError(res.warnings[0] || "เชื่อมต่ออีเมลไม่สำเร็จ");
      } else if (commit && (res.committed || 0) > 0) {
        const stmtHint = res.statement_anchor_date ? ` · Statement ${res.statement_anchor_date}` : "";
        setSuccess(`ซิงก์ ${res.committed} รายการแล้ว${stmtHint}`);
        onSynced();
        setTimeout(() => onClose(), 850);
      } else if (commit && (res.skipped_already_synced || 0) > 0 && res.emails_scanned === 0) {
        setSuccess(`อัปเดตล่าสุดแล้ว ไม่มีเมลใหม่ (ข้าม ${res.skipped_already_synced} ฉบับเดิม)`);
        onSynced();
        setTimeout(() => onClose(), 900);
      } else if (commit && res.rows.length > 0) {
        setSuccess(`ข้อมูลล่าสุดแล้ว (พบ ${res.rows.length} รายการ ไม่มีรายการใหม่)`);
        onSynced();
        setTimeout(() => onClose(), 900);
      } else if (res.rows.length === 0) {
        setError(
          res.warnings[0] ||
            `สแกน ${res.emails_scanned} ฉบับ แต่ไม่พบรายการหุ้น US (เช็กรหัสเปิด PDF 8 หลักวันเกิด หรือลองเลือก "ทั้งหมด")`
        );
      } else {
        setSuccess(`พบ ${res.rows.length} รายการจาก ${res.emails_scanned} อีเมล — กด "ซิงก์และบันทึก" ได้เลย`);
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "เชื่อมต่ออีเมลไม่สำเร็จ");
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
    { id: "gmail", label: "อีเมล", icon: <Mail className="h-3.5 w-3.5" /> },
    { id: "grid", label: "กรอกเอง", icon: <Table2 className="h-3.5 w-3.5" /> },
    { id: "paste", label: "แปะข้อความ", icon: <ClipboardPaste className="h-3.5 w-3.5" /> },
    { id: "file", label: "ไฟล์ / รูป", icon: <FileUp className="h-3.5 w-3.5" /> },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 sm:p-4 overflow-y-auto">
      <div className="w-full max-w-2xl rounded-t-2xl sm:rounded-2xl border border-white/[0.08] bg-[#151615] overflow-hidden sm:my-auto max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/[0.06] shrink-0">
          <h2 className="text-[15px] font-semibold text-[#F3F2EE]">เชื่อมข้อมูลพอร์ต Dime!</h2>
          <button
            onClick={onClose}
            aria-label="ปิด"
            className="rounded-full p-1.5 text-[#8E8C85] hover:bg-white/[0.06] hover:text-[#F3F2EE]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid grid-cols-4 border-b border-white/[0.06] bg-[#101110] shrink-0">
          {channelTabs.map((t) => (
            <button
              key={t.id}
              onClick={() => {
                setChannel(t.id);
                setError(null);
                setSuccess(null);
              }}
              className={`flex items-center justify-center gap-1.5 border-b-2 py-3 text-[13px] font-medium transition ${
                channel === t.id
                  ? "border-[#F3F2EE] text-[#F3F2EE]"
                  : "border-transparent text-[#8E8C85]"
              }`}
            >
              {t.icon}
              {t.label}
            </button>
          ))}
        </div>

        <div className="p-5 overflow-y-auto space-y-4 text-[14px]">
          {error && (
            <div className="rounded-xl border border-[#E87166]/25 bg-[#E87166]/10 px-3.5 py-2.5 text-[13px] text-[#E87166]">
              {error}
            </div>
          )}
          {success && (
            <div className="rounded-xl border border-[#4CC38A]/25 bg-[#4CC38A]/10 px-3.5 py-2.5 text-[13px] text-[#4CC38A] flex items-center gap-2">
              <Check className="h-4 w-4 shrink-0" />
              {success}
            </div>
          )}

          {channel === "gmail" && (
            <div className="space-y-3.5">
              <div className="flex flex-wrap gap-1.5">
                {IMAP_PRESETS.map((p) => (
                  <button
                    key={p.host}
                    type="button"
                    onClick={() => setImapHost(p.host)}
                    className={`rounded-full border px-3 py-1 text-[12px] transition ${
                      imapHost === p.host
                        ? "border-[#F3F2EE] bg-[#F3F2EE] text-[#0D0E0D] font-medium"
                        : "border-white/[0.08] bg-[#1C1E1C] text-[#8E8C85]"
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[12px] text-[#8E8C85] mb-1">อีเมล</label>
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
                    className="w-full rounded-xl border border-white/[0.08] bg-[#0D0E0D] px-3 py-2.5 text-[#F3F2EE]"
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <label className="text-[12px] text-[#8E8C85]">
                      App Password {snapshot.connection.has_imap_password && "· บันทึกแล้ว"}
                    </label>
                    <div className="flex items-center gap-2.5">
                      <a
                        href="https://myaccount.google.com/signinoptions/two-step-verification"
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => {
                          if (api.isNativeAndroid()) {
                            e.preventDefault();
                            openExternalLink(
                              "https://myaccount.google.com/signinoptions/two-step-verification"
                            );
                          }
                        }}
                        className="text-[11px] text-[#8E8C85] underline hover:text-[#F3F2EE]"
                      >
                        เปิด 2-Step
                      </a>
                      <a
                        href="https://myaccount.google.com/apppasswords"
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => {
                          if (api.isNativeAndroid()) {
                            e.preventDefault();
                            openExternalLink("https://myaccount.google.com/apppasswords");
                          }
                        }}
                        className="text-[11px] text-[#4CC38A] underline"
                      >
                        สร้างรหัส
                      </a>
                    </div>
                  </div>
                  <input
                    type="password"
                    placeholder="16 หลัก (ไม่ใช่รหัสผ่านปกติ)"
                    value={imapPassword}
                    onChange={(e) => setImapPassword(e.target.value)}
                    className="w-full rounded-xl border border-white/[0.08] bg-[#0D0E0D] px-3 py-2.5 text-[#F3F2EE]"
                  />
                  <p className="mt-1.5 text-[11px] leading-snug text-[#8E8C85]">
                    ถ้า Google ขึ้น Not available ให้เปิด 2-Step Verification ก่อน (หรือเลือกแท็บ{" "}
                    <button
                      type="button"
                      onClick={() => setChannel("file")}
                      className="text-[#F3F2EE] underline"
                    >
                      ไฟล์ / รูป
                    </button>{" "}
                    แทนได้เลย)
                  </p>
                </div>
                <div>
                  <label className="block text-[12px] text-[#8E8C85] mb-1">
                    รหัสเปิด PDF (วันเกิด 8 หลัก พ.ศ./ค.ศ.)
                  </label>
                  <input
                    type="password"
                    placeholder="DDMMYYYY"
                    value={imapPdfPw}
                    onChange={(e) => setImapPdfPw(e.target.value)}
                    className="w-full rounded-xl border border-white/[0.08] bg-[#0D0E0D] px-3 py-2.5 text-[#F3F2EE]"
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[12px] text-[#8E8C85]">ย้อนหลัง (วัน)</label>
                    <div className="flex items-center gap-1">
                      {[
                        { d: 365, label: "1Y" },
                        { d: 730, label: "2Y" },
                        { d: 1825, label: "ทั้งหมด" },
                      ].map((opt) => (
                        <button
                          key={opt.d}
                          type="button"
                          onClick={() => setImapDaysInput(String(opt.d))}
                          className={`rounded-md px-1.5 py-0.5 text-[11px] num ${
                            imapDaysInput === String(opt.d)
                              ? "bg-[#F3F2EE] text-[#0D0E0D] font-semibold"
                              : "bg-[#1C1E1C] text-[#8E8C85]"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <input
                    type="text"
                    inputMode="numeric"
                    placeholder="365"
                    value={imapDaysInput}
                    onChange={(e) => setImapDaysInput(e.target.value.replace(/[^\d]/g, ""))}
                    onBlur={() => {
                      const n = Math.max(7, Math.min(3650, Number.parseInt(imapDaysInput, 10) || 365));
                      setImapDaysInput(String(n));
                    }}
                    className="w-full rounded-xl border border-white/[0.08] bg-[#0D0E0D] px-3 py-2.5 text-[#F3F2EE] num"
                  />
                </div>
              </div>

              <div className="flex flex-wrap gap-4 text-[13px] text-[#C5C2BA]">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={imapSaveCreds}
                    onChange={(e) => setImapSaveCreds(e.target.checked)}
                    className="accent-[#4CC38A]"
                  />
                  จำไว้ในเครื่องนี้
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={imapReplaceExisting}
                    onChange={(e) => setImapReplaceExisting(e.target.checked)}
                    className="accent-[#4CC38A]"
                  />
                  ซิงก์ใหม่ทั้งหมด (รีเซ็ตและเทียบยอดใหม่)
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  onClick={() => handleImapAction(false)}
                  disabled={busy}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#1C1E1C] py-2.5 font-medium text-[#F3F2EE] disabled:opacity-50"
                >
                  {busy && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
                  ทดสอบ
                </button>
                <button
                  onClick={() => handleImapAction(true)}
                  disabled={busy}
                  className="rounded-xl bg-[#F3F2EE] py-2.5 font-semibold text-[#0D0E0D] disabled:opacity-50"
                >
                  ซิงก์และบันทึก
                </button>
              </div>

              {imapResult && (
                <div className="rounded-xl border border-white/[0.06] bg-[#101110] p-3.5 space-y-1.5">
                  <div className="font-medium text-[#F3F2EE]">
                    อ่านเมลใหม่ {imapResult.emails_scanned} ฉบับ
                    {(imapResult.skipped_already_synced || 0) > 0 && (
                      <span className="text-[#8E8C85]">
                        {" "}· ข้าม {imapResult.skipped_already_synced} ฉบับเดิม
                      </span>
                    )}
                    {" "}· พบ {imapResult.rows.length} รายการ
                  </div>
                  {imapResult.statement_anchor_date && (
                    <div className="text-[12px] text-[#4CC38A]">
                      อ้างอิง Monthly Statement ล่าสุด: {imapResult.statement_anchor_date}
                    </div>
                  )}
                  {imapResult.matched_subjects.length > 0 && (
                    <div className="text-[11px] text-[#8E8C85] space-y-0.5">
                      {imapResult.matched_subjects.slice(0, 3).map((subj, i) => (
                        <div key={i} className="truncate">
                          · {subj}
                        </div>
                      ))}
                    </div>
                  )}
                  {imapResult.warnings.map((w, i) => (
                    <div key={i} className="text-[12px] text-[#D9A74A]">
                      • {w}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {channel === "grid" && (
            <div className="space-y-3.5">
              <div className="flex flex-wrap gap-1.5">
                {POPULAR_US.map((tk) => (
                  <button
                    key={tk}
                    type="button"
                    onClick={() => addQuickTicker(tk)}
                    className="rounded-full border border-white/[0.08] bg-[#1C1E1C] px-2.5 py-1 text-[12px] text-[#F3F2EE]"
                  >
                    + {tk}
                  </button>
                ))}
              </div>

              <div className="space-y-2">
                {rows.map((r, idx) => (
                  <div key={idx} className="grid grid-cols-12 gap-1.5 items-center">
                    <input
                      type="text"
                      placeholder="หุ้น"
                      value={r.ticker}
                      onChange={(e) => updateRow(idx, "ticker", e.target.value)}
                      className="col-span-3 rounded-xl border border-white/[0.08] bg-[#0D0E0D] px-2.5 py-2.5 font-semibold uppercase text-[#F3F2EE]"
                    />
                    <input
                      type="number"
                      step="0.0001"
                      placeholder="จำนวน"
                      value={r.shares}
                      onChange={(e) => updateRow(idx, "shares", e.target.value)}
                      className="col-span-4 rounded-xl border border-white/[0.08] bg-[#0D0E0D] px-2.5 py-2.5 text-right num text-[#F3F2EE]"
                    />
                    <input
                      type="number"
                      step="0.01"
                      placeholder="ต้นทุน $"
                      value={r.avg_cost_usd}
                      onChange={(e) => updateRow(idx, "avg_cost_usd", e.target.value)}
                      className="col-span-4 rounded-xl border border-white/[0.08] bg-[#0D0E0D] px-2.5 py-2.5 text-right num text-[#F3F2EE]"
                    />
                    <button
                      type="button"
                      onClick={() => setRows((prev) => prev.filter((_, i) => i !== idx))}
                      aria-label="ลบแถว"
                      className="col-span-1 flex justify-center text-[#5D5B55] hover:text-[#E87166]"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>

              <button
                type="button"
                onClick={() =>
                  setRows((prev) => [...prev, { ticker: "", shares: "", avg_cost_usd: "" }])
                }
                className="inline-flex items-center gap-1.5 text-[13px] text-[#C5C2BA] hover:text-[#F3F2EE]"
              >
                <Plus className="h-4 w-4" /> เพิ่มแถว
              </button>

              <div className="grid grid-cols-2 gap-3 pt-2 border-t border-white/[0.06]">
                <div>
                  <label className="block text-[12px] text-[#8E8C85] mb-1">THB Wallet</label>
                  <input
                    type="number"
                    value={gridThbCash}
                    onChange={(e) => setGridThbCash(e.target.value)}
                    className="w-full rounded-xl border border-white/[0.08] bg-[#0D0E0D] px-3 py-2.5 num text-[#F3F2EE]"
                  />
                </div>
                <div>
                  <label className="block text-[12px] text-[#8E8C85] mb-1">USD FCD ($)</label>
                  <input
                    type="number"
                    value={gridUsdFcd}
                    onChange={(e) => setGridUsdFcd(e.target.value)}
                    className="w-full rounded-xl border border-white/[0.08] bg-[#0D0E0D] px-3 py-2.5 num text-[#F3F2EE]"
                  />
                </div>
              </div>

              <button
                onClick={handleSaveGrid}
                disabled={busy}
                className="w-full rounded-xl bg-[#F3F2EE] py-3 font-semibold text-[#0D0E0D] disabled:opacity-50"
              >
                {busy ? "กำลังบันทึก..." : "บันทึกพอร์ต"}
              </button>
            </div>
          )}

          {channel === "paste" && (
            <div className="space-y-3.5">
              <textarea
                rows={5}
                placeholder={`NVDA 5.0 120.00\nMSFT 2.0 410.00\nหรือวางข้อความที่คัดลอกจากหน้าพอร์ต Dime!`}
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                className="w-full rounded-xl border border-white/[0.08] bg-[#0D0E0D] p-3 mono-num text-[#F3F2EE]"
              />
              <button
                onClick={handleParsePaste}
                disabled={busy || !pasteText.trim()}
                className="w-full rounded-xl bg-[#F3F2EE] py-3 font-semibold text-[#0D0E0D] disabled:opacity-50"
              >
                {busy ? "กำลังอ่าน..." : "อ่านรายการ"}
              </button>

              {pastePreview && (
                <div className="rounded-xl border border-white/[0.06] bg-[#101110] p-3.5 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-[#F3F2EE]">
                      พบ {pastePreview.rows.length} รายการ
                    </span>
                    <label className="flex items-center gap-1.5 text-[12px] text-[#C5C2BA]">
                      <input
                        type="checkbox"
                        checked={pasteReplace}
                        onChange={(e) => setPasteReplace(e.target.checked)}
                        className="accent-[#4CC38A]"
                      />
                      แทนที่พอร์ตเดิม
                    </label>
                  </div>
                  {pastePreview.warnings.map((w, i) => (
                    <div key={i} className="text-[12px] text-[#D9A74A]">
                      • {w}
                    </div>
                  ))}
                  {pastePreview.rows.length > 0 && (
                    <>
                      <div className="space-y-1.5">
                        {pastePreview.rows.map((r, i) => (
                          <div key={i} className="flex items-center justify-between gap-2 text-[12px] num">
                            <span className="font-semibold text-[#F3F2EE] w-14">{r.ticker}</span>
                            <input
                              type="number"
                              step="0.0001"
                              value={r.shares}
                              onChange={(e) =>
                                updateParsedRow(setPastePreview, i, "shares", e.target.value)
                              }
                              className="w-20 rounded-lg border border-white/[0.08] bg-[#151615] px-2 py-1 text-right text-[#F3F2EE]"
                            />
                            <input
                              type="number"
                              step="0.01"
                              value={r.price_usd}
                              onChange={(e) =>
                                updateParsedRow(setPastePreview, i, "price_usd", e.target.value)
                              }
                              className="w-20 rounded-lg border border-white/[0.08] bg-[#151615] px-2 py-1 text-right text-[#F3F2EE]"
                            />
                            <span className="text-[#8E8C85]">{fmtUSD(r.amount_usd)}</span>
                          </div>
                        ))}
                      </div>
                      <button
                        onClick={() => handleCommitParsed(pastePreview, pasteReplace, "smart_paste")}
                        disabled={busy}
                        className="w-full rounded-xl bg-[#4CC38A] py-2.5 font-semibold text-[#0B1B12]"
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
            <div className="space-y-3.5">
              <input
                type="file"
                accept=".pdf,.eml,.csv,.png,.jpg,.jpeg,.webp"
                onChange={(e) => {
                  setUploadFile(e.target.files?.[0] || null);
                  setFilePreview(null);
                }}
                className="block w-full text-[13px] text-[#8E8C85] file:mr-3 file:rounded-xl file:border file:border-white/[0.08] file:bg-[#1C1E1C] file:px-3.5 file:py-2 file:text-[13px] file:font-medium file:text-[#F3F2EE]"
              />
              {isPdfOrEml(uploadFile) && (
                <input
                  type="password"
                  placeholder="รหัสเปิด PDF (DDMMYYYY พ.ศ. หรือ ค.ศ.)"
                  value={filePdfPw}
                  onChange={(e) => setFilePdfPw(e.target.value)}
                  className="w-full rounded-xl border border-white/[0.08] bg-[#0D0E0D] px-3 py-2.5 text-[#F3F2EE]"
                />
              )}
              {isImageFile(uploadFile) && (
                <input
                  type="password"
                  placeholder="Gemini API Key (อ่านรูปแคปหน้าจอ)"
                  value={geminiKey}
                  onChange={(e) => setGeminiKey(e.target.value)}
                  className="w-full rounded-xl border border-white/[0.08] bg-[#0D0E0D] px-3 py-2.5 text-[#F3F2EE]"
                />
              )}
              <button
                onClick={handleFilePreview}
                disabled={busy || !uploadFile}
                className="w-full rounded-xl bg-[#F3F2EE] py-3 font-semibold text-[#0D0E0D] disabled:opacity-50"
              >
                {busy ? "กำลังอ่านไฟล์..." : "ตรวจสอบไฟล์"}
              </button>

              {filePreview && (
                <div className="rounded-xl border border-white/[0.06] bg-[#101110] p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-[#F3F2EE]">
                      พบ {filePreview.rows.length} รายการ
                    </span>
                    <label className="flex items-center gap-1.5 text-[12px] text-[#C5C2BA]">
                      <input
                        type="checkbox"
                        checked={fileReplace}
                        onChange={(e) => setFileReplace(e.target.checked)}
                        className="accent-[#4CC38A]"
                      />
                      แทนที่พอร์ตเดิม
                    </label>
                  </div>
                  {filePreview.warnings.map((w, i) => (
                    <div key={i} className="text-[12px] text-[#D9A74A]">
                      • {w}
                    </div>
                  ))}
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
                      className="w-full rounded-xl bg-[#4CC38A] py-2.5 font-semibold text-[#0B1B12]"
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
