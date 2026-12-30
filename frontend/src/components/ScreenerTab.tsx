"use client";

import React, { useEffect, useState } from "react";
import { Plus, RefreshCw, Search } from "lucide-react";
import type { PortfolioSnapshot, StockScoreCard } from "@/lib/types";
import { api, fmtPct, fmtUSD } from "@/lib/api";
import ThesisPanel from "@/components/ThesisPanel";
import ApproachBar from "@/components/ApproachBar";
import { pushBackHandler } from "@/lib/backNav";

interface Props {
  snapshot: PortfolioSnapshot;
  onSelectApproach: (id: string) => void;
  switchingApproach: boolean;
  onPortfolioChanged: () => void;
}

const REGIME_FILTERS = [
  { id: "ALL", label: "ทั้งหมด" },
  { id: "DEEP_GARP_VALUE", label: "คุ้มค่า" },
  { id: "ATTRACTIVE_GROWTH", label: "น่าสนใจ" },
  { id: "OVERHEATED", label: "แพง" },
];

function mosColor(mos: number, regime: string): string {
  if (regime === "OVERHEATED" || mos < -15) return "text-[#E87166]";
  if (regime === "STRETCHED" || mos < 0) return "text-[#D9A74A]";
  return "text-[#4CC38A]";
}

export default function ScreenerTab({
  snapshot,
  onSelectApproach,
  switchingApproach,
  onPortfolioChanged,
}: Props) {
  const [stocks, setStocks] = useState<StockScoreCard[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [regimeFilter, setRegimeFilter] = useState("ALL");
  const [expandedTicker, setExpandedTicker] = useState<string | null>(null);
  const [newTicker, setNewTicker] = useState("");
  const [addingTicker, setAddingTicker] = useState(false);
  const [quickAddTarget, setQuickAddTarget] = useState<StockScoreCard | null>(null);
  const [quickThbInput, setQuickThbInput] = useState("10000");
  const quickThb = Number.parseFloat(quickThbInput) || 0;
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
  }, [snapshot.settings.preset]);

  useEffect(() => {
    if (!quickAddTarget) return;
    return pushBackHandler(() => {
      setQuickAddTarget(null);
      return true;
    });
  }, [quickAddTarget]);

  useEffect(() => {
    if (!expandedTicker) return;
    return pushBackHandler(() => {
      setExpandedTicker(null);
      return true;
    });
  }, [expandedTicker]);

  const handleAddTicker = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTicker.trim()) return;
    setAddingTicker(true);
    setMsg(null);
    try {
      const res = await api.addTickerToUniverse(newTicker.trim());
      setMsg(`เพิ่ม ${res.added} แล้ว`);
      setNewTicker("");
      setExpandedTicker(res.added);
      await loadScreener(false);
    } catch (err: unknown) {
      setMsg(err instanceof Error ? err.message : "เพิ่มไม่สำเร็จ");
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
      notes: "Screener",
    });
    setQuickAddTarget(null);
    setMsg(`ซื้อ ${quickAddTarget.ticker} ฿${quickThb.toLocaleString()} แล้ว`);
    onPortfolioChanged();
    loadScreener(false);
  };

  const filtered = stocks.filter((s) => {
    if (regimeFilter !== "ALL" && s.valuation_regime !== regimeFilter) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      return s.ticker.toLowerCase().includes(q) || s.name.toLowerCase().includes(q);
    }
    return true;
  });

  return (
    <div className="space-y-4">
      <ApproachBar
        activePreset={snapshot.settings.preset}
        busy={switchingApproach || loading}
        onSelect={onSelectApproach}
      />

      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="h-4 w-4 text-[#8E8C85] absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="ค้นหาหุ้น..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full rounded-xl border border-white/[0.08] bg-[#151615] pl-10 pr-3 py-2.5 text-[14px] text-[#F3F2EE] placeholder:text-[#5D5B55] focus:border-white/20 focus:outline-none"
            />
          </div>

          <form onSubmit={handleAddTicker} className="flex items-center gap-1.5">
            <input
              type="text"
              placeholder="TICKER"
              value={newTicker}
              onChange={(e) => setNewTicker(e.target.value.toUpperCase())}
              className="w-24 rounded-xl border border-white/[0.08] bg-[#151615] px-3 py-2.5 text-[14px] text-[#F3F2EE] placeholder:text-[#5D5B55] uppercase focus:border-white/20 focus:outline-none"
            />
            <button
              type="submit"
              disabled={addingTicker}
              aria-label="เพิ่มหุ้น"
              className="h-10 w-10 inline-flex items-center justify-center rounded-xl bg-[#F3F2EE] text-[#0D0E0D]"
            >
              <Plus className="h-5 w-5" />
            </button>
          </form>

          <button
            type="button"
            onClick={() => loadScreener(true)}
            aria-label="รีเฟรช"
            className="h-10 w-10 inline-flex items-center justify-center rounded-xl border border-white/[0.08] bg-[#151615] text-[#C5C2BA]"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
          {REGIME_FILTERS.map((f) => (
            <button
              key={f.id}
              onClick={() => setRegimeFilter(f.id)}
              className={`rounded-full px-3.5 py-1.5 text-[13px] font-medium whitespace-nowrap transition ${
                regimeFilter === f.id
                  ? "bg-[#282A28] text-[#F3F2EE]"
                  : "border border-white/[0.06] bg-transparent text-[#8E8C85]"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </section>

      {msg && (
        <div className="rounded-2xl border border-[#4CC38A]/25 bg-[#4CC38A]/10 px-4 py-3 text-[13px] text-[#4CC38A]">
          {msg}
        </div>
      )}

      {/* Clean Ticker-Only Screener List */}
      <section className="card-sheet overflow-hidden">
        <div className="divide-y divide-white/[0.06]">
          {filtered.map((s) => {
            const isOpen = expandedTicker === s.ticker;
            return (
              <div key={s.ticker}>
                <div
                  onClick={() => setExpandedTicker(isOpen ? null : s.ticker)}
                  className="px-4 sm:px-5 py-4 hover:bg-white/[0.025] active:bg-white/[0.04] cursor-pointer space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-[18px] tracking-[-0.01em] text-[#F3F2EE]">
                          {s.ticker}
                        </span>
                        {s.is_held && (
                          <span className="rounded-full bg-[#4CC38A]/15 px-2 py-0.5 text-[11px] font-medium text-[#4CC38A]">
                            ในพอร์ต
                          </span>
                        )}
                      </div>
                      <div className="text-[13px] text-[#8E8C85] truncate mt-0.5">{s.name}</div>
                    </div>

                    <div className="text-right shrink-0 num">
                      <div className="font-bold text-[16px] text-[#F3F2EE]">
                        {fmtUSD(s.price_usd)}
                      </div>
                      <div
                        className={`text-[13px] font-medium ${
                          s.day_change_pct >= 0 ? "text-[#4CC38A]" : "text-[#E87166]"
                        }`}
                      >
                        {fmtPct(s.day_change_pct)}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 text-[13px] num">
                    <div className="flex items-center gap-2 text-[#8E8C85]">
                      <span>
                        Score{" "}
                        <span className="font-semibold text-[#F3F2EE]">
                          {s.composite_score.toFixed(0)}
                        </span>
                      </span>
                      <span className="text-[#5D5B55]">·</span>
                      <span>
                        เป้า <span className="text-[#C5C2BA]">{fmtUSD(s.fair_value_usd, 0)}</span>{" "}
                        <span
                          className={`font-medium ${mosColor(
                            s.margin_of_safety_pct,
                            s.valuation_regime
                          )}`}
                        >
                          {fmtPct(s.margin_of_safety_pct)}
                        </span>
                      </span>
                    </div>

                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        setQuickAddTarget(s);
                      }}
                      className="h-8 w-8 inline-flex items-center justify-center rounded-full border border-white/[0.1] bg-[#1C1E1C] text-[#F3F2EE] active:bg-white/10"
                      aria-label={`ซื้อ ${s.ticker}`}
                    >
                      <Plus className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                {isOpen && (
                  <div className="bg-[#101110] px-4 sm:px-5 py-4 border-t border-white/[0.06]">
                    <ThesisPanel ticker={s.ticker} compact />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {quickAddTarget && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 sm:p-4">
          <div className="w-full max-w-sm rounded-t-2xl sm:rounded-2xl border border-white/[0.08] bg-[#151615] p-5 space-y-4">
            <div className="flex items-baseline justify-between">
              <h3 className="text-[16px] font-bold text-[#F3F2EE]">ซื้อ {quickAddTarget.ticker}</h3>
              <span className="text-[14px] text-[#8E8C85] num">
                {fmtUSD(quickAddTarget.price_usd)}
              </span>
            </div>
            <div>
              <div className="relative">
                <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[16px] font-bold text-[#8E8C85]">
                  ฿
                </span>
                <input
                  type="text"
                  inputMode="numeric"
                  placeholder="10000"
                  value={quickThbInput}
                  onChange={(e) => setQuickThbInput(e.target.value.replace(/[^\d.]/g, ""))}
                  className="w-full rounded-xl border border-white/[0.08] bg-[#0D0E0D] pl-8 pr-4 py-3 text-[20px] font-bold text-[#F3F2EE] num focus:outline-none"
                />
              </div>
              <p className="text-[13px] text-[#4CC38A] mt-2 num">
                ≈ {(quickThb / snapshot.usd_thb_rate / quickAddTarget.price_usd).toFixed(4)} หุ้น
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                onClick={() => setQuickAddTarget(null)}
                className="rounded-xl border border-white/[0.08] py-3 text-[14px] text-[#8E8C85]"
              >
                ยกเลิก
              </button>
              <button
                onClick={handleBuyIntoPortfolio}
                className="rounded-xl bg-[#F3F2EE] py-3 text-[14px] font-semibold text-[#0D0E0D]"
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
