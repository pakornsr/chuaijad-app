"use client";

import React, { useState } from "react";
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
import {
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Link2,
  Mail,
  RefreshCw,
  Trash2,
} from "lucide-react";
import type { EnrichedHolding, PortfolioSnapshot } from "@/lib/types";
import {
  api,
  fmtMoney,
  fmtPct,
  fmtTHB,
  fmtUSD,
  regimeLabel,
  regimeTone,
  signalTone,
} from "@/lib/api";
import ThesisPanel from "@/components/ThesisPanel";

interface Props {
  snapshot: PortfolioSnapshot;
  currency: "THB" | "USD";
  onGoToRebalance: () => void;
  onOpenConnect: () => void;
  onSyncEmail: () => void;
  syncingEmail: boolean;
  onRefresh: () => void;
}

const DOT_COLORS: Record<string, string> = {
  DEEP_GARP_VALUE: "#10B981",
  ATTRACTIVE_GROWTH: "#E4E4E7",
  FAIR_VALUE: "#71717A",
  STRETCHED: "#F59E0B",
  OVERHEATED: "#EF4444",
};

export default function OverviewTab({
  snapshot,
  currency,
  onGoToRebalance,
  onOpenConnect,
  onSyncEmail,
  syncingEmail,
  onRefresh,
}: Props) {
  const [expandedTicker, setExpandedTicker] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);

  const lp = snapshot.lifetime;
  const hasLifetime = lp && lp.total_trades > 0;
  const cumPct =
    currency === "THB"
      ? lp.cumulative_return_peak_thb_pct
      : lp.cumulative_return_peak_usd_pct;
  const cumNetPct =
    currency === "THB"
      ? lp.cumulative_return_net_thb_pct
      : lp.cumulative_return_net_usd_pct;
  const cumProfitAmt =
    currency === "THB" ? fmtTHB(lp.total_profit_thb, 0) : fmtUSD(lp.total_profit_usd, 2);
  const cumPositive =
    (currency === "THB" ? lp.total_profit_thb : lp.total_profit_usd) >= 0;
  const unrPositive = snapshot.total_unrealized_pnl_usd >= 0;

  const scatterData = snapshot.holdings.map((h) => ({
    ticker: h.ticker,
    name: h.name,
    valueScore: h.scorecard.value_score,
    growthScore: h.scorecard.growth_score,
    composite: h.scorecard.composite_score,
    weight: Math.max(5, h.current_weight_pct),
    regime: h.scorecard.valuation_regime,
    peg: h.scorecard.computed_peg,
    mos: h.scorecard.margin_of_safety_pct,
  }));

  const allocationBars = [
    ...snapshot.holdings.map((h) => ({
      ticker: h.ticker,
      Current: h.current_weight_pct,
      Target: h.target_weight_pct,
    })),
    {
      ticker: "CASH",
      Current: snapshot.current_cash_pct,
      Target: snapshot.effective_target_cash_pct,
    },
  ];

  const handleDelete = async (ticker: string) => {
    setDeleting(ticker);
    try {
      await api.deleteHolding(ticker);
      onRefresh();
    } finally {
      setDeleting(null);
    }
  };

  return (
    <div className="space-y-8">
      {/* Sample Portfolio Notice */}
      {snapshot.connection.is_sample && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-lg border border-[#2E2E34] bg-[#111113] px-4 py-3">
          <div className="text-xs text-[#A1A1AA]">
            <span className="font-medium text-[#F4F4F5]">กำลังแสดงพอร์ตตัวอย่าง (Demo)</span> —
            เชื่อมต่อพอร์ตหุ้น US จริงในแอป Dime! ของคุณเพื่อดูผลตอบแทนและคำสั่งปรับพอร์ตจริง
          </div>
          <button
            onClick={onOpenConnect}
            className="inline-flex items-center justify-center gap-1.5 rounded-md bg-[#F4F4F5] px-3.5 py-2 text-xs font-medium text-[#0A0A0B] hover:bg-white transition shrink-0"
          >
            <Link2 className="h-3.5 w-3.5" />
            เชื่อมพอร์ต Dime! US
          </button>
        </div>
      )}

      {/* Editorial Typographic Portfolio Header (Minimal Dark) */}
      <section className="border-b border-[#232327] pb-6">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6">
          <div>
            <div className="text-[11px] font-medium text-[#71717A] tracking-wider uppercase">
              Total Portfolio Value · {snapshot.holdings.length} US Holdings
              {lp.first_trade_date ? ` · Since ${lp.first_trade_date}` : ""}
            </div>
            <div className="mt-1.5 flex flex-wrap items-baseline gap-x-4 gap-y-1">
              <span className="text-[36px] sm:text-[42px] font-semibold tracking-tight text-[#F4F4F5] leading-none num">
                {fmtMoney(snapshot.total_portfolio_usd, snapshot.total_portfolio_thb, currency)}
              </span>
              <span className="text-sm text-[#71717A] num">
                {currency === "THB"
                  ? fmtUSD(snapshot.total_portfolio_usd)
                  : fmtTHB(snapshot.total_portfolio_thb)}
              </span>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
              {hasLifetime && (
                <>
                  <span
                    className={`font-semibold num ${
                      cumPositive ? "text-[#10B981]" : "text-[#EF4444]"
                    }`}
                  >
                    กำไรสะสมตั้งแต่เริ่มลงทุน {fmtPct(cumPct)} ({cumPositive ? "+" : ""}
                    {cumProfitAmt})
                  </span>
                  <span className="text-[#323238]">|</span>
                  <span className="text-[#A1A1AA] num">
                    XIRR {fmtPct(lp.xirr_pct)}/ปี · Net {fmtPct(cumNetPct)}
                  </span>
                  <span className="text-[#323238]">|</span>
                </>
              )}
              <span
                className={`num ${unrPositive ? "text-[#10B981]" : "text-[#EF4444]"}`}
              >
                ถืออยู่ {fmtPct(snapshot.total_unrealized_pnl_pct)} (
                {unrPositive ? "+" : ""}
                {fmtMoney(
                  snapshot.total_unrealized_pnl_usd,
                  snapshot.total_unrealized_pnl_thb,
                  currency
                )}
                )
              </span>
              <span className="text-[#323238]">|</span>
              <span className="text-[#71717A] num">
                เงินสด {fmtMoney(snapshot.total_cash_usd, snapshot.total_cash_thb, currency)}
              </span>
            </div>
          </div>

          {/* Right Action Block */}
          <div className="flex flex-col sm:items-end gap-2">
            <div className="text-xs text-[#A1A1AA] max-w-md sm:text-right leading-relaxed">
              {snapshot.rebalance_recommended ? (
                <>
                  <span className="inline-block w-1.5 h-1.5 rounded-full bg-[#F59E0B] mr-1.5 align-middle" />
                  <span className="font-medium text-[#F4F4F5]">ควรปรับพอร์ต:</span>{" "}
                  {snapshot.rebalance_reason}
                </>
              ) : (
                <>
                  <span className="inline-block w-1.5 h-1.5 rounded-full bg-[#10B981] mr-1.5 align-middle" />
                  พอร์ตอยู่ในกรอบ Value &amp; Growth ตามเป้าหมาย
                </>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={onGoToRebalance}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#F4F4F5] px-4 py-2 text-xs font-medium text-[#0A0A0B] hover:bg-white transition"
              >
                ดูคำสั่งปรับพอร์ต Dime!
                <ArrowUpRight className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={onSyncEmail}
                disabled={syncingEmail}
                className="inline-flex items-center gap-1.5 rounded-md border border-[#2E2E34] bg-[#111113] px-3.5 py-2 text-xs font-medium text-[#E4E4E7] hover:bg-[#18181B] disabled:opacity-60 transition"
              >
                {syncingEmail ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Mail className="h-3.5 w-3.5" />
                )}
                {syncingEmail ? "กำลังซิงก์..." : "ซิงก์อีเมล Dime!"}
              </button>
            </div>
          </div>
        </div>

        {/* Hairline Key Metrics Row */}
        <div className="mt-6 pt-4 border-t border-[#1D1D21] grid grid-cols-2 sm:grid-cols-6 gap-4">
          <div>
            <div className="text-[11px] text-[#71717A]">กำไรสะสม (Peak)</div>
            <div
              className={`mt-0.5 text-lg font-semibold num ${
                cumPositive ? "text-[#10B981]" : "text-[#EF4444]"
              }`}
            >
              {hasLifetime ? fmtPct(cumPct) : "—"}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[#71717A]">ขายทำกำไรแล้ว</div>
            <div className="mt-0.5 text-lg font-semibold text-[#10B981] num">
              {hasLifetime
                ? `+${fmtMoney(lp.realized_pnl_usd, lp.realized_pnl_thb, currency)}`
                : "—"}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[#71717A]">Composite Score</div>
            <div className="mt-0.5 text-lg font-semibold text-[#F4F4F5] num">
              {snapshot.weighted_composite_score.toFixed(1)}
              <span className="text-xs font-normal text-[#71717A]"> / 100</span>
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[#71717A]">Growth / Value</div>
            <div className="mt-0.5 text-lg font-semibold text-[#F4F4F5] num">
              {snapshot.weighted_growth_score.toFixed(0)}
              <span className="text-xs font-normal text-[#52525B]"> / </span>
              {snapshot.weighted_value_score.toFixed(0)}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[#71717A]">
              Max Drift (±{snapshot.settings.drift_threshold_pct}%)
            </div>
            <div
              className={`mt-0.5 text-lg font-semibold num ${
                snapshot.max_abs_drift_pct >= snapshot.settings.drift_threshold_pct
                  ? "text-[#F59E0B]"
                  : "text-[#10B981]"
              }`}
            >
              {snapshot.max_abs_drift_pct.toFixed(1)}%
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[#71717A]">Dime! Free Trade</div>
            <div className="mt-0.5 text-lg font-semibold text-[#F4F4F5] num">
              {snapshot.settings.free_trades_remaining}
              <span className="text-xs font-normal text-[#71717A]">
                {" "}
                / {snapshot.settings.free_trades_per_month}
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Since-Inception Realized & Dividend Ledger Summary (Minimal Hairline Strip) */}
      {hasLifetime && (
        <section className="rounded-lg border border-[#232327] bg-[#111113] p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-medium text-[#F4F4F5]">
              สรุปกำไรสะสมตั้งแต่เริ่มลงทุน ({lp.first_trade_date} · {lp.total_trades} ไม้)
            </div>
            <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#A1A1AA] num">
              <span>
                ปันผล{" "}
                <strong className="text-[#F4F4F5]">
                  +{fmtMoney(lp.dividends_usd, lp.dividends_thb, currency)}
                </strong>
              </span>
              <span className="text-[#323238]">·</span>
              <span>
                ค่าคอมฯ รวม{" "}
                <strong className="text-[#F4F4F5]">
                  {fmtMoney(lp.total_fees_usd, lp.total_fees_thb, currency)}
                </strong>
              </span>
              {lp.closed_positions_count > 0 && (
                <>
                  <span className="text-[#323238]">·</span>
                  <span>
                    Win Rate{" "}
                    <strong className="text-[#10B981]">
                      {lp.closed_winners_count}/{lp.closed_positions_count} (
                      {lp.win_rate_pct.toFixed(0)}%)
                    </strong>
                  </span>
                </>
              )}
            </div>
          </div>

          {lp.realized_by_ticker.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-[#1D1D21]">
              <span className="text-[11px] text-[#71717A]">กำไรที่ขายไปแล้ว:</span>
              {lp.realized_by_ticker.map((r) => (
                <span
                  key={r.ticker}
                  className="inline-flex items-center gap-1.5 rounded border border-[#232327] bg-[#161619] px-2.5 py-1 text-xs num"
                >
                  <span className="font-semibold text-[#F4F4F5]">{r.ticker}</span>
                  <span className={r.realized_pnl_usd >= 0 ? "text-[#10B981]" : "text-[#EF4444]"}>
                    {r.realized_pnl_usd >= 0 ? "+" : ""}
                    {fmtMoney(r.realized_pnl_usd, r.realized_pnl_thb, currency)}
                  </span>
                  <span className="text-[10px] text-[#71717A]">({fmtPct(r.return_pct)})</span>
                </span>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Two Minimal Dark Charts */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-lg border border-[#232327] bg-[#111113] p-5">
          <div className="flex items-baseline justify-between mb-4">
            <div>
              <h2 className="text-sm font-medium text-[#F4F4F5]">
                สัดส่วนปัจจุบัน vs เป้าหมาย (%)
              </h2>
              <p className="text-xs text-[#71717A] mt-0.5">
                จำกัดรายตัวไม่เกิน {snapshot.settings.max_position_weight_pct}% · กลุ่มอุตสาหกรรม{" "}
                {snapshot.settings.max_sector_weight_pct}%
              </p>
            </div>
            <div className="flex items-center gap-3 text-[11px] text-[#A1A1AA]">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-[2px] bg-[#52525B]" /> ปัจจุบัน
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-[2px] bg-[#F4F4F5]" /> เป้าหมาย
              </span>
            </div>
          </div>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={allocationBars} margin={{ top: 6, right: 8, left: -18, bottom: 0 }}>
                <CartesianGrid stroke="#1D1D21" vertical={false} />
                <XAxis
                  dataKey="ticker"
                  stroke="#71717A"
                  tickLine={false}
                  axisLine={{ stroke: "#232327" }}
                  fontSize={11}
                />
                <YAxis
                  stroke="#71717A"
                  tickLine={false}
                  axisLine={false}
                  fontSize={11}
                  unit="%"
                />
                <Tooltip
                  cursor={{ fill: "#18181B" }}
                  contentStyle={{
                    backgroundColor: "#111113",
                    borderColor: "#2E2E34",
                    borderRadius: "6px",
                    fontSize: "12px",
                    color: "#F4F4F5",
                  }}
                  formatter={(value) => `${Number(value).toFixed(1)}%`}
                />
                <Bar dataKey="Current" name="ปัจจุบัน" fill="#52525B" radius={[2, 2, 0, 0]} />
                <Bar dataKey="Target" name="เป้าหมาย" fill="#F4F4F5" radius={[2, 2, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-lg border border-[#232327] bg-[#111113] p-5">
          <div className="flex items-baseline justify-between mb-4">
            <div>
              <h2 className="text-sm font-medium text-[#F4F4F5]">แผนที่ Value vs. Growth</h2>
              <p className="text-xs text-[#71717A] mt-0.5">
                ขวาบน = โตแรงและราคาคุ้มค่า · ซ้ายบน = โตดีแต่ราคาตึงตัว
              </p>
            </div>
            <div className="flex items-center gap-3 text-[11px] text-[#A1A1AA]">
              <span className="inline-flex items-center gap-1">
                <span className="w-2 h-2 rounded-full bg-[#10B981]" /> คุ้มค่า
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-2 h-2 rounded-full bg-[#EF4444]" /> ตึงตัว
              </span>
            </div>
          </div>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ScatterChart margin={{ top: 14, right: 18, bottom: 18, left: -12 }}>
                <CartesianGrid stroke="#1D1D21" />
                <XAxis
                  type="number"
                  dataKey="valueScore"
                  domain={[0, 100]}
                  stroke="#71717A"
                  tickLine={false}
                  axisLine={{ stroke: "#232327" }}
                  fontSize={11}
                  label={{
                    value: "Value Score",
                    position: "bottom",
                    offset: 2,
                    fill: "#71717A",
                    fontSize: 11,
                  }}
                />
                <YAxis
                  type="number"
                  dataKey="growthScore"
                  domain={[0, 100]}
                  stroke="#71717A"
                  tickLine={false}
                  axisLine={{ stroke: "#232327" }}
                  fontSize={11}
                  label={{
                    value: "Growth",
                    angle: -90,
                    position: "insideLeft",
                    offset: 18,
                    fill: "#71717A",
                    fontSize: 11,
                  }}
                />
                <ZAxis type="number" dataKey="weight" range={[80, 320]} />
                <ReferenceLine x={50} stroke="#2E2E34" strokeDasharray="3 3" />
                <ReferenceLine y={55} stroke="#2E2E34" strokeDasharray="3 3" />
                <Tooltip
                  cursor={{ strokeDasharray: "3 3", stroke: "#3F3F46" }}
                  content={({ active, payload }) => {
                    if (!active || !payload?.length) return null;
                    const d = payload[0].payload;
                    return (
                      <div className="rounded-md border border-[#2E2E34] bg-[#111113] px-3 py-2 text-xs">
                        <div className="font-semibold text-[#F4F4F5]">
                          {d.ticker}{" "}
                          <span className="font-normal text-[#71717A]">{d.name}</span>
                        </div>
                        <div className="mt-1 space-y-0.5 text-[#A1A1AA] num">
                          <div>
                            Growth {d.growthScore} · Value {d.valueScore} · Score {d.composite}
                          </div>
                          <div>
                            PEG {d.peg ? d.peg.toFixed(2) : "—"} · MoS {fmtPct(d.mos)}
                          </div>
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
                    fill: "#E4E4E7",
                    fontSize: 10,
                    fontWeight: 600,
                  }}
                >
                  {scatterData.map((entry, idx) => (
                    <Cell
                      key={idx}
                      fill={DOT_COLORS[entry.regime] || "#E4E4E7"}
                      fillOpacity={0.9}
                    />
                  ))}
                </Scatter>
              </ScatterChart>
            </ResponsiveContainer>
          </div>
        </div>
      </section>

      {/* Holdings Table with Expandable Valuation + Scraped Investment Thesis & Link-Outs */}
      <section className="rounded-lg border border-[#232327] bg-[#111113] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-4 border-b border-[#1D1D21]">
          <div>
            <h2 className="text-sm font-medium text-[#F4F4F5]">หุ้นในพอร์ต (US Equities)</h2>
            <p className="text-xs text-[#71717A]">
              คลิกที่แต่ละหุ้นเพื่อดู Fair Value, Investment Thesis และลิงก์บทวิเคราะห์ต้นฉบับ
            </p>
          </div>
          <div className="text-xs text-[#71717A] num">
            FX ฿{snapshot.usd_thb_rate.toFixed(2)} / USD
          </div>
        </div>

        {snapshot.holdings.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <p className="text-sm text-[#A1A1AA]">ยังไม่มีหุ้นในพอร์ต</p>
            <button
              onClick={onOpenConnect}
              className="mt-3 inline-flex items-center gap-1.5 rounded-md bg-[#F4F4F5] px-4 py-2 text-xs font-medium text-[#0A0A0B]"
            >
              <Link2 className="h-3.5 w-3.5" /> เชื่อมต่อพอร์ต Dime! US
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#1D1D21] text-[11px] font-medium text-[#71717A]">
                <tr>
                  <th className="px-5 py-3">หุ้น</th>
                  <th className="px-3 py-3 text-right">จำนวน / ราคา</th>
                  <th className="px-3 py-3 text-right">มูลค่า ({currency})</th>
                  <th className="px-3 py-3 text-right">กำไร/ขาดทุน</th>
                  <th className="px-3 py-3 text-right">จริง / เป้า</th>
                  <th className="px-3 py-3 text-right">Drift</th>
                  <th className="px-3 py-3 text-right">G / V / Score</th>
                  <th className="px-3 py-3 text-right">Fair Val / Dime Tgt</th>
                  <th className="px-3 py-3 text-left">สถานะ</th>
                  <th className="px-4 py-3 text-right"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1C1C20]">
                {snapshot.holdings.map((h: EnrichedHolding) => {
                  const sc = h.scorecard;
                  const isOpen = expandedTicker === h.ticker;
                  const isPos = h.unrealized_pnl_usd >= 0;
                  return (
                    <React.Fragment key={h.ticker}>
                      <tr
                        onClick={() => setExpandedTicker(isOpen ? null : h.ticker)}
                        className="hover:bg-[#17171A] cursor-pointer transition-colors"
                      >
                        <td className="px-5 py-3.5">
                          <div className="flex items-center gap-2">
                            {isOpen ? (
                              <ChevronUp className="h-3.5 w-3.5 text-[#A1A1AA]" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5 text-[#52525B]" />
                            )}
                            <div>
                              <div className="font-semibold text-[#F4F4F5] text-[13px]">
                                {h.ticker}
                              </div>
                              <div className="text-[11px] text-[#71717A] max-w-[140px] truncate">
                                {h.name}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-3.5 text-right num">
                          <div className="text-[#E4E4E7]">{h.shares.toFixed(4)}</div>
                          <div className="text-[11px] text-[#71717A]">
                            {fmtUSD(h.price_usd)}{" "}
                            <span
                              className={
                                sc.day_change_pct >= 0 ? "text-[#10B981]" : "text-[#EF4444]"
                              }
                            >
                              {fmtPct(sc.day_change_pct)}
                            </span>
                          </div>
                        </td>
                        <td className="px-3 py-3.5 text-right font-medium text-[#F4F4F5] num">
                          {fmtMoney(h.market_value_usd, h.market_value_thb, currency)}
                        </td>
                        <td className="px-3 py-3.5 text-right num">
                          <div
                            className={`font-medium ${
                              isPos ? "text-[#10B981]" : "text-[#EF4444]"
                            }`}
                          >
                            {fmtPct(h.unrealized_pnl_pct)}
                          </div>
                          <div className="text-[11px] text-[#71717A]">
                            {isPos ? "+" : ""}
                            {fmtMoney(h.unrealized_pnl_usd, h.unrealized_pnl_thb, currency)}
                          </div>
                        </td>
                        <td className="px-3 py-3.5 text-right num text-[#A1A1AA]">
                          <span>{h.current_weight_pct.toFixed(1)}%</span>
                          <span className="mx-1 text-[#3F3F46]">/</span>
                          <span className="font-medium text-[#F4F4F5]">
                            {h.target_weight_pct.toFixed(1)}%
                          </span>
                        </td>
                        <td className="px-3 py-3.5 text-right num">
                          <span
                            className={
                              Math.abs(h.drift_pct) >= snapshot.settings.drift_threshold_pct
                                ? h.drift_pct > 0
                                  ? "font-medium text-[#EF4444]"
                                  : "font-medium text-[#10B981]"
                                : "text-[#A1A1AA]"
                            }
                          >
                            {fmtPct(h.drift_pct)}
                          </span>
                        </td>
                        <td className="px-3 py-3.5 text-right mono-num text-[11px]">
                          <span className="text-[#A1A1AA]">{sc.growth_score.toFixed(0)}</span>
                          <span className="text-[#3F3F46]"> / </span>
                          <span className="text-[#A1A1AA]">{sc.value_score.toFixed(0)}</span>
                          <span className="text-[#3F3F46]"> / </span>
                          <span className="font-semibold text-[#F4F4F5]">
                            {sc.composite_score.toFixed(0)}
                          </span>
                        </td>
                        <td className="px-3 py-3.5 text-right num">
                          <div className="text-[#F4F4F5] font-medium">
                            {fmtUSD(sc.fair_value_usd)}{" "}
                            <span
                              className={`text-[10px] ${
                                sc.margin_of_safety_pct >= 0 ? "text-[#10B981]" : "text-[#F59E0B]"
                              }`}
                            >
                              ({fmtPct(sc.margin_of_safety_pct)})
                            </span>
                          </div>
                          <div className="text-[11px] text-[#71717A]">
                            {sc.analyst_target_usd
                              ? `Wall St. ${fmtUSD(sc.analyst_target_usd)}`
                              : `PEG ${sc.computed_peg ? sc.computed_peg.toFixed(2) : "—"}`}
                          </div>
                        </td>
                        <td className="px-3 py-3.5">
                          <div className="flex flex-col items-start gap-0.5">
                            <span
                              className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-medium ${regimeTone(
                                sc.valuation_regime
                              )}`}
                            >
                              {regimeLabel(sc.valuation_regime)}
                            </span>
                            <span className={`text-[10px] ${signalTone(sc.action_signal)}`}>
                              {sc.action_signal.replaceAll("_", " ")}
                            </span>
                          </div>
                        </td>
                        <td
                          className="px-4 py-3.5 text-right"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            disabled={deleting === h.ticker}
                            onClick={() => handleDelete(h.ticker)}
                            title="ลบออกจากพอร์ต"
                            className="rounded p-1 text-[#52525B] hover:text-[#EF4444] transition"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                      {isOpen && (
                        <tr className="bg-[#0D0D0F]">
                          <td colSpan={10} className="px-7 py-5 border-t border-[#1D1D21] space-y-5">
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 text-xs pb-4 border-b border-[#1D1D21]">
                              <div className="space-y-1.5">
                                <div className="text-[11px] font-medium text-[#F4F4F5]">
                                  Growth &amp; Margins
                                </div>
                                <div className="flex justify-between text-[#A1A1AA]">
                                  <span>Revenue Growth YoY</span>
                                  <span className="num text-[#F4F4F5]">
                                    {fmtPct(sc.revenue_growth_pct)}
                                  </span>
                                </div>
                                <div className="flex justify-between text-[#A1A1AA]">
                                  <span>EPS Growth</span>
                                  <span className="num text-[#F4F4F5]">
                                    {fmtPct(sc.eps_growth_pct)}
                                  </span>
                                </div>
                                <div className="flex justify-between text-[#A1A1AA]">
                                  <span>Rule of 40</span>
                                  <span className="num font-medium text-[#F4F4F5]">
                                    {sc.rule_of_40.toFixed(1)}
                                  </span>
                                </div>
                                <div className="flex justify-between text-[#A1A1AA]">
                                  <span>Gross / Operating Margin</span>
                                  <span className="num text-[#F4F4F5]">
                                    {sc.gross_margin_pct.toFixed(1)}% /{" "}
                                    {sc.operating_margin_pct.toFixed(1)}%
                                  </span>
                                </div>
                              </div>

                              <div className="space-y-1.5">
                                <div className="text-[11px] font-medium text-[#F4F4F5]">
                                  3-Model Valuation vs. Dime! Target
                                </div>
                                <div className="flex justify-between text-[#A1A1AA]">
                                  <span>Value+Growth Fair Value</span>
                                  <span className="num font-semibold text-[#10B981]">
                                    {fmtUSD(sc.fair_value_usd)} (MoS {fmtPct(sc.margin_of_safety_pct)})
                                  </span>
                                </div>
                                <div className="flex justify-between text-[#A1A1AA]">
                                  <span>DCF (35%) · GARP P/E (35%)</span>
                                  <span className="num text-[#F4F4F5]">
                                    {fmtUSD(sc.dcf_fair_value_usd)} · {fmtUSD(sc.garp_pe_fair_value_usd)}
                                  </span>
                                </div>
                                <div className="flex justify-between text-[#A1A1AA]">
                                  <span>
                                    Wall St. / Dime! Target
                                    {sc.analyst_count > 0 ? ` (${sc.analyst_count})` : ""}
                                  </span>
                                  <span className="num text-[#F4F4F5]">
                                    {sc.analyst_target_usd ? fmtUSD(sc.analyst_target_usd) : "—"}
                                    {sc.analyst_target_low_usd && sc.analyst_target_high_usd
                                      ? ` (${fmtUSD(sc.analyst_target_low_usd, 0)}–${fmtUSD(
                                          sc.analyst_target_high_usd,
                                          0
                                        )})`
                                      : ""}
                                  </span>
                                </div>
                                <div className="flex justify-between text-[#A1A1AA]">
                                  <span>Forward P/E · PEG · ต้นทุนคุณ</span>
                                  <span className="num text-[#F4F4F5]">
                                    {sc.forward_pe ? `${sc.forward_pe.toFixed(1)}x` : "—"} ·{" "}
                                    {sc.computed_peg ? `${sc.computed_peg.toFixed(2)}` : "—"} ·{" "}
                                    {fmtUSD(h.avg_cost_usd)}
                                  </span>
                                </div>
                                {sc.valuation_method_note && (
                                  <div className="text-[10px] text-[#71717A] pt-0.5">
                                    {sc.valuation_method_note}
                                  </div>
                                )}
                              </div>

                              <div className="space-y-1.5">
                                <div className="text-[11px] font-medium text-[#F4F4F5]">
                                  เหตุผลการประเมิน
                                </div>
                                <ul className="space-y-1 text-[#A1A1AA] list-disc pl-4 leading-relaxed">
                                  {sc.rationale.map((line, i) => (
                                    <li key={i}>{line}</li>
                                  ))}
                                </ul>
                              </div>
                            </div>

                            {/* Live Scraped Investment Thesis & Outbound Research Links */}
                            <ThesisPanel ticker={h.ticker} />
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Compact Sector Exposure Strip */}
      <section className="rounded-lg border border-[#232327] bg-[#111113] p-5">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-xs font-medium text-[#F4F4F5]">
            สัดส่วนกลุ่มอุตสาหกรรม (จำกัดไม่เกิน {snapshot.settings.max_sector_weight_pct}%)
          </h3>
          <span className="text-[11px] text-[#71717A]">ปัจจุบัน → เป้าหมาย</span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-3">
          {Object.entries(snapshot.sector_exposure)
            .sort((a, b) => b[1].current_pct - a[1].current_pct)
            .map(([sector, exp]) => {
              const over = exp.current_pct > snapshot.settings.max_sector_weight_pct;
              return (
                <div key={sector} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-[#A1A1AA] truncate">{sector}</span>
                    <span
                      className={`num font-medium ${over ? "text-[#EF4444]" : "text-[#F4F4F5]"}`}
                    >
                      {exp.current_pct.toFixed(1)}% → {exp.target_pct.toFixed(1)}%
                    </span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-[#1F1F23] overflow-hidden">
                    <div
                      className={`h-full rounded-full ${over ? "bg-[#EF4444]" : "bg-[#E4E4E7]"}`}
                      style={{ width: `${Math.min(100, exp.current_pct)}%` }}
                    />
                  </div>
                </div>
              );
            })}
        </div>
      </section>
    </div>
  );
}
