"use client";

import React, { useEffect, useState } from "react";
import { Check, Download, Link2, RefreshCw } from "lucide-react";
import type {
  AlertRecord,
  PortfolioSnapshot,
  SchedulerStatus,
  StrategySettings,
  TransactionRecord,
} from "@/lib/types";
import { api, connectionMethodLabel, fmtTHB, fmtUSD } from "@/lib/api";

interface Props {
  snapshot: PortfolioSnapshot;
  alerts: AlertRecord[];
  onOpenConnect: () => void;
  onDataChanged: () => void;
}

export default function SyncSettingsTab({
  snapshot,
  alerts,
  onOpenConnect,
  onDataChanged,
}: Props) {
  const [thbCash, setThbCash] = useState(snapshot.cash_thb);
  const [usdFcd, setUsdFcd] = useState(snapshot.cash_usd_fcd);

  const [txTicker, setTxTicker] = useState("NVDA");
  const [txAction, setTxAction] = useState<"BUY" | "SELL" | "DEPOSIT_THB">("BUY");
  const [txShares, setTxShares] = useState("1.0");
  const [txPrice, setTxPrice] = useState("145.00");
  const [txThb, setTxThb] = useState("15000");
  const [txFree, setTxFree] = useState(false);

  const [settings, setSettings] = useState<StrategySettings>(snapshot.settings);
  const [presets, setPresets] = useState<Record<string, Record<string, number>>>({});
  const [txHistory, setTxHistory] = useState<TransactionRecord[]>([]);
  const [sched, setSched] = useState<SchedulerStatus | null>(null);
  const [scanning, setScanning] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const loadAux = async () => {
    try {
      const [sRes, tRes, scRes] = await Promise.all([
        api.getSettings(),
        api.getTransactions(100),
        api.getSchedulerStatus(),
      ]);
      setSettings(sRes.settings);
      setPresets(sRes.presets);
      setTxHistory(tRes.transactions || []);
      setSched(scRes);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    setThbCash(snapshot.cash_thb);
    setUsdFcd(snapshot.cash_usd_fcd);
    loadAux();
  }, [snapshot.cash_thb, snapshot.cash_usd_fcd]);

  const handleSaveCash = async (e: React.FormEvent) => {
    e.preventDefault();
    await api.updateCash(thbCash, usdFcd);
    setNotice("อัปเดตยอดเงินสด THB และ USD FCD เรียบร้อยแล้ว");
    onDataChanged();
  };

  const handleManualTx = async (e: React.FormEvent) => {
    e.preventDefault();
    const fx = snapshot.usd_thb_rate;
    if (txAction === "DEPOSIT_THB") {
      await api.recordTransaction({
        ticker: "THB",
        action: "DEPOSIT_THB",
        amount_thb: Number(txThb) || 0,
        amount_usd: Number(((Number(txThb) || 0) / fx).toFixed(2)),
        fx_rate: fx,
        notes: "Manual THB wallet deposit",
      });
    } else {
      const sh = Number(txShares) || 0;
      const px = Number(txPrice) || 0;
      await api.recordTransaction({
        ticker: txTicker.trim().toUpperCase(),
        action: txAction,
        shares: sh,
        price_usd: px,
        amount_usd: Number((sh * px).toFixed(2)),
        amount_thb: Number((sh * px * fx).toFixed(2)),
        fx_rate: fx,
        used_free_trade: txFree,
        notes: "Manual Dime! trade entry",
      });
    }
    setNotice(`บันทึกรายการ ${txAction} เรียบร้อยแล้ว`);
    await loadAux();
    onDataChanged();
  };

  const applyPreset = (name: string) => {
    const p = presets[name];
    if (!p) return;
    setSettings({
      ...settings,
      preset: name,
      growth_weight: p.growth_weight,
      value_weight: p.value_weight,
      quality_weight: p.quality_weight,
      drift_threshold_pct: p.drift_threshold_pct,
      max_position_weight_pct: p.max_position_weight_pct,
      min_position_weight_pct: p.min_position_weight_pct,
      max_sector_weight_pct: p.max_sector_weight_pct,
      target_cash_pct: p.target_cash_pct,
    });
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await api.updateSettings(settings);
    setSettings(res.settings);
    setNotice("บันทึกกฎการปรับพอร์ตและการตั้งค่า Dime! แล้ว");
    onDataChanged();
    loadAux();
  };

  const handleRunScan = async () => {
    setScanning(true);
    try {
      const res = await api.runScanNow(false);
      setNotice(`สแกนพอร์ตเสร็จสิ้น: ${res.summary}`);
      await loadAux();
      onDataChanged();
    } finally {
      setScanning(false);
    }
  };

  const handleReset = async (action: "clear" | "sample") => {
    await api.resetPortfolio(action, action === "clear");
    setNotice(
      action === "clear"
        ? "ล้างข้อมูลพอร์ตแล้ว พร้อมสำหรับนำเข้าพอร์ต Dime! ใหม่"
        : "โหลดพอร์ตตัวอย่าง US Growth กลับมาแล้ว"
    );
    await loadAux();
    onDataChanged();
  };

  return (
    <div className="space-y-6">
      {notice && (
        <div className="rounded-md border border-[#143529] bg-[#0D1E18] px-4 py-2.5 text-xs text-[#10B981] flex items-center justify-between">
          <span>{notice}</span>
          <button onClick={() => setNotice(null)} className="underline">
            ปิด
          </button>
        </div>
      )}

      {/* Connection Status */}
      <section className="rounded-lg border border-[#232327] bg-[#111113] p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <span
              className={`h-2 w-2 rounded-full ${
                snapshot.connection.is_sample ? "bg-[#F59E0B]" : "bg-[#10B981]"
              }`}
            />
            <h2 className="text-sm font-medium text-[#F4F4F5]">
              สถานะพอร์ต Dime! US:{" "}
              {snapshot.connection.is_sample
                ? "Demo Mode"
                : `เชื่อมต่อแล้ว (${connectionMethodLabel(snapshot.connection.connection_method)})`}
            </h2>
          </div>
          <p className="text-xs text-[#71717A] mt-1">
            {snapshot.connection.last_synced_at
              ? `ซิงก์ล่าสุดเมื่อ ${new Date(snapshot.connection.last_synced_at).toLocaleString()}`
              : "เชื่อมต่อผ่าน Gmail IMAP, แปะข้อความ Live Text, PDF/EML/CSV หรือกรอกพอร์ตจริง"}
            {snapshot.connection.imap_auto_sync &&
              ` · Gmail Auto-Sync เปิดอยู่ (${snapshot.connection.imap_email})`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            onClick={onOpenConnect}
            className="inline-flex items-center gap-1.5 rounded-md bg-[#F4F4F5] px-4 py-2 text-xs font-medium text-[#0A0A0B] hover:bg-white"
          >
            <Link2 className="h-3.5 w-3.5" />
            ซิงก์ / แก้ไขพอร์ต Dime!
          </button>
          <a
            href="/api/import/csv-template"
            download
            className="inline-flex items-center gap-1 rounded-md border border-[#2E2E34] bg-[#161619] px-3 py-2 text-xs text-[#A1A1AA] hover:text-white"
          >
            <Download className="h-3.5 w-3.5" /> CSV Template
          </a>
          <button
            onClick={() => handleReset(snapshot.connection.is_sample ? "clear" : "sample")}
            className="rounded-md border border-[#232327] px-3 py-2 text-xs text-[#71717A] hover:text-[#E4E4E7]"
          >
            {snapshot.connection.is_sample ? "ล้างพอร์ตตัวอย่าง" : "กลับไปดูพอร์ตตัวอย่าง"}
          </button>
        </div>
      </section>

      {/* Cash + Quick Trade */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <form
          onSubmit={handleSaveCash}
          className="rounded-lg border border-[#232327] bg-[#111113] p-5 space-y-4 text-xs"
        >
          <h3 className="text-sm font-medium text-[#F4F4F5]">ยอดเงินสดในแอป Dime!</h3>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-[11px] text-[#71717A] block mb-1">Dime! Save / THB Wallet</label>
              <input
                type="number"
                step={100}
                value={thbCash}
                onChange={(e) => setThbCash(Number(e.target.value) || 0)}
                className="w-full rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-3 py-2 text-[#F4F4F5] num"
              />
            </div>
            <div>
              <label className="text-[11px] text-[#71717A] block mb-1">USD FCD Balance ($)</label>
              <input
                type="number"
                step={10}
                value={usdFcd}
                onChange={(e) => setUsdFcd(Number(e.target.value) || 0)}
                className="w-full rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-3 py-2 text-[#F4F4F5] num"
              />
            </div>
          </div>
          <button
            type="submit"
            className="rounded-md bg-[#F4F4F5] px-4 py-2 text-xs font-medium text-[#0A0A0B] hover:bg-white"
          >
            บันทึกยอดเงินสด
          </button>
        </form>

        <form
          onSubmit={handleManualTx}
          className="rounded-lg border border-[#232327] bg-[#111113] p-5 space-y-4 text-xs"
        >
          <h3 className="text-sm font-medium text-[#F4F4F5]">บันทึกรายการซื้อขาย / เติมเงินด่วน</h3>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <select
              value={txAction}
              onChange={(e) => setTxAction(e.target.value as "BUY" | "SELL" | "DEPOSIT_THB")}
              className="rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-2.5 py-2 text-[#F4F4F5]"
            >
              <option value="BUY">BUY</option>
              <option value="SELL">SELL</option>
              <option value="DEPOSIT_THB">DEPOSIT THB</option>
            </select>
            {txAction === "DEPOSIT_THB" ? (
              <input
                type="number"
                placeholder="จำนวนบาท"
                value={txThb}
                onChange={(e) => setTxThb(e.target.value)}
                className="col-span-3 rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-3 py-2 text-[#F4F4F5] num"
              />
            ) : (
              <>
                <input
                  type="text"
                  placeholder="Ticker"
                  value={txTicker}
                  onChange={(e) => setTxTicker(e.target.value.toUpperCase())}
                  className="rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-2.5 py-2 text-[#F4F4F5] uppercase"
                />
                <input
                  type="number"
                  step="0.0001"
                  placeholder="Shares"
                  value={txShares}
                  onChange={(e) => setTxShares(e.target.value)}
                  className="rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-2.5 py-2 text-[#F4F4F5] num"
                />
                <input
                  type="number"
                  step="0.01"
                  placeholder="Price USD"
                  value={txPrice}
                  onChange={(e) => setTxPrice(e.target.value)}
                  className="rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-2.5 py-2 text-[#F4F4F5] num"
                />
              </>
            )}
          </div>
          <div className="flex items-center justify-between">
            {txAction !== "DEPOSIT_THB" ? (
              <label className="flex items-center gap-1.5 text-[#A1A1AA]">
                <input
                  type="checkbox"
                  checked={txFree}
                  onChange={(e) => setTxFree(e.target.checked)}
                  className="accent-[#10B981]"
                />
                ใช้สิทธิ์ Free Trade ของ Dime!
              </label>
            ) : (
              <span />
            )}
            <button
              type="submit"
              className="rounded-md bg-[#F4F4F5] px-4 py-2 text-xs font-medium text-[#0A0A0B] hover:bg-white"
            >
              บันทึกรายการ
            </button>
          </div>
        </form>
      </section>

      {/* Rules + Alerts */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <form
          onSubmit={handleSaveSettings}
          className="rounded-lg border border-[#232327] bg-[#111113] p-5 space-y-4 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-medium text-[#F4F4F5]">กฎ Value + Growth และแพ็กเกจ Dime!</h3>
            <div className="flex gap-1">
              {["balanced_garp", "quality_growth", "deep_value_growth"].map((p) => (
                <button
                  type="button"
                  key={p}
                  onClick={() => applyPreset(p)}
                  className={`rounded px-2 py-1 text-[10px] font-medium border ${
                    settings.preset === p
                      ? "border-[#F4F4F5] bg-[#F4F4F5] text-[#0A0A0B]"
                      : "border-[#232327] text-[#A1A1AA] hover:text-white"
                  }`}
                >
                  {p.replaceAll("_", " ")}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="text-[11px] text-[#71717A] block mb-1">
                Growth ({Math.round(settings.growth_weight * 100)}%)
              </label>
              <input
                type="number"
                step="0.05"
                min="0"
                max="1"
                value={settings.growth_weight}
                onChange={(e) =>
                  setSettings({ ...settings, growth_weight: Number(e.target.value) })
                }
                className="w-full rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-2.5 py-1.5 text-[#F4F4F5] num"
              />
            </div>
            <div>
              <label className="text-[11px] text-[#71717A] block mb-1">
                Value ({Math.round(settings.value_weight * 100)}%)
              </label>
              <input
                type="number"
                step="0.05"
                min="0"
                max="1"
                value={settings.value_weight}
                onChange={(e) =>
                  setSettings({ ...settings, value_weight: Number(e.target.value) })
                }
                className="w-full rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-2.5 py-1.5 text-[#F4F4F5] num"
              />
            </div>
            <div>
              <label className="text-[11px] text-[#71717A] block mb-1">
                Quality ({Math.round(settings.quality_weight * 100)}%)
              </label>
              <input
                type="number"
                step="0.05"
                min="0"
                max="1"
                value={settings.quality_weight}
                onChange={(e) =>
                  setSettings({ ...settings, quality_weight: Number(e.target.value) })
                }
                className="w-full rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-2.5 py-1.5 text-[#F4F4F5] num"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label className="text-[11px] text-[#71717A] block mb-1">Drift Band %</label>
              <input
                type="number"
                step="0.5"
                value={settings.drift_threshold_pct}
                onChange={(e) =>
                  setSettings({ ...settings, drift_threshold_pct: Number(e.target.value) })
                }
                className="w-full rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-2.5 py-1.5 text-[#F4F4F5] num"
              />
            </div>
            <div>
              <label className="text-[11px] text-[#71717A] block mb-1">Max Stock %</label>
              <input
                type="number"
                step="1"
                value={settings.max_position_weight_pct}
                onChange={(e) =>
                  setSettings({ ...settings, max_position_weight_pct: Number(e.target.value) })
                }
                className="w-full rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-2.5 py-1.5 text-[#F4F4F5] num"
              />
            </div>
            <div>
              <label className="text-[11px] text-[#71717A] block mb-1">Max Sector %</label>
              <input
                type="number"
                step="5"
                value={settings.max_sector_weight_pct}
                onChange={(e) =>
                  setSettings({ ...settings, max_sector_weight_pct: Number(e.target.value) })
                }
                className="w-full rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-2.5 py-1.5 text-[#F4F4F5] num"
              />
            </div>
            <div>
              <label className="text-[11px] text-[#71717A] block mb-1">Target Cash %</label>
              <input
                type="number"
                step="1"
                value={settings.target_cash_pct}
                onChange={(e) =>
                  setSettings({ ...settings, target_cash_pct: Number(e.target.value) })
                }
                className="w-full rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-2.5 py-1.5 text-[#F4F4F5] num"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="text-[11px] text-[#71717A] block mb-1">Dime! Tier</label>
              <select
                value={settings.dime_tier}
                onChange={(e) => {
                  const tier = e.target.value as "standard" | "dime_fan";
                  const freeMo = tier === "dime_fan" ? 5 : 1;
                  setSettings({
                    ...settings,
                    dime_tier: tier,
                    free_trades_per_month: freeMo,
                    free_trades_remaining: freeMo,
                  });
                }}
                className="w-full rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-2 py-1.5 text-[#F4F4F5]"
              >
                <option value="standard">Standard (1/mo)</option>
                <option value="dime_fan">Dime! Fan (5/mo)</option>
              </select>
            </div>
            <div>
              <label className="text-[11px] text-[#71717A] block mb-1">Min Order (฿)</label>
              <input
                type="number"
                min={50}
                step={50}
                value={settings.min_order_thb}
                onChange={(e) =>
                  setSettings({ ...settings, min_order_thb: Number(e.target.value) })
                }
                className="w-full rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-2.5 py-1.5 text-[#F4F4F5] num"
              />
            </div>
            <div>
              <label className="text-[11px] text-[#71717A] block mb-1">เวลาสแกน (น. ICT)</label>
              <input
                type="number"
                min={0}
                max={23}
                value={settings.scan_hour_ict}
                onChange={(e) =>
                  setSettings({ ...settings, scan_hour_ict: Number(e.target.value) })
                }
                className="w-full rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-2.5 py-1.5 text-[#F4F4F5] num"
              />
            </div>
          </div>

          <div>
            <label className="text-[11px] text-[#71717A] block mb-1">
              Webhook แจ้งเตือน (Discord / Slack / JSON — ไม่บังคับ)
            </label>
            <input
              type="url"
              placeholder="https://discord.com/api/webhooks/..."
              value={settings.webhook_url}
              onChange={(e) => setSettings({ ...settings, webhook_url: e.target.value })}
              className="w-full rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-3 py-1.5 text-[#F4F4F5]"
            />
          </div>

          <div className="flex items-center justify-between pt-1">
            <label className="flex items-center gap-1.5 text-[#A1A1AA]">
              <input
                type="checkbox"
                checked={settings.dynamic_cash_enabled}
                onChange={(e) =>
                  setSettings({ ...settings, dynamic_cash_enabled: e.target.checked })
                }
                className="accent-[#10B981]"
              />
              เพิ่มเงินสดสำรองอัตโนมัติเมื่อตลาดแพง
            </label>
            <button
              type="submit"
              className="rounded-md bg-[#F4F4F5] px-4 py-2 text-xs font-medium text-[#0A0A0B] hover:bg-white"
            >
              บันทึกการตั้งค่า
            </button>
          </div>
        </form>

        {/* Alerts & Scheduler */}
        <div className="rounded-lg border border-[#232327] bg-[#111113] p-5 space-y-4 text-xs">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-medium text-[#F4F4F5]">การแจ้งเตือนและการสแกนอัตโนมัติ</h3>
              <p className="text-[11px] text-[#71717A] mt-0.5">
                {sched?.running ? `ทำงานอยู่ (${sched.timezone})` : "Standby"} · รอบถัดไป{" "}
                {sched?.jobs?.[0]?.next_run_time
                  ? new Date(sched.jobs[0].next_run_time).toLocaleString()
                  : "Manual"}
              </p>
            </div>
            <button
              onClick={handleRunScan}
              disabled={scanning}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#2E2E34] bg-[#161619] px-3 py-1.5 text-xs font-medium text-[#E4E4E7] hover:bg-[#232327]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${scanning ? "animate-spin" : ""}`} />
              สแกนตอนนี้
            </button>
          </div>

          <div className="space-y-2 max-h-64 overflow-y-auto">
            {alerts.length === 0 ? (
              <div className="py-8 text-center text-[#71717A]">ไม่มีการแจ้งเตือน</div>
            ) : (
              alerts.map((a) => (
                <div
                  key={a.id}
                  className={`rounded-md border px-3 py-2.5 flex items-start justify-between gap-2 ${
                    a.acknowledged
                      ? "border-[#1C1C20] bg-[#0D0D0F] opacity-45"
                      : "border-[#232327] bg-[#161619]"
                  }`}
                >
                  <div>
                    <div className="font-medium text-[#F4F4F5] flex items-center gap-1.5">
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          a.severity === "CRITICAL"
                            ? "bg-[#EF4444]"
                            : a.severity === "WARNING"
                            ? "bg-[#F59E0B]"
                            : "bg-[#10B981]"
                        }`}
                      />
                      {a.title}
                    </div>
                    <p className="text-[11px] text-[#A1A1AA] mt-0.5">{a.message}</p>
                  </div>
                  {!a.acknowledged && (
                    <button
                      onClick={async () => {
                        await api.ackAlert(a.id);
                        onDataChanged();
                      }}
                      title="รับทราบ"
                      className="rounded p-1 text-[#71717A] hover:text-[#10B981] shrink-0"
                    >
                      <Check className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      </section>

      {/* Transaction Ledger */}
      <section className="rounded-lg border border-[#232327] bg-[#111113] overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#1D1D21]">
          <h3 className="text-sm font-medium text-[#F4F4F5]">ประวัติรายการซื้อขายทั้งหมด ({txHistory.length})</h3>
          <a
            href="/api/export/transactions.csv"
            download
            className="inline-flex items-center gap-1 rounded-md border border-[#2E2E34] bg-[#161619] px-3 py-1.5 text-xs text-[#A1A1AA] hover:text-white"
          >
            <Download className="h-3.5 w-3.5" /> Export CSV
          </a>
        </div>
        <div className="overflow-x-auto max-h-72 overflow-y-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#0D0D0F] border-b border-[#1D1D21] text-[11px] text-[#71717A] sticky top-0">
              <tr>
                <th className="px-5 py-2.5">วันที่</th>
                <th className="px-3 py-2.5">คำสั่ง</th>
                <th className="px-3 py-2.5">หุ้น</th>
                <th className="px-3 py-2.5 text-right">จำนวน</th>
                <th className="px-3 py-2.5 text-right">ราคา USD</th>
                <th className="px-3 py-2.5 text-right">ยอด THB</th>
                <th className="px-3 py-2.5 text-right">ค่าคอมฯ</th>
                <th className="px-4 py-2.5">หมายเหตุ</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1C1C20] num">
              {txHistory.map((t) => (
                <tr key={t.id} className="hover:bg-[#17171A]">
                  <td className="px-5 py-2 text-[#71717A]">{t.timestamp.slice(0, 10)}</td>
                  <td className="px-3 py-2">
                    <span
                      className={`font-medium ${
                        t.action === "BUY" || t.action === "DEPOSIT_THB" || t.action === "DIVIDEND"
                          ? "text-[#10B981]"
                          : "text-[#EF4444]"
                      }`}
                    >
                      {t.action}
                    </span>
                  </td>
                  <td className="px-3 py-2 font-semibold text-[#F4F4F5]">{t.ticker}</td>
                  <td className="px-3 py-2 text-right text-[#E4E4E7]">
                    {t.shares ? t.shares.toFixed(4) : "—"}
                  </td>
                  <td className="px-3 py-2 text-right text-[#A1A1AA]">
                    {t.price_usd ? fmtUSD(t.price_usd) : "—"}
                  </td>
                  <td className="px-3 py-2 text-right text-[#F4F4F5]">{fmtTHB(t.amount_thb, 0)}</td>
                  <td className="px-3 py-2 text-right text-[#71717A]">
                    {t.used_free_trade ? "FREE" : fmtUSD(t.fee_usd)}
                  </td>
                  <td className="px-4 py-2 text-[#71717A] truncate max-w-[210px]">{t.notes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
