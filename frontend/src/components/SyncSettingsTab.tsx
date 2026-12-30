"use client";

import React, { useEffect, useState } from "react";
import { Check, Download, Link2, RefreshCw } from "lucide-react";
import type {
  AlertRecord,
  PortfolioSnapshot,
  StrategySettings,
  TransactionRecord,
} from "@/lib/types";
import { api, connectionMethodLabel, fmtTHB, fmtUSD } from "@/lib/api";
import {
  INVESTMENT_APPROACHES,
  applyApproachToSettings,
  normalizeApproachId,
} from "@/lib/approaches";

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
  const [thbCashInput, setThbCashInput] = useState(String(snapshot.cash_thb));
  const [usdFcdInput, setUsdFcdInput] = useState(String(snapshot.cash_usd_fcd));

  const [txTicker, setTxTicker] = useState("NVDA");
  const [txAction, setTxAction] = useState<"BUY" | "SELL" | "DEPOSIT_THB">("BUY");
  const [txShares, setTxShares] = useState("1.0");
  const [txPrice, setTxPrice] = useState("145.00");
  const [txThb, setTxThb] = useState("15000");
  const [txFree, setTxFree] = useState(false);

  const [settings, setSettings] = useState<StrategySettings>(snapshot.settings);
  const [txHistory, setTxHistory] = useState<TransactionRecord[]>([]);
  const [scanning, setScanning] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const loadAux = async () => {
    try {
      const [sRes, tRes] = await Promise.all([api.getSettings(), api.getTransactions(60)]);
      setSettings(sRes.settings);
      setTxHistory(tRes.transactions || []);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    setThbCashInput(String(snapshot.cash_thb));
    setUsdFcdInput(String(snapshot.cash_usd_fcd));
    loadAux();
  }, [snapshot.cash_thb, snapshot.cash_usd_fcd]);

  const handleSaveCash = async (e: React.FormEvent) => {
    e.preventDefault();
    await api.updateCash(
      Number.parseFloat(thbCashInput) || 0,
      Number.parseFloat(usdFcdInput) || 0
    );
    setNotice("บันทึกเงินสดแล้ว");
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
        notes: "Deposit",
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
        notes: "Manual",
      });
    }
    setNotice(`บันทึก ${txAction} แล้ว`);
    await loadAux();
    onDataChanged();
  };

  const applyPreset = (approachId: string) => {
    setSettings((prev) => applyApproachToSettings(prev, approachId));
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await api.updateSettings(settings);
    setSettings(res.settings);
    setNotice("บันทึกแล้ว");
    onDataChanged();
  };

  const handleRunScan = async () => {
    setScanning(true);
    try {
      const res = await api.runScanNow(false);
      setNotice(res.summary);
      await loadAux();
      onDataChanged();
    } finally {
      setScanning(false);
    }
  };

  const handleReset = async (action: "clear" | "sample") => {
    await api.resetPortfolio(action, action === "clear");
    setNotice(action === "clear" ? "ล้างพอร์ตแล้ว" : "โหลดพอร์ตตัวอย่างแล้ว");
    await loadAux();
    onDataChanged();
  };

  return (
    <div className="space-y-4 text-[14px]">
      {notice && (
        <div className="rounded-2xl border border-[#4CC38A]/25 bg-[#4CC38A]/10 px-4 py-3 text-[#4CC38A] flex items-center justify-between gap-2">
          <span>{notice}</span>
          <button onClick={() => setNotice(null)} className="text-[12px] underline shrink-0">
            ปิด
          </button>
        </div>
      )}

      {/* Connection */}
      <section className="card-sheet p-4 space-y-3.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span
              className={`h-2 w-2 rounded-full ${
                snapshot.connection.is_sample ? "bg-[#D9A74A]" : "bg-[#4CC38A]"
              }`}
            />
            <span className="font-semibold text-[#F3F2EE]">
              {snapshot.connection.is_sample
                ? "ตัวอย่าง"
                : connectionMethodLabel(snapshot.connection.connection_method)}
            </span>
          </div>
          <button
            onClick={() => handleReset(snapshot.connection.is_sample ? "clear" : "sample")}
            className="text-[13px] text-[#8E8C85] hover:text-[#F3F2EE]"
          >
            {snapshot.connection.is_sample ? "ล้างพอร์ต" : "ตัวอย่าง"}
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <button
            onClick={onOpenConnect}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#F3F2EE] py-3 font-semibold text-[#0D0E0D]"
          >
            <Link2 className="h-4 w-4" /> เชื่อม Dime!
          </button>
          <button
            type="button"
            onClick={() => api.downloadCsv("template")}
            className="inline-flex items-center justify-center gap-2 rounded-xl border border-white/[0.08] bg-[#1C1E1C] py-3 font-medium text-[#F3F2EE]"
          >
            <Download className="h-4 w-4" /> CSV
          </button>
        </div>
      </section>

      {/* Cash + Quick Trade */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <form onSubmit={handleSaveCash} className="card-sheet p-4 space-y-3.5">
          <div className="font-semibold text-[#F3F2EE]">เงินสด</div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="text-[12px] text-[#8E8C85] block mb-1">THB (฿)</label>
              <input
                type="text"
                inputMode="decimal"
                value={thbCashInput}
                onChange={(e) => setThbCashInput(e.target.value.replace(/[^\d.]/g, ""))}
                className="w-full rounded-xl border border-white/[0.08] bg-[#0D0E0D] px-3 py-2.5 text-[#F3F2EE] font-semibold num"
              />
            </div>
            <div>
              <label className="text-[12px] text-[#8E8C85] block mb-1">USD FCD ($)</label>
              <input
                type="text"
                inputMode="decimal"
                value={usdFcdInput}
                onChange={(e) => setUsdFcdInput(e.target.value.replace(/[^\d.]/g, ""))}
                className="w-full rounded-xl border border-white/[0.08] bg-[#0D0E0D] px-3 py-2.5 text-[#F3F2EE] font-semibold num"
              />
            </div>
          </div>
          <button
            type="submit"
            className="w-full rounded-xl bg-[#F3F2EE] py-2.5 font-semibold text-[#0D0E0D]"
          >
            บันทึก
          </button>
        </form>

        <form onSubmit={handleManualTx} className="card-sheet p-4 space-y-3.5">
          <div className="font-semibold text-[#F3F2EE]">จดรายการ</div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <select
              value={txAction}
              onChange={(e) => setTxAction(e.target.value as "BUY" | "SELL" | "DEPOSIT_THB")}
              className="rounded-xl border border-white/[0.08] bg-[#0D0E0D] px-3 py-2.5 text-[#F3F2EE] font-medium"
            >
              <option value="BUY">ซื้อ</option>
              <option value="SELL">ขาย</option>
              <option value="DEPOSIT_THB">ฝากบาท</option>
            </select>
            {txAction === "DEPOSIT_THB" ? (
              <input
                type="number"
                placeholder="บาท"
                value={txThb}
                onChange={(e) => setTxThb(e.target.value)}
                className="col-span-1 sm:col-span-3 rounded-xl border border-white/[0.08] bg-[#0D0E0D] px-3 py-2.5 text-[#F3F2EE] font-semibold num"
              />
            ) : (
              <>
                <input
                  type="text"
                  placeholder="หุ้น"
                  value={txTicker}
                  onChange={(e) => setTxTicker(e.target.value.toUpperCase())}
                  className="rounded-xl border border-white/[0.08] bg-[#0D0E0D] px-3 py-2.5 text-[#F3F2EE] font-semibold uppercase"
                />
                <input
                  type="number"
                  step="0.0001"
                  placeholder="จำนวน"
                  value={txShares}
                  onChange={(e) => setTxShares(e.target.value)}
                  className="rounded-xl border border-white/[0.08] bg-[#0D0E0D] px-3 py-2.5 text-[#F3F2EE] num"
                />
                <input
                  type="number"
                  step="0.01"
                  placeholder="ราคา $"
                  value={txPrice}
                  onChange={(e) => setTxPrice(e.target.value)}
                  className="rounded-xl border border-white/[0.08] bg-[#0D0E0D] px-3 py-2.5 text-[#F3F2EE] num"
                />
              </>
            )}
          </div>
          <div className="flex items-center justify-between">
            {txAction !== "DEPOSIT_THB" ? (
              <label className="flex items-center gap-2 text-[13px] text-[#C5C2BA]">
                <input
                  type="checkbox"
                  checked={txFree}
                  onChange={(e) => setTxFree(e.target.checked)}
                  className="h-4 w-4 accent-[#4CC38A]"
                />
                Free Trade
              </label>
            ) : (
              <span />
            )}
            <button
              type="submit"
              className="rounded-xl bg-[#F3F2EE] px-5 py-2.5 font-semibold text-[#0D0E0D]"
            >
              บันทึก
            </button>
          </div>
        </form>
      </section>

      {/* Strategy */}
      <form onSubmit={handleSaveSettings} className="card-sheet p-4 space-y-4">
        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-[#F3F2EE]">แนวทาง</span>
            <span className="text-[12px] mono-num text-[#8E8C85]">
              G{Math.round(settings.growth_weight * 100)} · V{Math.round(settings.value_weight * 100)} · Q
              {Math.round(settings.quality_weight * 100)}
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {INVESTMENT_APPROACHES.map((a) => (
              <button
                type="button"
                key={a.id}
                onClick={() => applyPreset(a.id)}
                className={`rounded-full px-3.5 py-1.5 text-[13px] font-medium border transition ${
                  normalizeApproachId(settings.preset) === a.id
                    ? "border-[#F3F2EE] bg-[#F3F2EE] text-[#0D0E0D]"
                    : "border-white/[0.08] bg-[#1C1E1C] text-[#8E8C85]"
                }`}
              >
                {a.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <div>
            <label className="text-[12px] text-[#8E8C85] block mb-1">Drift %</label>
            <input
              type="number"
              step="0.5"
              value={settings.drift_threshold_pct}
              onChange={(e) =>
                setSettings({ ...settings, drift_threshold_pct: Number(e.target.value) })
              }
              className="w-full rounded-xl border border-white/[0.08] bg-[#0D0E0D] px-3 py-2.5 text-[#F3F2EE] font-semibold num"
            />
          </div>
          <div>
            <label className="text-[12px] text-[#8E8C85] block mb-1">Max หุ้น %</label>
            <input
              type="number"
              step="1"
              value={settings.max_position_weight_pct}
              onChange={(e) =>
                setSettings({ ...settings, max_position_weight_pct: Number(e.target.value) })
              }
              className="w-full rounded-xl border border-white/[0.08] bg-[#0D0E0D] px-3 py-2.5 text-[#F3F2EE] font-semibold num"
            />
          </div>
          <div>
            <label className="text-[12px] text-[#8E8C85] block mb-1">Dime!</label>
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
              className="w-full rounded-xl border border-white/[0.08] bg-[#0D0E0D] px-2.5 py-2.5 text-[#F3F2EE] font-medium"
            >
              <option value="standard">1 ฟรี/ด.</option>
              <option value="dime_fan">Fan (5/ด.)</option>
            </select>
          </div>
          <div>
            <label className="text-[12px] text-[#8E8C85] block mb-1">ขั้นต่ำ ฿</label>
            <input
              type="number"
              min={50}
              step={50}
              value={settings.min_order_thb}
              onChange={(e) => setSettings({ ...settings, min_order_thb: Number(e.target.value) })}
              className="w-full rounded-xl border border-white/[0.08] bg-[#0D0E0D] px-3 py-2.5 text-[#F3F2EE] font-semibold num"
            />
          </div>
        </div>

        <button
          type="submit"
          className="w-full rounded-xl bg-[#F3F2EE] py-2.5 font-semibold text-[#0D0E0D]"
        >
          บันทึก
        </button>
      </form>

      {/* Alerts */}
      <section className="card-sheet p-4 space-y-3">
        <div className="flex items-center justify-between">
          <span className="font-semibold text-[#F3F2EE]">แจ้งเตือน</span>
          <button
            onClick={handleRunScan}
            disabled={scanning}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#1C1E1C] px-3 py-1.5 text-[12px] font-medium text-[#F3F2EE]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${scanning ? "animate-spin" : ""}`} />
            สแกน
          </button>
        </div>

        {alerts.length === 0 ? (
          <div className="py-4 text-center text-[13px] text-[#5D5B55]">ไม่มีแจ้งเตือน</div>
        ) : (
          <div className="space-y-2 max-h-60 overflow-y-auto">
            {alerts.map((a) => (
              <div
                key={a.id}
                className={`rounded-xl border px-3.5 py-3 flex items-start justify-between gap-2 ${
                  a.acknowledged
                    ? "border-white/[0.05] bg-[#101110] opacity-45"
                    : "border-white/[0.08] bg-[#1C1E1C]"
                }`}
              >
                <div className="min-w-0">
                  <div className="font-semibold text-[13px] text-[#F3F2EE] flex items-center gap-2">
                    <span
                      className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                        a.severity === "CRITICAL"
                          ? "bg-[#E87166]"
                          : a.severity === "WARNING"
                          ? "bg-[#D9A74A]"
                          : "bg-[#4CC38A]"
                      }`}
                    />
                    <span className="truncate">{a.title}</span>
                  </div>
                  <p className="text-[12px] text-[#8E8C85] mt-1">{a.message}</p>
                </div>
                {!a.acknowledged && (
                  <button
                    onClick={async () => {
                      await api.ackAlert(a.id);
                      onDataChanged();
                    }}
                    aria-label="รับทราบ"
                    className="rounded-lg p-1.5 text-[#8E8C85] hover:text-[#4CC38A] shrink-0"
                  >
                    <Check className="h-4 w-4" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* History */}
      <section className="card-sheet overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3.5 border-b border-white/[0.06]">
          <span className="font-semibold text-[#F3F2EE]">ประวัติ ({txHistory.length})</span>
          <button
            type="button"
            onClick={() => api.downloadCsv("transactions")}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#1C1E1C] px-3 py-1.5 text-[12px] font-medium text-[#F3F2EE]"
          >
            <Download className="h-3.5 w-3.5" /> Export
          </button>
        </div>

        {txHistory.length === 0 ? (
          <div className="py-6 text-center text-[13px] text-[#5D5B55]">ยังไม่มีรายการ</div>
        ) : (
          <div className="divide-y divide-white/[0.06] max-h-64 overflow-y-auto num">
            {txHistory.map((t) => (
              <div key={t.id} className="px-4 py-3 flex items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`font-semibold text-[12px] ${
                        t.action === "BUY" || t.action === "DEPOSIT_THB" || t.action === "DIVIDEND"
                          ? "text-[#4CC38A]"
                          : "text-[#E87166]"
                      }`}
                    >
                      {t.action}
                    </span>
                    <span className="font-bold text-[#F3F2EE]">{t.ticker}</span>
                  </div>
                  <div className="text-[12px] text-[#8E8C85]">{t.timestamp.slice(0, 10)}</div>
                </div>
                <div className="text-right">
                  <div className="text-[#F3F2EE] font-semibold">{fmtTHB(t.amount_thb, 0)}</div>
                  {t.price_usd > 0 && (
                    <div className="text-[12px] text-[#8E8C85]">{fmtUSD(t.price_usd)}</div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
