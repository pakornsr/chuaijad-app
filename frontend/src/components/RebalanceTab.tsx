"use client";

import React, { useEffect, useState } from "react";
import {
  BookOpen,
  Check,
  Copy,
  Minus,
  Plus,
  RefreshCw,
  SlidersHorizontal,
} from "lucide-react";
import type { PortfolioSnapshot, RebalanceMode, RebalancePlan, StockThesis } from "@/lib/types";
import { api, fmtTHB, fmtUSD } from "@/lib/api";
import ThesisPanel from "@/components/ThesisPanel";
import ApproachBar from "@/components/ApproachBar";

interface Props {
  snapshot: PortfolioSnapshot;
  onSelectApproach: (id: string) => void;
  switchingApproach: boolean;
  onPlanExecuted: () => void;
}

const MODES: { id: RebalanceMode; title: string }[] = [
  { id: "smart_hybrid", title: "สมดุล" },
  { id: "cash_flow_only", title: "DCA" },
  { id: "full_precision", title: "เป๊ะ" },
];

export default function RebalanceTab({
  snapshot,
  onSelectApproach,
  switchingApproach,
  onPlanExecuted,
}: Props) {
  const [mode, setMode] = useState<RebalanceMode>("smart_hybrid");
  const [depositInput, setDepositInput] = useState<string>(
    String(snapshot.settings.default_monthly_dca_thb || 15000)
  );
  const newDepositThb = Number.parseFloat(depositInput) || 0;
  const [useExistingCash, setUseExistingCash] = useState<boolean>(true);
  const [freeTrades, setFreeTrades] = useState<number>(snapshot.settings.free_trades_remaining);
  const [selectedRotations, setSelectedRotations] = useState<string[]>([]);
  const [showAdvanced, setShowAdvanced] = useState<boolean>(false);

  const [plan, setPlan] = useState<RebalancePlan | null>(null);
  const [theses, setTheses] = useState<Record<string, StockThesis>>({});
  const [openThesisKey, setOpenThesisKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const loadThesesForPlan = async (p: RebalancePlan) => {
    const tickers = Array.from(new Set(p.tickets.map((t) => t.ticker)));
    if (tickers.length === 0) return;
    try {
      const res = await api.getBatchTheses(tickers, false);
      setTheses(res.theses || {});
    } catch {
      // ignore
    }
  };

  const handleGenerate = async () => {
    setLoading(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await api.generateRebalancePlan({
        mode,
        new_deposit_thb: Math.max(0, newDepositThb),
        use_existing_cash: useExistingCash,
        free_trades_available: Math.max(0, freeTrades),
        allow_rotation_adds: selectedRotations.length > 0,
        rotation_tickers: selectedRotations,
      });
      setPlan(res);
      loadThesesForPlan(res);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "คำนวณไม่สำเร็จ");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (snapshot.holdings.length > 0) {
      handleGenerate();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot.settings.preset]);

  const handleExecute = async () => {
    if (!plan || plan.status === "EXECUTED") return;
    setExecuting(true);
    setError(null);
    try {
      const res = await api.executePlan(plan.plan_id, true);
      setPlan({ ...plan, status: "EXECUTED" });
      setSuccessMsg(`บันทึก ${res.transactions_recorded} คำสั่งแล้ว`);
      onPlanExecuted();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "บันทึกไม่สำเร็จ");
    } finally {
      setExecuting(false);
    }
  };

  const toggleRotation = (ticker: string) => {
    setSelectedRotations((prev) =>
      prev.includes(ticker) ? prev.filter((t) => t !== ticker) : [...prev, ticker]
    );
  };

  const copyInstruction = (step: number, text: string) => {
    navigator.clipboard?.writeText(text);
    setCopiedIdx(step);
    setTimeout(() => setCopiedIdx(null), 1500);
  };

  return (
    <div className="space-y-4">
      <ApproachBar
        activePreset={snapshot.settings.preset}
        busy={switchingApproach || loading}
        onSelect={onSelectApproach}
      />

      <section className="card-sheet p-4 sm:p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="inline-flex rounded-full bg-white/[0.04] p-0.5 text-[13px]">
            {MODES.map((m) => (
              <button
                key={m.id}
                onClick={() => setMode(m.id)}
                className={`rounded-full px-3.5 py-1 font-medium transition ${
                  mode === m.id ? "bg-[#282A28] text-[#F3F2EE]" : "text-[#8E8C85]"
                }`}
              >
                {m.title}
              </button>
            ))}
          </div>

          {snapshot.rotation_candidates.length > 0 && (
            <button
              onClick={() => setShowAdvanced((v) => !v)}
              aria-label="เพิ่มหุ้นแนะนำ"
              className={`h-9 w-9 inline-flex items-center justify-center rounded-full border transition ${
                showAdvanced
                  ? "border-[#F3F2EE]/30 bg-[#282A28] text-[#F3F2EE]"
                  : "border-white/[0.08] bg-transparent text-[#8E8C85]"
              }`}
            >
              <SlidersHorizontal className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* Deposit Input */}
        <div className="space-y-2.5">
          <div className="relative">
            <span className="absolute left-4 top-1/2 -translate-y-1/2 text-[18px] font-bold text-[#8E8C85]">
              ฿
            </span>
            <input
              type="text"
              inputMode="numeric"
              placeholder="0"
              value={depositInput}
              onChange={(e) => setDepositInput(e.target.value.replace(/[^\d.]/g, ""))}
              className="w-full rounded-xl border border-white/[0.08] bg-[#0D0E0D] pl-9 pr-4 py-3 text-[20px] font-bold text-[#F3F2EE] num focus:border-white/20 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-4 gap-2">
            {[0, 5000, 15000, 30000].map((amt) => (
              <button
                key={amt}
                onClick={() => setDepositInput(String(amt))}
                className={`rounded-xl py-2 text-[13px] font-medium num border transition ${
                  newDepositThb === amt
                    ? "border-[#F3F2EE] bg-[#F3F2EE] text-[#0D0E0D]"
                    : "border-white/[0.08] bg-[#1C1E1C] text-[#C5C2BA]"
                }`}
              >
                {amt === 0 ? "฿0" : `+${amt / 1000}k`}
              </button>
            ))}
          </div>
        </div>

        {/* Existing Cash + Free Trades */}
        <div className="flex items-center justify-between gap-3">
          <label className="inline-flex items-center gap-2 text-[13px] text-[#C5C2BA] cursor-pointer">
            <input
              type="checkbox"
              checked={useExistingCash}
              onChange={(e) => setUseExistingCash(e.target.checked)}
              className="h-4 w-4 accent-[#4CC38A]"
            />
            <span className="num">เงินสด {fmtTHB(snapshot.total_cash_thb)}</span>
          </label>

          <div className="inline-flex items-center gap-2 rounded-xl border border-white/[0.08] bg-[#0D0E0D] px-3 py-1.5">
            <span className="text-[12px] text-[#8E8C85]">ฟรี</span>
            <button
              type="button"
              onClick={() => setFreeTrades((v) => Math.max(0, v - 1))}
              aria-label="ลดจำนวนเทรดฟรี"
              className="rounded-lg p-1 text-[#8E8C85] hover:text-[#F3F2EE]"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <span className="text-[14px] font-bold text-[#F3F2EE] num w-4 text-center">
              {freeTrades}
            </span>
            <button
              type="button"
              onClick={() => setFreeTrades((v) => Math.min(10, v + 1))}
              aria-label="เพิ่มจำนวนเทรดฟรี"
              className="rounded-lg p-1 text-[#8E8C85] hover:text-[#F3F2EE]"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {showAdvanced && snapshot.rotation_candidates.length > 0 && (
          <div className="pt-3 border-t border-white/[0.06] flex flex-wrap gap-2">
            {snapshot.rotation_candidates.map((rc) => {
              const active = selectedRotations.includes(rc.buy_ticker);
              return (
                <button
                  key={rc.buy_ticker}
                  onClick={() => toggleRotation(rc.buy_ticker)}
                  className={`rounded-full border px-3 py-1.5 text-[13px] font-medium transition ${
                    active
                      ? "border-[#F3F2EE] bg-[#F3F2EE] text-[#0D0E0D]"
                      : "border-white/[0.08] bg-[#1C1E1C] text-[#C5C2BA]"
                  }`}
                >
                  + {rc.buy_ticker}
                </button>
              );
            })}
          </div>
        )}

        <button
          onClick={handleGenerate}
          disabled={loading}
          className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#F3F2EE] py-3 text-[14px] font-semibold text-[#0D0E0D] hover:bg-white disabled:opacity-50 transition"
        >
          {loading && <RefreshCw className="h-4 w-4 animate-spin" />}
          คำนวณคำสั่ง
        </button>
      </section>

      {error && (
        <div className="rounded-2xl border border-[#E87166]/25 bg-[#E87166]/10 px-4 py-3 text-[13px] text-[#E87166]">
          {error}
        </div>
      )}
      {successMsg && (
        <div className="rounded-2xl border border-[#4CC38A]/25 bg-[#4CC38A]/10 px-4 py-3 text-[13px] text-[#4CC38A]">
          {successMsg}
        </div>
      )}

      {plan && (
        <section className="card-sheet overflow-hidden">
          <div className="px-4 py-4 border-b border-white/[0.06] grid grid-cols-3 divide-x divide-white/[0.06] text-center num">
            <div className="px-2">
              <div className="text-[12px] text-[#8E8C85]">ซื้อ / ขาย</div>
              <div className="mt-1 text-[14px] font-bold">
                <span className="text-[#4CC38A]">{fmtTHB(plan.total_buy_thb)}</span>
                {plan.total_sell_thb > 0 && (
                  <span className="text-[#E87166]"> / {fmtTHB(plan.total_sell_thb)}</span>
                )}
              </div>
            </div>
            <div className="px-2">
              <div className="text-[12px] text-[#8E8C85]">Drift</div>
              <div className="mt-1 text-[14px] font-bold text-[#F3F2EE]">
                {plan.drift_before_l1_pct.toFixed(0)}%→
                <span className="text-[#4CC38A]">{plan.drift_after_l1_pct.toFixed(0)}%</span>
              </div>
            </div>
            <div className="px-2">
              <div className="text-[12px] text-[#8E8C85]">ค่าคอมฯ</div>
              <div className="mt-1 text-[14px] font-bold text-[#F3F2EE]">
                {fmtTHB(plan.total_fees_thb, 0)}
              </div>
            </div>
          </div>

          {plan.tickets.length === 0 ? (
            <div className="px-5 py-10 text-center text-[14px] text-[#8E8C85]">
              พอร์ตสมดุลแล้ว
            </div>
          ) : (
            <>
              <div className="divide-y divide-white/[0.06]">
                {plan.tickets.map((tk) => {
                  const isBuy = tk.action === "BUY";
                  const th = theses[tk.ticker] || null;
                  const tKey = `${tk.step}-${tk.ticker}`;
                  const thesisOpen = openThesisKey === tKey;
                  return (
                    <div key={tKey} className="px-4 sm:px-5 py-4 space-y-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-[18px] font-bold tracking-[-0.01em] text-[#F3F2EE]">
                              {tk.ticker}
                            </span>
                            <span
                              className={`rounded-full px-2.5 py-0.5 text-[12px] font-semibold ${
                                isBuy
                                  ? "bg-[#4CC38A]/15 text-[#4CC38A]"
                                  : "bg-[#E87166]/15 text-[#E87166]"
                              }`}
                            >
                              {isBuy ? "ซื้อ" : "ขาย"}
                            </span>
                            {tk.used_free_trade && (
                              <span className="text-[12px] font-medium text-[#4CC38A]">ฟรี</span>
                            )}
                          </div>
                          <div className="text-[13px] text-[#8E8C85] num mt-1">
                            {tk.current_weight_pct.toFixed(0)}% →{" "}
                            <span className="text-[#F3F2EE]">
                              {tk.post_trade_weight_pct.toFixed(0)}%
                            </span>
                          </div>
                        </div>

                        <div className="text-right shrink-0 num">
                          <div className="text-[17px] font-bold text-[#F3F2EE]">
                            {fmtTHB(tk.amount_thb, 0)}
                          </div>
                          <div className="text-[13px] text-[#8E8C85]">
                            {fmtUSD(tk.amount_usd, 0)} · {tk.estimated_shares.toFixed(3)}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => copyInstruction(tk.step, tk.dime_instruction)}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#1C1E1C] px-3 py-1.5 text-[12px] font-medium text-[#F3F2EE]"
                        >
                          {copiedIdx === tk.step ? (
                            <Check className="h-3.5 w-3.5 text-[#4CC38A]" />
                          ) : (
                            <Copy className="h-3.5 w-3.5 text-[#8E8C85]" />
                          )}
                          {copiedIdx === tk.step ? "คัดลอกแล้ว" : "คัดลอก"}
                        </button>
                        <button
                          onClick={() => setOpenThesisKey(thesisOpen ? null : tKey)}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#1C1E1C] px-3 py-1.5 text-[12px] font-medium text-[#C5C2BA]"
                        >
                          <BookOpen className="h-3.5 w-3.5 text-[#8E8C85]" />
                          Thesis
                        </button>
                      </div>

                      {thesisOpen && (
                        <div className="rounded-xl border border-white/[0.06] bg-[#101110] p-3.5">
                          <ThesisPanel ticker={tk.ticker} initialThesis={th} compact />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="p-4 border-t border-white/[0.06] bg-[#111211]">
                <button
                  onClick={handleExecute}
                  disabled={executing || plan.status === "EXECUTED"}
                  className={`w-full rounded-xl py-3 text-[14px] font-semibold transition ${
                    plan.status === "EXECUTED"
                      ? "border border-[#4CC38A]/30 bg-[#4CC38A]/10 text-[#4CC38A]"
                      : "bg-[#4CC38A] text-[#0B1B12] hover:opacity-95"
                  }`}
                >
                  {plan.status === "EXECUTED"
                    ? "บันทึกแล้ว"
                    : executing
                    ? "กำลังบันทึก..."
                    : "บันทึกการเทรดลงพอร์ต"}
                </button>
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}
