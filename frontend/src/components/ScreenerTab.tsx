"use client";

import React, { useEffect, useState } from "react";
import { ChevronDown, ChevronUp, Plus, RefreshCw, Search } from "lucide-react";
import type { PortfolioSnapshot, StockScoreCard } from "@/lib/types";
import {
  api,
  fmtPct,
  fmtUSD,
  regimeLabel,
  regimeTone,
  signalTone,
} from "@/lib/api";
import ThesisPanel from "@/components/ThesisPanel";

interface Props {
  snapshot: PortfolioSnapshot;
  onPortfolioChanged: () => void;
}

export default function ScreenerTab({ snapshot, onPortfolioChanged }: Props) {
  const [stocks, setStocks] = useState<StockScoreCard[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [sectorFilter, setSectorFilter] = useState("ALL");
  const [regimeFilter, setRegimeFilter] = useState("ALL");
  const [expandedTicker, setExpandedTicker] = useState<string | null>(null);
  const [newTicker, setNewTicker] = useState("");
  const [addingTicker, setAddingTicker] = useState(false);
  const [quickAddTarget, setQuickAddTarget] = useState<StockScoreCard | null>(null);
  const [quickThb, setQuickThb] = useState(10000);
  const [msg, setMsg] = useState<string | null>(null);

  const loadScreener = async (refresh = false) => {
    setLoading(true);
    try {
      const res = await api.getScreener(refresh);
      setStocks(res.stocks || []);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadScreener(false);
  }, []);

  const handleAddTicker = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTicker.trim()) return;
    setAddingTicker(true);
    setMsg(null);
    try {
      const res = await api.addTickerToUniverse(newTicker.trim());
      setMsg(
        `เพิ่ม ${res.added} (${res.scorecard.name}) แล้ว — คะแนนรวม ${res.scorecard.composite_score}`
      );
      setNewTicker("");
      setExpandedTicker(res.added);
      await loadScreener(false);
    } catch (err: unknown) {
      setMsg(err instanceof Error ? err.message : "เพิ่มหุ้นไม่สำเร็จ");
    } finally {
      setAddingTicker(false);
    }
  };

  const handleBuyIntoPortfolio = async () => {
    if (!quickAddTarget || quickThb < 50) return;
    const fx = snapshot.usd_thb_rate;
    const amtUsd = quickThb / fx;
    const shares = amtUsd / quickAddTarget.price_usd;
    await api.recordTransaction({
      ticker: quickAddTarget.ticker,
      action: "BUY",
      shares: Number(shares.toFixed(6)),
      price_usd: quickAddTarget.price_usd,
      amount_usd: Number(amtUsd.toFixed(2)),
      amount_thb: quickThb,
      fx_rate: fx,
      notes: "Added from US Growth Screener",
    });
    setQuickAddTarget(null);
    setMsg(`บันทึกการซื้อ ${quickAddTarget.ticker} จำนวน ฿${quickThb.toLocaleString()} แล้ว`);
    onPortfolioChanged();
    loadScreener(false);
  };

  const sectors = ["ALL", ...Array.from(new Set(stocks.map((s) => s.sector))).sort()];
  const filtered = stocks.filter((s) => {
    if (sectorFilter !== "ALL" && s.sector !== sectorFilter) return false;
    if (regimeFilter !== "ALL" && s.valuation_regime !== regimeFilter) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      return s.ticker.toLowerCase().includes(q) || s.name.toLowerCase().includes(q);
    }
    return true;
  });

  return (
    <div className="space-y-6">
      {/* Rotation Candidates */}
      {snapshot.rotation_candidates.length > 0 && (
        <section className="rounded-lg border border-[#232327] bg-[#111113] p-4">
          <div className="text-xs font-medium text-[#F4F4F5] mb-3">
            หุ้น US Growth ที่คะแนนคุ้มค่ากว่าตัวต่ำสุดในพอร์ต (คลิกเพื่ออ่าน Investment Thesis)
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {snapshot.rotation_candidates.map((rc) => (
              <button
                key={rc.buy_ticker}
                onClick={() => setExpandedTicker(rc.buy_ticker)}
                className="text-left rounded-md border border-[#232327] bg-[#161619] p-3 hover:border-[#3F3F46] transition"
              >
                <div className="flex items-baseline justify-between">
                  <span className="font-semibold text-sm text-[#F4F4F5]">{rc.buy_ticker}</span>
                  <span className="text-[11px] font-medium text-[#10B981] num">
                    +{rc.score_advantage.toFixed(1)} vs {rc.replace_ticker}
                  </span>
                </div>
                <div className="text-[11px] text-[#71717A] truncate mt-0.5">{rc.buy_name}</div>
                <div className="mt-2 flex items-center justify-between text-[11px] text-[#A1A1AA] num">
                  <span>G {rc.buy_growth_score.toFixed(0)}</span>
                  <span>V {rc.buy_value_score.toFixed(0)}</span>
                  <span className="text-[#10B981]">
                    MoS {fmtPct(rc.buy_margin_of_safety_pct)}
                  </span>
                </div>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Filter & Add Ticker Toolbar */}
      <section className="flex flex-col lg:flex-row gap-3 items-stretch lg:items-center justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="h-3.5 w-3.5 text-[#71717A] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="ค้นหาชื่อหุ้น..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="rounded-md border border-[#2E2E34] bg-[#111113] pl-8 pr-3 py-1.5 text-xs text-[#F4F4F5] placeholder:text-[#71717A] focus:border-[#52525B] focus:outline-none w-44"
            />
          </div>
          <select
            value={sectorFilter}
            onChange={(e) => setSectorFilter(e.target.value)}
            className="rounded-md border border-[#2E2E34] bg-[#111113] px-2.5 py-1.5 text-xs text-[#E4E4E7]"
          >
            {sectors.map((sec) => (
              <option key={sec} value={sec}>
                {sec === "ALL" ? "ทุกกลุ่มอุตสาหกรรม" : sec}
              </option>
            ))}
          </select>
          <select
            value={regimeFilter}
            onChange={(e) => setRegimeFilter(e.target.value)}
            className="rounded-md border border-[#2E2E34] bg-[#111113] px-2.5 py-1.5 text-xs text-[#E4E4E7]"
          >
            <option value="ALL">ทุกระดับราคา</option>
            <option value="DEEP_GARP_VALUE">Undervalued</option>
            <option value="ATTRACTIVE_GROWTH">Attractive</option>
            <option value="FAIR_VALUE">Fair</option>
            <option value="STRETCHED">Stretched</option>
            <option value="OVERHEATED">Overheated</option>
          </select>
        </div>

        <form onSubmit={handleAddTicker} className="flex items-center gap-2">
          <input
            type="text"
            placeholder="เพิ่มหุ้น US (เช่น PLTR, AAPL)"
            value={newTicker}
            onChange={(e) => setNewTicker(e.target.value.toUpperCase())}
            className="rounded-md border border-[#2E2E34] bg-[#111113] px-3 py-1.5 text-xs text-[#F4F4F5] placeholder:text-[#71717A] uppercase w-44 focus:border-[#52525B] focus:outline-none"
          />
          <button
            type="submit"
            disabled={addingTicker}
            className="inline-flex items-center gap-1 rounded-md bg-[#F4F4F5] px-3 py-1.5 text-xs font-medium text-[#0A0A0B] hover:bg-white"
          >
            <Plus className="h-3.5 w-3.5" />
            {addingTicker ? "กำลังดึง..." : "เพิ่มหุ้น"}
          </button>
          <button
            type="button"
            onClick={() => loadScreener(true)}
            className="rounded-md border border-[#2E2E34] bg-[#111113] p-1.5 text-[#A1A1AA] hover:text-white"
            title="อัปเดตข้อมูล Yahoo Finance"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </form>
      </section>

      {msg && (
        <div className="rounded-md border border-[#143529] bg-[#0D1E18] px-4 py-2.5 text-xs text-[#10B981]">
          {msg}
        </div>
      )}

      {/* Screener Table with Expandable Scraped Thesis + Link-Outs */}
      <section className="rounded-lg border border-[#232327] bg-[#111113] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#1D1D21] flex items-center justify-between">
          <div className="text-sm font-medium text-[#F4F4F5]">
            US Growth × Value Screener ({filtered.length})
          </div>
          <span className="text-xs text-[#71717A]">
            คลิกที่หุ้นเพื่ออ่าน Investment Thesis และลิงก์บทวิเคราะห์ต้นฉบับ
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#1D1D21] text-[11px] font-medium text-[#71717A]">
              <tr>
                <th className="px-5 py-3">หุ้น</th>
                <th className="px-3 py-3 text-right">ราคา</th>
                <th className="px-3 py-3 text-right">Score</th>
                <th className="px-3 py-3 text-right">G / V / Q</th>
                <th className="px-3 py-3 text-right">Rev YoY / R40</th>
                <th className="px-3 py-3 text-right">Fwd P/E / PEG</th>
                <th className="px-3 py-3 text-right">Fair Val / Dime Tgt</th>
                <th className="px-3 py-3 text-left">ระดับราคา</th>
                <th className="px-4 py-3 text-right"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1C1C20]">
              {filtered.map((s) => {
                const isOpen = expandedTicker === s.ticker;
                return (
                  <React.Fragment key={s.ticker}>
                    <tr
                      onClick={() => setExpandedTicker(isOpen ? null : s.ticker)}
                      className="hover:bg-[#17171A] cursor-pointer transition-colors"
                    >
                      <td className="px-5 py-3">
                        <div className="flex items-center gap-2">
                          {isOpen ? (
                            <ChevronUp className="h-3.5 w-3.5 text-[#A1A1AA]" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5 text-[#52525B]" />
                          )}
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="font-semibold text-[13px] text-[#F4F4F5]">
                                {s.ticker}
                              </span>
                              {s.is_held && (
                                <span className="rounded border border-[#232327] bg-[#18181B] px-1.5 py-0.5 text-[10px] font-medium text-[#10B981]">
                                  ถืออยู่
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-[#71717A] truncate max-w-[165px]">
                              {s.name} · {s.sector}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-3 text-right num">
                        <div className="font-medium text-[#F4F4F5]">{fmtUSD(s.price_usd)}</div>
                        <div
                          className={`text-[10px] ${
                            s.day_change_pct >= 0 ? "text-[#10B981]" : "text-[#EF4444]"
                          }`}
                        >
                          {fmtPct(s.day_change_pct)}
                        </div>
                      </td>
                      <td className="px-3 py-3 text-right mono-num font-semibold text-[#F4F4F5]">
                        {s.composite_score.toFixed(1)}
                      </td>
                      <td className="px-3 py-3 text-right mono-num text-[11px] text-[#A1A1AA]">
                        {s.growth_score.toFixed(0)} / {s.value_score.toFixed(0)} /{" "}
                        {s.quality_score.toFixed(0)}
                      </td>
                      <td className="px-3 py-3 text-right num">
                        <div className="text-[#E4E4E7]">{fmtPct(s.revenue_growth_pct)}</div>
                        <div className="text-[11px] text-[#71717A]">
                          R40: {s.rule_of_40.toFixed(0)}
                        </div>
                      </td>
                      <td className="px-3 py-3 text-right num">
                        <div className="text-[#E4E4E7]">
                          {s.forward_pe ? `${s.forward_pe.toFixed(1)}x` : "—"}
                        </div>
                        <div className="text-[11px] text-[#71717A]">
                          PEG {s.computed_peg ? s.computed_peg.toFixed(2) : "—"}
                        </div>
                      </td>
                      <td className="px-3 py-3 text-right num">
                        <div className="text-[#F4F4F5]">
                          {fmtUSD(s.fair_value_usd)}{" "}
                          <span
                            className={`text-[10px] font-medium ${
                              s.margin_of_safety_pct >= 0 ? "text-[#10B981]" : "text-[#F59E0B]"
                            }`}
                          >
                            ({fmtPct(s.margin_of_safety_pct)})
                          </span>
                        </div>
                        <div className="text-[11px] text-[#71717A]">
                          {s.analyst_target_usd
                            ? `Wall St. ${fmtUSD(s.analyst_target_usd)}`
                            : `DCF ${fmtUSD(s.dcf_fair_value_usd)}`}
                        </div>
                      </td>
                      <td className="px-3 py-3">
                        <div className="flex flex-col items-start gap-0.5">
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${regimeTone(
                              s.valuation_regime
                            )}`}
                          >
                            {regimeLabel(s.valuation_regime)}
                          </span>
                          <span className={`text-[10px] ${signalTone(s.action_signal)}`}>
                            {s.action_signal.replaceAll("_", " ")}
                          </span>
                        </div>
                      </td>
                      <td
                        className="px-4 py-3 text-right"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          onClick={() => setQuickAddTarget(s)}
                          className="rounded border border-[#2E2E34] bg-[#161619] px-2.5 py-1 text-[11px] font-medium text-[#E4E4E7] hover:bg-[#232327]"
                        >
                          + ซื้อเข้าพอร์ต
                        </button>
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="bg-[#0D0D0F]">
                        <td colSpan={9} className="px-7 py-5 border-t border-[#1D1D21]">
                          <ThesisPanel ticker={s.ticker} />
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Quick Buy Modal */}
      {quickAddTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-sm rounded-lg border border-[#2E2E34] bg-[#111113] p-5 space-y-4">
            <div>
              <h3 className="text-sm font-semibold text-[#F4F4F5]">
                บันทึกซื้อ {quickAddTarget.ticker} ({quickAddTarget.name})
              </h3>
              <p className="text-xs text-[#71717A] mt-0.5 num">
                ราคา {fmtUSD(quickAddTarget.price_usd)} · FX ฿{snapshot.usd_thb_rate.toFixed(2)}/USD
              </p>
            </div>
            <div>
              <label className="block text-xs text-[#A1A1AA] mb-1">
                จำนวนเงิน (บาท, ขั้นต่ำ ฿50)
              </label>
              <input
                type="number"
                min={50}
                step={500}
                value={quickThb}
                onChange={(e) => setQuickThb(Number(e.target.value) || 0)}
                className="w-full rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-3 py-2 text-sm text-[#F4F4F5] num"
              />
              <p className="text-[11px] text-[#10B981] mt-1 num">
                ≈ {(quickThb / snapshot.usd_thb_rate / quickAddTarget.price_usd).toFixed(5)} หุ้น
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setQuickAddTarget(null)}
                className="rounded-md border border-[#2E2E34] px-3.5 py-1.5 text-xs text-[#A1A1AA]"
              >
                ยกเลิก
              </button>
              <button
                onClick={handleBuyIntoPortfolio}
                className="rounded-md bg-[#F4F4F5] px-4 py-1.5 text-xs font-medium text-[#0A0A0B] hover:bg-white"
              >
                บันทึก
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
