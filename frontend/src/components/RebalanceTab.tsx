"use client";

import React, { useEffect, useState } from "react";
import { Check, ChevronDown, ChevronUp, Copy, RefreshCw } from "lucide-react";
import type { PortfolioSnapshot, RebalanceMode, RebalancePlan, StockThesis } from "@/lib/types";
import { api, fmtTHB, fmtUSD } from "@/lib/api";
import ThesisPanel from "@/components/ThesisPanel";

interface Props {
  snapshot: PortfolioSnapshot;
  onPlanExecuted: () => void;
}

const MODES: { id: RebalanceMode; title: string; subtitle: string }[] = [
  {
    id: "smart_hybrid",
    title: "Smart Hybrid",
    subtitle: "ใช้เงินใหม่ก่อน ขายเฉพาะตัวที่เกินกรอบ แพงเกินจริง หรือพื้นฐานเสีย",
  },
  {
    id: "cash_flow_only",
    title: "DCA Only (ไม่ขาย)",
    subtitle: "นำเงินใหม่เติมเฉพาะตัวที่สัดส่วนต่ำและคุ้มค่า ไม่ขายเพื่อลดค่าคอมฯ",
  },
  {
    id: "full_precision",
    title: "Full Precision",
    subtitle: "ปรับทุกตัวกลับเข้าสัดส่วนเป้าหมายแบบละเอียดทั้งซื้อและขาย",
  },
];

