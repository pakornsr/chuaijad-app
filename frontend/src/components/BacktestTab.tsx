"use client";

import React, { useEffect, useState } from "react";
import {
  ResponsiveContainer,
  LineChart,
  Line,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from "recharts";
import { RefreshCw } from "lucide-react";
import type { BacktestResult, PortfolioSnapshot, RebalanceMode } from "@/lib/types";
import { api, fmtPct, fmtTHB } from "@/lib/api";

interface Props {
  snapshot: PortfolioSnapshot;
}

export default function BacktestTab({ snapshot }: Props) {
  const [years, setYears] = useState(3);
  const [initialThb, setInitialThb] = useState(200000);
  const [monthlyDcaThb, setMonthlyDcaThb] = useState(15000);
  const [frequency, setFrequency] = useState<"monthly" | "quarterly" | "drift_only">("monthly");
  const [mode, setMode] = useState<RebalanceMode>("smart_hybrid");
  const [benchmark, setBenchmark] = useState<"QQQ" | "SPY">("QQQ");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<BacktestResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const runSim = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.runBacktest({
        years,
        initial_capital_thb: initialThb,
        monthly_dca_thb: monthlyDcaThb,
        rebalance_frequency: frequency,
        rebalance_mode: mode,
        growth_weight: snapshot.settings.growth_weight,
        value_weight: snapshot.settings.value_weight,
        quality_weight: snapshot.settings.quality_weight,
        drift_threshold_pct: snapshot.settings.drift_threshold_pct,
        free_trades_per_month: snapshot.settings.free_trades_per_month,
        benchmark,
      });
      setResult(res);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "ทดสอบย้อนหลังไม่สำเร็จ");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    runSim();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const metricRows = result
    ? [result.strategy_metrics, result.buy_hold_metrics, result.benchmark_metrics]
    : [];

  return (
    <div className="space-y-6">
      <section className="rounded-lg border border-[#232327] bg-[#111113] p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#1D1D21] pb-4">
          <div>
            <h2 className="text-base font-semibold text-[#F4F4F5]">
              ทดสอบกลยุทธ์ Value + Growth ย้อนหลัง (รวมค่าธรรมเนียม Dime!)
            </h2>
            <p className="text-xs text-[#71717A] mt-0.5">
              จำลองการปรับน้ำหนักอัตโนมัติ + เงินออมรายเดือน (DCA) + ค่าคอมฯ 0.15% และ Free Trade เทียบกับ Buy &amp; Hold และ {benchmark}
            </p>
          </div>
          <button
            onClick={runSim}
            disabled={loading}
            className="inline-flex items-center justify-center gap-1.5 rounded-md bg-[#F4F4F5] px-4 py-2 text-xs font-medium text-[#0A0A0B] hover:bg-white disabled:opacity-50"
          >
            {loading && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
            รันทดสอบ
          </button>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-6 gap-3 text-xs">
          <div>
            <label className="text-[11px] text-[#71717A] block mb-1">ระยะเวลา</label>
            <select
              value={years}
              onChange={(e) => setYears(Number(e.target.value))}
              className="w-full rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-2.5 py-1.5 text-[#F4F4F5]"
            >
              {[1, 2, 3, 5].map((y) => (
                <option key={y} value={y}>
                  {y} ปี
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-[11px] text-[#71717A] block mb-1">เงินต้น (บาท)</label>
            <input
              type="number"
              min={10000}
              step={25000}
              value={initialThb}
              onChange={(e) => setInitialThb(Number(e.target.value) || 10000)}
              className="w-full rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-2.5 py-1.5 text-[#F4F4F5] num"
            />
          </div>
          <div>
            <label className="text-[11px] text-[#71717A] block mb-1">DCA รายเดือน (บาท)</label>
            <input
              type="number"
              min={0}
              step={5000}
              value={monthlyDcaThb}
              onChange={(e) => setMonthlyDcaThb(Number(e.target.value) || 0)}
              className="w-full rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-2.5 py-1.5 text-[#F4F4F5] num"
            />
          </div>
          <div>
            <label className="text-[11px] text-[#71717A] block mb-1">ความถี่ปรับพอร์ต</label>
            <select
              value={frequency}
              onChange={(e) =>
                setFrequency(e.target.value as "monthly" | "quarterly" | "drift_only")
              }
              className="w-full rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-2.5 py-1.5 text-[#F4F4F5]"
            >
              <option value="monthly">ทุกเดือน</option>
              <option value="quarterly">ทุกไตรมาส</option>
              <option value="drift_only">เฉพาะเมื่อเกินกรอบ Drift</option>
            </select>
          </div>
          <div>
            <label className="text-[11px] text-[#71717A] block mb-1">โหมดปรับพอร์ต</label>
            <select
              value={mode}
              onChange={(e) => setMode(e.target.value as RebalanceMode)}
              className="w-full rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-2.5 py-1.5 text-[#F4F4F5]"
            >
              <option value="smart_hybrid">Smart Hybrid</option>
              <option value="cash_flow_only">DCA Only</option>
              <option value="full_precision">Full Precision</option>
            </select>
          </div>
          <div>
            <label className="text-[11px] text-[#71717A] block mb-1">ดัชนีเทียบ</label>
            <select
              value={benchmark}
              onChange={(e) => setBenchmark(e.target.value as "QQQ" | "SPY")}
              className="w-full rounded-md border border-[#2E2E34] bg-[#0A0A0B] px-2.5 py-1.5 text-[#F4F4F5]"
            >
              <option value="QQQ">QQQ (Nasdaq-100)</option>
              <option value="SPY">SPY (S&amp;P 500)</option>
            </select>
          </div>
        </div>
      </section>

      {error && (
        <div className="rounded-md border border-[#3F1D21] bg-[#190F11] px-4 py-3 text-xs text-[#EF4444]">
          {error}
        </div>
      )}

      {result && (
        <>
          <section className="rounded-lg border border-[#232327] bg-[#111113] p-5">
            <div className="flex flex-wrap items-baseline justify-between gap-2 mb-4">
              <div>
                <h3 className="text-sm font-medium text-[#F4F4F5]">มูลค่าพอร์ตสะสม (THB)</h3>
                <p className="text-xs text-[#71717A]">
                  {result.tickers.join(", ")} · {result.rebalance_events_count} รอบปรับสมดุล ({result.data_source})
                </p>
              </div>
              <span className="text-sm font-semibold text-[#F4F4F5] num">
                มูลค่าปลายทาง {fmtTHB(result.strategy_metrics.final_value_thb)}
              </span>
            </div>
            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={result.equity_curve} margin={{ top: 8, right: 12, left: 4, bottom: 0 }}>
                  <CartesianGrid stroke="#1D1D21" vertical={false} />
                  <XAxis
                    dataKey="date"
                    stroke="#71717A"
                    tickLine={false}
                    axisLine={{ stroke: "#232327" }}
                    fontSize={10}
                    minTickGap={28}
                  />
                  <YAxis
                    stroke="#71717A"
                    tickLine={false}
                    axisLine={false}
                    fontSize={10}
                    tickFormatter={(v) => `฿${(Number(v) / 1000).toFixed(0)}k`}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "#111113",
                      borderColor: "#2E2E34",
                      borderRadius: "6px",
                      fontSize: "12px",
                      color: "#F4F4F5",
                    }}
                    formatter={(val) => fmtTHB(Number(val), 0)}
                  />
                  <Legend wrapperStyle={{ fontSize: "11px" }} />
                  <Line
                    type="monotone"
                    dataKey="strategy_thb"
                    name="Value + Growth Auto"
                    stroke="#F4F4F5"
                    strokeWidth={2.2}
                    dot={false}
                  />
                  <Line
                    type="monotone"
                    dataKey="buy_hold_thb"
                    name="Equal-Weight Buy & Hold"
                    stroke="#10B981"
                    strokeWidth={1.6}
                    dot={false}
                  />
                  <Line
                    type="monotone"
                    dataKey="benchmark_thb"
                    name={`${benchmark}`}
                    stroke="#71717A"
                    strokeWidth={1.5}
                    dot={false}
                  />
                  <Line
                    type="monotone"
                    dataKey="invested_thb"
                    name="เงินต้นสะสม"
                    stroke="#3F3F46"
                    strokeDasharray="4 4"
                    strokeWidth={1.2}
                    dot={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </section>

          <section className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="rounded-lg border border-[#232327] bg-[#111113] p-5">
              <h3 className="text-sm font-medium text-[#F4F4F5]">Drawdown (%)</h3>
              <p className="text-xs text-[#71717A] mb-3">
                การปรับตัวลงจากจุดสูงสุด (Time-Weighted)
              </p>
              <div className="h-52 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={result.equity_curve} margin={{ top: 6, right: 6, left: -16, bottom: 0 }}>
                    <CartesianGrid stroke="#1D1D21" vertical={false} />
                    <XAxis dataKey="date" stroke="#71717A" fontSize={10} tickLine={false} minTickGap={35} />
                    <YAxis stroke="#71717A" fontSize={10} tickLine={false} axisLine={false} unit="%" />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: "#111113",
                        borderColor: "#2E2E34",
                        borderRadius: "6px",
                        fontSize: "11px",
                      }}
                      formatter={(v) => `${Number(v).toFixed(1)}%`}
                    />
                    <Area
                      type="monotone"
                      dataKey="strategy_drawdown_pct"
                      name="Value+Growth"
                      stroke="#E4E4E7"
                      fill="#E4E4E7"
                      fillOpacity={0.08}
                    />
                    <Area
                      type="monotone"
                      dataKey="benchmark_drawdown_pct"
                      name={benchmark}
                      stroke="#EF4444"
                      fill="#EF4444"
                      fillOpacity={0.12}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="lg:col-span-2 rounded-lg border border-[#232327] bg-[#111113] overflow-hidden">
              <div className="px-5 py-3.5 border-b border-[#1D1D21]">
                <h3 className="text-sm font-medium text-[#F4F4F5]">
                  ตารางเปรียบเทียบผลตอบแทนและความเสี่ยง
                </h3>
                <p className="text-[11px] text-[#71717A] mt-0.5">
                  ใช้โครงสร้างพื้นฐานของหุ้นร่วมกับ rolling 12M valuation heat เพื่อจำลองจังหวะปรับสมดุล
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#1D1D21] text-[11px] font-medium text-[#71717A]">
                    <tr>
                      <th className="px-5 py-3">กลยุทธ์</th>
                      <th className="px-3 py-3 text-right">มูลค่าปลายทาง</th>
                      <th className="px-3 py-3 text-right">ผลตอบแทนรวม</th>
                      <th className="px-3 py-3 text-right">CAGR</th>
                      <th className="px-3 py-3 text-right">Sharpe</th>
                      <th className="px-3 py-3 text-right">Max DD</th>
                      <th className="px-4 py-3 text-right">ค่าคอมฯ Dime!</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1C1C20] num">
                    {metricRows.map((m, idx) => (
                      <tr key={m.label} className={idx === 0 ? "bg-[#161619] font-medium" : ""}>
                        <td className="px-5 py-3.5 text-[#F4F4F5]">{m.label}</td>
                        <td className="px-3 py-3.5 text-right text-[#F4F4F5]">
                          {fmtTHB(m.final_value_thb)}
                        </td>
                        <td className="px-3 py-3.5 text-right text-[#10B981]">
                          {fmtPct(m.total_return_pct)}
                        </td>
                        <td className="px-3 py-3.5 text-right text-[#E4E4E7]">
                          {fmtPct(m.cagr_pct)}
                        </td>
                        <td className="px-3 py-3.5 text-right text-[#A1A1AA]">
                          {m.sharpe_ratio.toFixed(2)}
                        </td>
                        <td className="px-3 py-3.5 text-right text-[#EF4444]">
                          {m.max_drawdown_pct.toFixed(1)}%
                        </td>
                        <td className="px-4 py-3.5 text-right text-[#A1A1AA]">
                          {fmtTHB(m.total_fees_thb, 0)}{" "}
                          <span className="text-[10px] text-[#71717A]">({m.total_trades}x)</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
