"use client";

import React, { useEffect, useState } from "react";
import {
  ResponsiveContainer,
  ScatterChart,
  Scatter,
  XAxis,
  YAxis,
  ZAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
  Cell,
  BarChart,
  Bar,
} from "recharts";
import { Link2, Mail, RefreshCw, Scale, Trash2 } from "lucide-react";
import type { EnrichedHolding, PortfolioSnapshot } from "@/lib/types";
import { api, fmtMoney, fmtPct, fmtTHB, fmtUSD } from "@/lib/api";
import ThesisPanel from "@/components/ThesisPanel";
import ApproachBar from "@/components/ApproachBar";
import { pushBackHandler } from "@/lib/backNav";

interface Props {
  snapshot: PortfolioSnapshot;
  currency: "THB" | "USD";
  onGoToRebalance: () => void;
  onOpenConnect: () => void;
  onSyncEmail: () => void;
  syncingEmail: boolean;
  onSelectApproach: (id: string) => void;
  switchingApproach: boolean;
  onRefresh: () => void;
}

const DOT_COLORS: Record<string, string> = {
  DEEP_GARP_VALUE: "#4CC38A",
  ATTRACTIVE_GROWTH: "#F3F2EE",
  FAIR_VALUE: "#8E8C85",
  STRETCHED: "#D9A74A",
  OVERHEATED: "#E87166",
};

function mosColor(mos: number, regime: string): string {
  if (regime === "OVERHEATED" || mos < -15) return "text-[#E87166]";
  if (regime === "STRETCHED" || mos < 0) return "text-[#D9A74A]";
  return "text-[#4CC38A]";
}