export default function RebalanceTab({ snapshot, onPlanExecuted }: Props) {
  const [mode, setMode] = useState<RebalanceMode>("smart_hybrid");
  const [newDepositThb, setNewDepositThb] = useState<number>(
    snapshot.settings.default_monthly_dca_thb || 15000
  );
  const [useExistingCash, setUseExistingCash] = useState<boolean>(true);
  const [freeTrades, setFreeTrades] = useState<number>(snapshot.settings.free_trades_remaining);
  const [selectedRotations, setSelectedRotations] = useState<string[]>([]);
  const [customTilt, setCustomTilt] = useState<boolean>(false);
  const [growthPct, setGrowthPct] = useState<number>(
    Math.round(snapshot.settings.growth_weight * 100)
  );
  const [valuePct, setValuePct] = useState<number>(
    Math.round(snapshot.settings.value_weight * 100)
  );

  const [plan, setPlan] = useState<RebalancePlan | null>(null);
  const [theses, setTheses] = useState<Record<string, StockThesis>>({});
  const [openThesisTicker, setOpenThesisTicker] = useState<string | null>(null);
  const [savedPlans, setSavedPlans] = useState<
    { plan_id: string; created_at: string; status: string; plan: RebalancePlan }[]
  >([]);
  const [loading, setLoading] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const loadHistory = async () => {
    try {
      const res = await api.listPlans();
      setSavedPlans(res.plans || []);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadHistory();
  }, []);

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
      const qualityPct = Math.max(0, 100 - growthPct - valuePct);
      const res = await api.generateRebalancePlan({
        mode,
        new_deposit_thb: Math.max(0, newDepositThb),
        use_existing_cash: useExistingCash,
        free_trades_available: Math.max(0, freeTrades),
        allow_rotation_adds: selectedRotations.length > 0,
        rotation_tickers: selectedRotations,
        ...(customTilt
          ? {
              override_growth_weight: growthPct / 100,
              override_value_weight: valuePct / 100,
              override_quality_weight: qualityPct / 100,
            }
          : {}),
      });
      setPlan(res);
      loadHistory();
      loadThesesForPlan(res);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "สร้างแผนปรับพอร์ตไม่สำเร็จ");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!plan && snapshot.holdings.length > 0) {
      handleGenerate();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleExecute = async () => {
    if (!plan || plan.status === "EXECUTED") return;
    setExecuting(true);
    setError(null);
    try {
      const res = await api.executePlan(plan.plan_id, true);
      setPlan({ ...plan, status: "EXECUTED" });
      setSuccessMsg(
        `บันทึกคำสั่ง ${res.transactions_recorded} รายการลงพอร์ตและอัปเดตยอดเงินสดเรียบร้อยแล้ว`
      );
      loadHistory();
      onPlanExecuted();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "บันทึกแผนไม่สำเร็จ");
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
    <div className="space-y-7">
      {/* Controls */}
      <section className="rounded-lg border border-[#232327] bg-[#111113] p-5 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#1D1D21] pb-4">
          <div>
            <h2 className="text-base font-semibold text-[#F4F4F5]">
              คำนวณคำสั่งปรับพอร์ตสำหรับแอป Dime!
            </h2>
            <p className="text-xs text-[#71717A] mt-0.5">
              คำนวณยอดซื้อขายเป็นบาท (ขั้นต่ำ ฿50) จัดสรร Free Trade อัตโนมัติ พร้อม Investment Thesis ประกอบทุกคำสั่ง
            </p>
          </div>
          <button
            onClick={handleGenerate}
            disabled={loading}
            className="inline-flex items-center justify-center gap-2 rounded-md bg-[#F4F4F5] px-4 py-2 text-xs font-medium text-[#0A0A0B] hover:bg-white disabled:opacity-50 transition"
          >
            {loading && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
            คำนวณแผนใหม่
          </button>
        </div>

        {/* Mode Selector */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {MODES.map((m) => {
            const active = mode === m.id;
            return (
              <button
                key={m.id}
                onClick={() => setMode(m.id)}
                className={`text-left rounded-md border p-3.5 transition ${
                  active
                    ? "border-[#52525B] bg-[#18181B]"
                    : "border-[#232327] bg-[#111113] hover:border-[#323238]"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#F4F4F5]">{m.title}</span>
                  <span
                    className={`h-2 w-2 rounded-full ${
                      active ? "bg-[#10B981]" : "bg-[#27272A]"
                    }`}
                  />
                </div>
                <p className="mt-1 text-[11px] text-[#A1A1AA] leading-relaxed">{m.subtitle}</p>
              </button>
            );
          })}
        </div>

        {/* Inputs Row */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5 pt-1 text-xs">
          <div>
            <label className="block text-[11px] font-medium text-[#A1A1AA] mb-1.5">
              เงินฝากใหม่รอบนี้ (บาท)
            </label>
            <input
              type="number"
              min={0}
              step={500}
              value={newDepositThb}
              onChange={(e) => setNewDepositThb(Number(e.target.value) || 0)}
              className="w-full rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-3 py-2 text-sm font-medium text-[#F4F4F5] num focus:border-[#52525B] focus:outline-none"
            />
            <div className="mt-2 flex flex-wrap gap-1.5">
              {[0, 5000, 15000, 30000, 50000].map((amt) => (
                <button
                  key={amt}
                  onClick={() => setNewDepositThb(amt)}
                  className={`rounded px-2 py-0.5 text-[11px] num border transition ${
                    newDepositThb === amt
                      ? "border-[#F4F4F5] bg-[#F4F4F5] text-[#0A0A0B]"
                      : "border-[#232327] bg-[#161619] text-[#A1A1AA] hover:text-[#F4F4F5]"
                  }`}
                >
                  {amt === 0 ? "฿0" : `+฿${(amt / 1000).toFixed(0)}k`}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <label className="text-[11px] font-medium text-[#A1A1AA]">
                สิทธิ์เทรดฟรี Dime! คงเหลือ
              </label>
              <span className="text-sm font-semibold text-[#F4F4F5] num">{freeTrades} ครั้ง</span>
            </div>
            <input
              type="range"
              min={0}
              max={10}
              value={freeTrades}
              onChange={(e) => setFreeTrades(Number(e.target.value))}
              className="w-full accent-[#10B981]"
            />
            <label className="flex items-center gap-2 text-xs text-[#A1A1AA] cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={useExistingCash}
                onChange={(e) => setUseExistingCash(e.target.checked)}
                className="accent-[#10B981]"
              />
              รวมเงินสดส่วนเกินในพอร์ต ({fmtTHB(snapshot.total_cash_thb)})
            </label>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-[11px] font-medium text-[#A1A1AA]">
                ทดลองปรับน้ำหนัก Value / Growth
              </label>
              <input
                type="checkbox"
                checked={customTilt}
                onChange={(e) => setCustomTilt(e.target.checked)}
                className="accent-[#10B981]"
              />
            </div>
            <div className={customTilt ? "space-y-1.5" : "space-y-1.5 opacity-35 pointer-events-none"}>
              <div className="flex justify-between text-[11px] text-[#A1A1AA] num">
                <span>Growth {growthPct}%</span>
                <span>Value {valuePct}%</span>
                <span>Quality {Math.max(0, 100 - growthPct - valuePct)}%</span>
              </div>
              <input
                type="range"
                min={10}
                max={80}
                value={growthPct}
                onChange={(e) => {
                  const g = Number(e.target.value);
                  setGrowthPct(g);
                  if (g + valuePct > 95) setValuePct(95 - g);
                }}
                className="w-full accent-[#E4E4E7]"
              />
              <input
                type="range"
                min={10}
                max={80}
                value={valuePct}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setValuePct(v);
                  if (growthPct + v > 95) setGrowthPct(95 - v);
                }}
                className="w-full accent-[#10B981]"
              />
            </div>
          </div>
        </div>

        {/* Watchlist Rotation Adds */}
        {snapshot.rotation_candidates.length > 0 && (
          <div className="pt-3 border-t border-[#1D1D21]">
            <div className="text-[11px] font-medium text-[#71717A] mb-2">
              เพิ่มหุ้นเด่นจาก Watchlist เข้าแผนรอบนี้ (ไม่บังคับ)
            </div>
            <div className="flex flex-wrap gap-2">
              {snapshot.rotation_candidates.map((rc) => {
                const active = selectedRotations.includes(rc.buy_ticker);
                return (
                  <button
                    key={rc.buy_ticker}
                    onClick={() => toggleRotation(rc.buy_ticker)}
                    className={`rounded-md border px-2.5 py-1 text-xs transition ${
                      active
                        ? "border-[#F4F4F5] bg-[#F4F4F5] text-[#0A0A0B]"
                        : "border-[#232327] bg-[#161619] text-[#E4E4E7] hover:border-[#3F3F46]"
                    }`}
                  >
                    <span className="font-semibold">{rc.buy_ticker}</span>{" "}
                    <span className={active ? "text-[#3F3F46]" : "text-[#10B981]"}>
                      +{rc.score_advantage.toFixed(0)} pts
                    </span>{" "}
                    <span className={active ? "text-[#52525B]" : "text-[#71717A]"}>
                      · MoS {rc.buy_margin_of_safety_pct >= 0 ? "+" : ""}
                      {rc.buy_margin_of_safety_pct.toFixed(0)}%
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {error && (
        <div className="rounded-md border border-[#3F1D21] bg-[#190F11] px-4 py-3 text-xs text-[#EF4444]">
          {error}
        </div>
      )}
      {successMsg && (
        <div className="rounded-md border border-[#143529] bg-[#0D1E18] px-4 py-3 text-xs text-[#10B981]">
          {successMsg}
        </div>
      )}

      {/* Trade Blotter Output */}
      {plan && (
        <section className="rounded-lg border border-[#232327] bg-[#111113] overflow-hidden">
          <div className="px-5 py-4 border-b border-[#1D1D21] flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-8 gap-y-2 text-xs">
              <div>
                <div className="text-[11px] text-[#71717A]">ยอดซื้อ / ยอดขาย</div>
                <div className="mt-0.5 font-semibold num">
                  <span className="text-[#10B981]">ซื้อ {fmtTHB(plan.total_buy_thb)}</span>
                  {plan.total_sell_thb > 0 && (
                    <span className="text-[#EF4444]"> · ขาย {fmtTHB(plan.total_sell_thb)}</span>
                  )}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[#71717A]">Portfolio Drift (L1)</div>
                <div className="mt-0.5 font-semibold text-[#F4F4F5] num">
                  {plan.drift_before_l1_pct.toFixed(1)}% →{" "}
                  <span className="text-[#10B981]">{plan.drift_after_l1_pct.toFixed(1)}%</span>
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[#71717A]">ค่าธรรมเนียมรวมประมาณการ</div>
                <div className="mt-0.5 font-semibold text-[#F4F4F5] num">
                  {fmtTHB(plan.total_fees_thb, 2)}{" "}
                  <span className="font-normal text-[#71717A]">
                    (ประหยัด {fmtTHB(plan.total_fee_saved_by_free_trades_thb, 2)})
                  </span>
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[#71717A]">เงินสดหลังปรับพอร์ต</div>
                <div className="mt-0.5 font-semibold text-[#F4F4F5] num">
                  {fmtTHB(plan.post_trade_cash_thb)} ({plan.post_trade_cash_pct.toFixed(1)}%)
                </div>
              </div>
            </div>

            {plan.tickets.length > 0 && (
              <button
                onClick={handleExecute}
                disabled={executing || plan.status === "EXECUTED"}
                className={`rounded-md px-4 py-2 text-xs font-medium transition shrink-0 ${
                  plan.status === "EXECUTED"
                    ? "border border-[#143529] bg-[#0D1E18] text-[#10B981] cursor-default"
                    : "bg-[#10B981] text-[#052016] hover:bg-[#34D399]"
                }`}
              >
                {plan.status === "EXECUTED"
                  ? "บันทึกการเทรดแล้ว"
                  : executing
                  ? "กำลังบันทึก..."
                  : "ทำรายการใน Dime! แล้ว → อัปเดตพอร์ต"}
              </button>
            )}
          </div>

          <div className="px-5 py-3 bg-[#0D0D0F] border-b border-[#1D1D21] text-xs text-[#A1A1AA] space-y-1.5">
            {plan.summary_notes.map((n, i) => {
              const isGuardrail = n.startsWith("Value Guardrail:");
              return (
                <div key={i} className={isGuardrail ? "text-[#F59E0B]" : ""}>
                  • {n}
                </div>
              );
            })}
          </div>

          {plan.tickets.length > 0 && (
            <div className="divide-y divide-[#1C1C20]">
              {plan.tickets.map((tk) => {
                const isBuy = tk.action === "BUY";
                const th = theses[tk.ticker] || null;
                const thesisOpen = openThesisTicker === `${tk.step}-${tk.ticker}`;
                return (
                  <div key={`${tk.step}-${tk.ticker}`} className="px-5 py-4 space-y-3">
                    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                      <div className="flex items-start gap-3.5 min-w-0">
                        <span className="mono-num text-xs text-[#71717A] pt-0.5 w-5 shrink-0">
                          {String(tk.step).padStart(2, "0")}
                        </span>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`text-xs font-semibold uppercase tracking-wide ${
                                isBuy ? "text-[#10B981]" : "text-[#EF4444]"
                              }`}
                            >
                              {tk.action}
                            </span>
                            <span className="text-sm font-semibold text-[#F4F4F5]">
                              {tk.ticker}
                            </span>
                            <span className="text-xs text-[#71717A]">{tk.name}</span>
                            {tk.used_free_trade && (
                              <span className="rounded border border-[#232327] bg-[#18181B] px-1.5 py-0.5 text-[10px] font-medium text-[#10B981]">
                                Free Trade (-{fmtTHB(tk.fee_saved_thb, 2)})
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-xs text-[#A1A1AA]">{tk.reason}</p>
                          <div className="mt-2 flex flex-wrap items-center gap-2">
                            <div className="inline-flex items-center gap-2 rounded border border-[#232327] bg-[#0A0A0B] px-2.5 py-1 text-[11px] mono-num text-[#E4E4E7]">
                              <span>{tk.dime_instruction}</span>
                              <button
                                onClick={() => copyInstruction(tk.step, tk.dime_instruction)}
                                className="inline-flex items-center text-[#71717A] hover:text-white ml-1"
                              >
                                {copiedIdx === tk.step ? (
                                  <Check className="h-3 w-3 text-[#10B981]" />
                                ) : (
                                  <Copy className="h-3 w-3" />
                                )}
                              </button>
                            </div>

                            <button
                              onClick={() =>
                                setOpenThesisTicker(
                                  thesisOpen ? null : `${tk.step}-${tk.ticker}`
                                )
                              }
                              className="inline-flex items-center gap-1 rounded border border-[#232327] bg-[#161619] px-2.5 py-1 text-[11px] text-[#A1A1AA] hover:border-[#3F3F46] hover:text-white transition"
                            >
                              Thesis &amp; ลิงก์อ่านข่าว
                              {thesisOpen ? (
                                <ChevronUp className="h-3 w-3" />
                              ) : (
                                <ChevronDown className="h-3 w-3" />
                              )}
                            </button>
                          </div>
                        </div>
                      </div>

                      <div className="grid grid-cols-3 lg:text-right gap-6 shrink-0 text-xs num pl-8 lg:pl-0">
                        <div>
                          <div className="text-[11px] text-[#71717A]">ยอดทำรายการ</div>
                          <div className="font-semibold text-[#F4F4F5] text-sm">
                            {fmtTHB(tk.amount_thb, 0)}
                          </div>
                          <div className="text-[11px] text-[#71717A]">
                            {fmtUSD(tk.amount_usd)} · {tk.estimated_shares.toFixed(4)} sh
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-[#71717A]">สัดส่วนหลังทำ</div>
                          <div className="font-medium text-[#E4E4E7]">
                            {tk.current_weight_pct.toFixed(1)}% → {tk.post_trade_weight_pct.toFixed(1)}%
                          </div>
                          <div className="text-[11px] text-[#71717A]">
                            เป้า {tk.target_weight_pct.toFixed(1)}%
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-[#71717A]">ค่าธรรมเนียม</div>
                          <div className="font-medium text-[#E4E4E7]">
                            {fmtTHB(tk.total_cost_thb, 2)}
                          </div>
                          <div className="text-[11px] text-[#71717A]">
                            Comm {fmtTHB(tk.commission_thb, 2)}
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Inline Investment Thesis & Research Outbound Links */}
                    {thesisOpen && (
                      <div className="ml-0 lg:ml-8 rounded-md border border-[#232327] bg-[#0D0D0F] p-4">
                        <ThesisPanel ticker={tk.ticker} initialThesis={th} />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* History */}
      {savedPlans.length > 0 && (
        <section className="rounded-lg border border-[#232327] bg-[#111113] overflow-hidden">
          <div className="px-5 py-3 border-b border-[#1D1D21] text-xs font-medium text-[#F4F4F5]">
            ประวัติแผนปรับพอร์ตล่าสุด
          </div>
          <div className="divide-y divide-[#1C1C20]">
            {savedPlans.slice(0, 6).map((item) => (
              <div
                key={item.plan_id}
                onClick={() => {
                  setPlan(item.plan);
                  loadThesesForPlan(item.plan);
                }}
                className="px-5 py-3 flex flex-wrap items-center justify-between gap-2 text-xs hover:bg-[#17171A] cursor-pointer"
              >
                <div className="flex items-center gap-3">
                  <span className="mono-num font-medium text-[#F4F4F5]">{item.plan_id}</span>
                  <span className="text-[#71717A]">
                    {new Date(item.created_at).toLocaleString()}
                  </span>
                  <span className="text-[#A1A1AA]">{item.plan.mode}</span>
                </div>
                <div className="flex items-center gap-4 num">
                  <span className="text-[#A1A1AA]">{item.plan.tickets.length} คำสั่ง</span>
                  <span className="font-medium text-[#F4F4F5]">
                    ซื้อ {fmtTHB(item.plan.total_buy_thb)}
                  </span>
                  <span
                    className={`text-[11px] font-medium ${
                      item.status === "EXECUTED" ? "text-[#10B981]" : "text-[#71717A]"
                    }`}
                  >
                    {item.status}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