export default function OverviewTab({
  snapshot,
  currency,
  onGoToRebalance,
  onOpenConnect,
  onSyncEmail,
  syncingEmail,
  onSelectApproach,
  switchingApproach,
  onRefresh,
}: Props) {
  const [expandedTicker, setExpandedTicker] = useState<string | null>(null);
  const [chartTab, setChartTab] = useState<"alloc" | "map">("alloc");
  const [deleting, setDeleting] = useState<string | null>(null);

  useEffect(() => {
    if (!expandedTicker) return;
    return pushBackHandler(() => {
      setExpandedTicker(null);
      return true;
    });
  }, [expandedTicker]);

  const lp = snapshot.lifetime;
  const hasLifetime = lp && lp.total_trades > 0;
  const totalProfitUsd = hasLifetime ? lp.total_profit_usd : snapshot.total_unrealized_pnl_usd;
  const totalProfitThb = hasLifetime ? lp.total_profit_thb : snapshot.total_unrealized_pnl_thb;
  const cumPct = hasLifetime
    ? currency === "THB"
      ? lp.cumulative_return_peak_thb_pct
      : lp.cumulative_return_peak_usd_pct
    : snapshot.total_unrealized_pnl_pct;
  const cumPositive = (currency === "THB" ? totalProfitThb : totalProfitUsd) >= 0;
  const unrPositive = snapshot.total_unrealized_pnl_usd >= 0;
  const hasRealized = hasLifetime && Math.abs(lp.realized_pnl_usd) >= 0.5;

  const scatterData = snapshot.holdings.map((h) => ({
    ticker: h.ticker,
    valueScore: h.scorecard.value_score,
    growthScore: h.scorecard.growth_score,
    weight: Math.max(5, h.current_weight_pct),
    regime: h.scorecard.valuation_regime,
    mos: h.scorecard.margin_of_safety_pct,
  }));

  const allocationBars = [
    ...snapshot.holdings.map((h) => ({
      ticker: h.ticker,
      จริง: h.current_weight_pct,
      เป้า: h.target_weight_pct,
    })),
    {
      ticker: "CASH",
      จริง: snapshot.current_cash_pct,
      เป้า: snapshot.effective_target_cash_pct,
    },
  ];

  const handleDelete = async (ticker: string) => {
    setDeleting(ticker);
    try {
      await api.deleteHolding(ticker);
      setExpandedTicker(null);
      onRefresh();
    } finally {
      setDeleting(null);
    }
  };

  return (
    <div className="space-y-4">
      <ApproachBar
        activePreset={snapshot.settings.preset}
        busy={switchingApproach}
        onSelect={onSelectApproach}
      />

      {/* Calm Minimalist Portfolio Hero */}
      <section className="card-sheet p-5 space-y-5">
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[13px] text-[#8E8C85]">
              <span>ยอดล่าสุด · {snapshot.holdings.length} หุ้น</span>
              {snapshot.connection.is_sample && (
                <button
                  onClick={onOpenConnect}
                  className="rounded-full bg-[#D9A74A]/15 px-2.5 py-0.5 text-[12px] font-medium text-[#D9A74A]"
                >
                  ตัวอย่าง · เชื่อมพอร์ต
                </button>
              )}
            </div>

            <span
              className={`inline-flex items-center gap-1.5 text-[12px] font-medium ${
                snapshot.rebalance_recommended ? "text-[#D9A74A]" : "text-[#4CC38A]"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  snapshot.rebalance_recommended ? "bg-[#D9A74A]" : "bg-[#4CC38A]"
                }`}
              />
              {snapshot.rebalance_recommended ? "ควรจัดพอร์ต" : "สมดุล"}
            </span>
          </div>

          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="text-[38px] sm:text-[42px] font-bold tracking-[-0.025em] text-[#F3F2EE] leading-none num">
              {fmtMoney(snapshot.total_portfolio_usd, snapshot.total_portfolio_thb, currency)}
            </span>
            <span className="text-[14px] text-[#8E8C85] num">
              {currency === "THB"
                ? fmtUSD(snapshot.total_portfolio_usd)
                : fmtTHB(snapshot.total_portfolio_thb)}
            </span>
          </div>

          {snapshot.total_cash_thb > 0 && (
            <div className="text-[13px] text-[#8E8C85] num">
              หุ้น {fmtMoney(snapshot.total_equity_usd, snapshot.total_equity_thb, currency)} · เงินสด{" "}
              {fmtMoney(snapshot.total_cash_usd, snapshot.total_cash_thb, currency)}
            </div>
          )}
        </div>

        {/* กำไรสะสมทั้งหมด & กำไรปัจจุบัน */}
        <div className="pt-4 border-t border-white/[0.06] grid grid-cols-2 divide-x divide-white/[0.06] num">
          <div className="pr-3 space-y-1">
            <div className="text-[12px] text-[#8E8C85]">กำไรสะสมทั้งหมด</div>
            <div
              className={`text-[19px] font-bold leading-tight ${
                cumPositive ? "text-[#4CC38A]" : "text-[#E87166]"
              }`}
            >
              {cumPositive ? "+" : ""}
              {fmtMoney(totalProfitUsd, totalProfitThb, currency)}
            </div>
            <div className="text-[12px] text-[#8E8C85]">
              <span className={cumPositive ? "text-[#4CC38A]" : "text-[#E87166]"}>
                {fmtPct(cumPct)}
              </span>
              {hasRealized && (
                <span>
                  {" "}· ขายแล้ว {lp.realized_pnl_usd >= 0 ? "+" : ""}
                  {fmtMoney(lp.realized_pnl_usd, lp.realized_pnl_thb, currency)}
                </span>
              )}
            </div>
          </div>

          <div className="pl-3.5 space-y-1">
            <div className="text-[12px] text-[#8E8C85]">กำไรปัจจุบัน</div>
            <div
              className={`text-[19px] font-bold leading-tight ${
                unrPositive ? "text-[#4CC38A]" : "text-[#E87166]"
              }`}
            >
              {unrPositive ? "+" : ""}
              {fmtMoney(
                snapshot.total_unrealized_pnl_usd,
                snapshot.total_unrealized_pnl_thb,
                currency
              )}
            </div>
            <div className="text-[12px] text-[#8E8C85]">
              <span className={unrPositive ? "text-[#4CC38A]" : "text-[#E87166]"}>
                {fmtPct(snapshot.total_unrealized_pnl_pct)}
              </span>
              <span> · หุ้นที่ถือ</span>
            </div>
          </div>
        </div>

        {/* Functional Action Buttons */}
        <div className="grid grid-cols-2 gap-2.5">
          <button
            onClick={onGoToRebalance}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#F3F2EE] py-3 text-[14px] font-semibold text-[#0D0E0D] hover:bg-white active:scale-[0.99] transition"
          >
            <Scale className="h-4 w-4" strokeWidth={2} />
            จัดพอร์ต
          </button>
          <button
            onClick={onSyncEmail}
            disabled={syncingEmail}
            className="inline-flex items-center justify-center gap-2 rounded-xl border border-white/[0.08] bg-[#1C1E1C] py-3 text-[14px] font-semibold text-[#F3F2EE] hover:bg-[#232523] disabled:opacity-60 active:scale-[0.99] transition"
          >
            {syncingEmail ? (
              <RefreshCw className="h-4 w-4 animate-spin" />
            ) : (
              <Mail className="h-4 w-4" strokeWidth={1.9} />
            )}
            ซิงก์เมล
          </button>
        </div>

        {/* Key Metrics */}
        <div className="pt-4 border-t border-white/[0.06] grid grid-cols-3 divide-x divide-white/[0.06] text-center">
          <div className="px-2 space-y-0.5">
            <div className="text-[12px] text-[#8E8C85]">Score</div>
            <div className="text-[20px] font-bold text-[#F3F2EE] num">
              {snapshot.weighted_composite_score.toFixed(0)}
            </div>
          </div>
          <div className="px-2 space-y-0.5">
            <div className="text-[12px] text-[#8E8C85]">Drift</div>
            <div
              className={`text-[20px] font-bold num ${
                snapshot.max_abs_drift_pct >= snapshot.settings.drift_threshold_pct
                  ? "text-[#D9A74A]"
                  : "text-[#4CC38A]"
              }`}
            >
              {snapshot.max_abs_drift_pct.toFixed(1)}%
            </div>
          </div>
          <div className="px-2 space-y-0.5">
            <div className="text-[12px] text-[#8E8C85]">ฟรีเทรด</div>
            <div className="text-[20px] font-bold text-[#F3F2EE] num">
              {snapshot.settings.free_trades_remaining}/{snapshot.settings.free_trades_per_month}
            </div>
          </div>
        </div>
      </section>

      {/* Chart Card */}
      <section className="card-sheet p-4 sm:p-5">
        <div className="flex items-center justify-between gap-2 mb-4">
          <div className="inline-flex rounded-full bg-white/[0.04] p-0.5 text-[13px]">
            <button
              onClick={() => setChartTab("alloc")}
              className={`rounded-full px-3.5 py-1 font-medium transition ${
                chartTab === "alloc" ? "bg-[#282A28] text-[#F3F2EE]" : "text-[#8E8C85]"
              }`}
            >
              สัดส่วน
            </button>
            <button
              onClick={() => setChartTab("map")}
              className={`rounded-full px-3.5 py-1 font-medium transition ${
                chartTab === "map" ? "bg-[#282A28] text-[#F3F2EE]" : "text-[#8E8C85]"
              }`}
            >
              คุ้ม×โต
            </button>
          </div>

          {chartTab === "alloc" ? (
            <div className="flex items-center gap-3 text-[12px] text-[#8E8C85]">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-[3px] bg-[#5D5B55]" /> จริง
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-[3px] bg-[#F3F2EE]" /> เป้า
              </span>
            </div>
          ) : (
            <div className="flex items-center gap-3 text-[12px] text-[#8E8C85]">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-[#4CC38A]" /> คุ้ม
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-[#E87166]" /> แพง
              </span>
            </div>
          )}
        </div>

        <div className="h-52 w-full">
          {chartTab === "alloc" ? (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={allocationBars} margin={{ top: 4, right: 6, left: -18, bottom: 0 }}>
                <CartesianGrid stroke="rgba(255,255,255,0.05)" vertical={false} />
                <XAxis
                  dataKey="ticker"
                  stroke="#8E8C85"
                  tickLine={false}
                  axisLine={{ stroke: "rgba(255,255,255,0.08)" }}
                  fontSize={11}
                />
                <YAxis
                  stroke="#8E8C85"
                  tickLine={false}
                  axisLine={false}
                  fontSize={11}
                  unit="%"
                />
                <Tooltip
                  cursor={{ fill: "rgba(255,255,255,0.04)", stroke: "none" }}
                  contentStyle={{
                    backgroundColor: "#151615",
                    borderColor: "rgba(255,255,255,0.1)",
                    borderRadius: "12px",
                    fontSize: "12px",
                    color: "#F3F2EE",
                  }}
                  formatter={(value) => `${Number(value).toFixed(1)}%`}
                />
                <Bar dataKey="จริง" fill="#5D5B55" radius={[4, 4, 0, 0]} />
                <Bar dataKey="เป้า" fill="#F3F2EE" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <ScatterChart margin={{ top: 12, right: 16, bottom: 8, left: -14 }}>
                <CartesianGrid stroke="rgba(255,255,255,0.05)" />
                <XAxis
                  type="number"
                  dataKey="valueScore"
                  domain={[0, 100]}
                  stroke="#8E8C85"
                  tickLine={false}
                  axisLine={{ stroke: "rgba(255,255,255,0.08)" }}
                  fontSize={11}
                />
                <YAxis
                  type="number"
                  dataKey="growthScore"
                  domain={[0, 100]}
                  stroke="#8E8C85"
                  tickLine={false}
                  axisLine={false}
                  fontSize={11}
                />
                <ZAxis type="number" dataKey="weight" range={[70, 260]} />
                <ReferenceLine x={50} stroke="rgba(255,255,255,0.1)" strokeDasharray="3 3" />
                <ReferenceLine y={55} stroke="rgba(255,255,255,0.1)" strokeDasharray="3 3" />
                <Tooltip
                  cursor={{ strokeDasharray: "3 3", stroke: "#5D5B55" }}
                  content={({ active, payload }) => {
                    if (!active || !payload?.length) return null;
                    const d = payload[0].payload;
                    return (
                      <div className="rounded-xl border border-white/10 bg-[#151615] px-3 py-2 text-[12px] num">
                        <div className="font-bold text-[#F3F2EE]">{d.ticker}</div>
                        <div className="text-[#8E8C85]">
                          G {d.growthScore} · V {d.valueScore} · MoS {fmtPct(d.mos)}
                        </div>
                      </div>
                    );
                  }}
                />
                <Scatter
                  data={scatterData}
                  label={{
                    dataKey: "ticker",
                    position: "top",
                    fill: "#F3F2EE",
                    fontSize: 11,
                    fontWeight: 600,
                  }}
                >
                  {scatterData.map((entry, idx) => (
                    <Cell
                      key={idx}
                      fill={DOT_COLORS[entry.regime] || "#F3F2EE"}
                      fillOpacity={0.92}
                    />
                  ))}
                </Scatter>
              </ScatterChart>
            </ResponsiveContainer>
          )}
        </div>
      </section>

      {/* Clean Ticker-Only Holdings List */}
      <section className="card-sheet overflow-hidden">
        {snapshot.holdings.length === 0 ? (
          <div className="px-6 py-12 text-center space-y-3">
            <p className="text-[14px] text-[#8E8C85]">ยังไม่มีหุ้นในพอร์ต</p>
            <button
              onClick={onOpenConnect}
              className="inline-flex items-center gap-2 rounded-xl bg-[#F3F2EE] px-5 py-2.5 text-[14px] font-semibold text-[#0D0E0D]"
            >
              <Link2 className="h-4 w-4" /> เชื่อม Dime!
            </button>
          </div>
        ) : (
          <div className="divide-y divide-white/[0.06]">
            {snapshot.holdings.map((h: EnrichedHolding) => {
              const sc = h.scorecard;
              const isOpen = expandedTicker === h.ticker;
              const isPos = h.unrealized_pnl_usd >= 0;
              return (
                <div key={h.ticker}>
                  <div
                    onClick={() => setExpandedTicker(isOpen ? null : h.ticker)}
                    className="px-4 sm:px-5 py-4 hover:bg-white/[0.025] active:bg-white/[0.04] cursor-pointer transition-colors space-y-2"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-baseline gap-2.5">
                          <span className="font-bold text-[18px] tracking-[-0.01em] text-[#F3F2EE] leading-tight">
                            {h.ticker}
                          </span>
                          <span className="text-[13px] text-[#8E8C85] num">
                            {fmtUSD(h.price_usd)}{" "}
                            <span
                              className={
                                sc.day_change_pct >= 0 ? "text-[#4CC38A]" : "text-[#E87166]"
                              }
                            >
                              {fmtPct(sc.day_change_pct)}
                            </span>
                          </span>
                        </div>
                      </div>

                      <div className="text-right shrink-0 num">
                        <div className="font-bold text-[17px] text-[#F3F2EE] leading-tight">
                          {fmtMoney(h.market_value_usd, h.market_value_thb, currency)}
                        </div>
                        <div
                          className={`text-[13px] font-semibold mt-0.5 ${
                            isPos ? "text-[#4CC38A]" : "text-[#E87166]"
                          }`}
                        >
                          {fmtPct(h.unrealized_pnl_pct)}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between text-[13px] text-[#8E8C85] num">
                      <span>
                        <span className="text-[#F3F2EE] font-medium">
                          {h.current_weight_pct.toFixed(0)}%
                        </span>
                        <span> → {h.target_weight_pct.toFixed(0)}%</span>
                        <span className="text-[#5D5B55]"> · </span>
                        <span>Score {sc.composite_score.toFixed(0)}</span>
                      </span>
                      <span>
                        <span className="text-[#C5C2BA]">{fmtUSD(sc.fair_value_usd, 0)}</span>{" "}
                        <span className={`font-medium ${mosColor(sc.margin_of_safety_pct, sc.valuation_regime)}`}>
                          {fmtPct(sc.margin_of_safety_pct)}
                        </span>
                      </span>
                    </div>
                  </div>

                  {isOpen && (
                    <div className="bg-[#101110] px-4 sm:px-5 py-4 border-t border-white/[0.06] space-y-4 text-[14px]">
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pb-3 border-b border-white/[0.06] num">
                        <div>
                          <div className="text-[12px] text-[#8E8C85]">Rev / R40</div>
                          <div className="text-[#F3F2EE] font-semibold mt-0.5">
                            {fmtPct(sc.revenue_growth_pct)} · {sc.rule_of_40.toFixed(0)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[12px] text-[#8E8C85]">P/E · PEG</div>
                          <div className="text-[#F3F2EE] font-semibold mt-0.5">
                            {sc.forward_pe ? `${sc.forward_pe.toFixed(1)}x` : "—"} ·{" "}
                            {sc.computed_peg ? sc.computed_peg.toFixed(2) : "—"}
                          </div>
                        </div>
                        <div>
                          <div className="text-[12px] text-[#8E8C85]">Wall St.</div>
                          <div className="text-[#F3F2EE] font-semibold mt-0.5">
                            {sc.analyst_target_usd ? fmtUSD(sc.analyst_target_usd, 0) : "—"}
                          </div>
                        </div>
                        <div>
                          <div className="text-[12px] text-[#8E8C85]">ต้นทุน ({h.shares.toFixed(2)})</div>
                          <div className="text-[#F3F2EE] font-semibold mt-0.5">
                            {fmtUSD(h.avg_cost_usd)}
                          </div>
                        </div>
                      </div>

                      <ThesisPanel ticker={h.ticker} compact />

                      <div className="flex justify-end">
                        <button
                          disabled={deleting === h.ticker}
                          onClick={() => handleDelete(h.ticker)}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-[#E87166]/25 bg-[#E87166]/10 px-3.5 py-2 text-[12px] font-medium text-[#E87166]"
                        >
                          <Trash2 className="h-3.5 w-3.5" /> ลบ {h.ticker}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
