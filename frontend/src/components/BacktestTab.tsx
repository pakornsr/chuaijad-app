"use client";

import React, { useEffect, useState } from "react";
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from "recharts";
import { Play, RefreshCw } from "lucide-react";
import type { BacktestResult, PortfolioSnapshot, RebalanceMode } from "@/lib/types";
import { api, fmtPct, fmtTHB } from "@/lib/api";

interface Props {
  snapshot: PortfolioSnapshot;
}

export default function BacktestTab({ snapshot }: Props) {
  const [years, setYears] = useState(3);
  const [initialInput, setInitialInput] = useState("200000");
  const [monthlyInput, setMonthlyInput] = useState("15000");
  const [mode, setMode] = useState<RebalanceMode>("smart_hybrid");
  const [benchmark, setBenchmark] = useState<"QQQ" | "SPY">("QQQ");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<BacktestResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const runSim = async () => {
    setLoading(true);
    setError(null);
    try {
      const parsedInitial = Math.max(10000, Number.parseInt(initialInput, 10) || 200000);
      const parsedMonthly = Math.max(0, Number.parseInt(monthlyInput, 10) || 0);
      const res = await api.runBacktest({
        years,
        initial_capital_thb: parsedInitial,
        monthly_dca_thb: parsedMonthly,
        rebalance_frequency: "monthly",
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
      setError(e instanceof Error ? e.message : "ทดสอบไม่สำเร็จ");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    runSim();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const cards = result
    ? [
        { ...result.strategy_metrics, title: "ช่วยจัด", highlight: true },
        { ...result.buy_hold_metrics, title: "Buy & Hold", highlight: false },
        { ...result.benchmark_metrics, title: benchmark, highlight: false },
      ]
    : [];

  return (
    <div className="space-y-4">
      <section className="card-sheet p-4 sm:p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {[1, 2, 3, 5].map((y) => (
              <button
                key={y}
                onClick={() => setYears(y)}
                className={`rounded-full px-3.5 py-1.5 text-[13px] font-semibold transition ${
                  years === y
                    ? "bg-[#F3F2EE] text-[#0D0E0D]"
                    : "border border-white/[0.08] bg-[#1C1E1C] text-[#8E8C85]"
                }`}
              >
                {y}Y
              </button>
            ))}
          </div>

          <div className="inline-flex rounded-full bg-white/[0.04] p-0.5 text-[12px]">
            {(["QQQ", "SPY"] as const).map((b) => (
              <button
                key={b}
                onClick={() => setBenchmark(b)}
                className={`rounded-full px-3 py-1 font-semibold ${
                  benchmark === b ? "bg-[#282A28] text-[#F3F2EE]" : "text-[#8E8C85]"
                }`}
              >
                {b}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2.5 text-[14px]">
          <div>
            <label className="text-[12px] text-[#8E8C85] block mb-1">เงินต้น</label>
            <input
              type="text"
              inputMode="numeric"
              placeholder="200000"
              value={initialInput}
              onChange={(e) => setInitialInput(e.target.value.replace(/[^\d]/g, ""))}
              className="w-full rounded-xl border border-white/[0.08] bg-[#0D0E0D] px-3 py-2.5 text-[#F3F2EE] font-semibold num"
            />
          </div>
          <div>
            <label className="text-[12px] text-[#8E8C85] block mb-1">DCA/เดือน</label>
            <input
              type="text"
              inputMode="numeric"
              placeholder="15000"
              value={monthlyInput}
              onChange={(e) => setMonthlyInput(e.target.value.replace(/[^\d]/g, ""))}
              className="w-full rounded-xl border border-white/[0.08] bg-[#0D0E0D] px-3 py-2.5 text-[#F3F2EE] font-semibold num"
            />
          </div>
          <div>
            <label className="text-[12px] text-[#8E8C85] block mb-1">โหมด</label>
            <select
              value={mode}
              onChange={(e) => setMode(e.target.value as RebalanceMode)}
              className="w-full rounded-xl border border-white/[0.08] bg-[#0D0E0D] px-2.5 py-2.5 text-[#F3F2EE] font-medium"
            >
              <option value="smart_hybrid">สมดุล</option>
              <option value="cash_flow_only">DCA</option>
              <option value="full_precision">เป๊ะ</option>
            </select>
          </div>
        </div>

        <button
          onClick={runSim}
          disabled={loading}
          className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#F3F2EE] py-3 text-[14px] font-semibold text-[#0D0E0D] hover:bg-white disabled:opacity-50"
        >
          {loading ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
          รันทดสอบ
        </button>
      </section>

      {error && (
        <div className="rounded-2xl border border-[#E87166]/25 bg-[#E87166]/10 px-4 py-3 text-[13px] text-[#E87166]">
          {error}
        </div>
      )}

      {result && (
        <>
          <section className="card-sheet p-4 sm:p-5">
            <div className="flex items-baseline justify-between mb-3">
              <span className="text-[13px] font-medium text-[#8E8C85]">{years} ปี</span>
              <span className="text-[18px] font-bold text-[#F3F2EE] num">
                {fmtTHB(result.strategy_metrics.final_value_thb)}
              </span>
            </div>
            <div className="h-60 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={result.equity_curve} margin={{ top: 6, right: 8, left: -4, bottom: 0 }}>
                  <CartesianGrid stroke="rgba(255,255,255,0.05)" vertical={false} />
                  <XAxis
                    dataKey="date"
                    stroke="#8E8C85"
                    tickLine={false}
                    axisLine={{ stroke: "rgba(255,255,255,0.08)" }}
                    fontSize={11}
                    minTickGap={34}
                  />
                  <YAxis
                    stroke="#8E8C85"
                    tickLine={false}
                    axisLine={false}
                    fontSize={11}
                    tickFormatter={(v) => `฿${(Number(v) / 1000).toFixed(0)}k`}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "#151615",
                      borderColor: "rgba(255,255,255,0.1)",
                      borderRadius: "12px",
                      fontSize: "12px",
                      color: "#F3F2EE",
                    }}
                    formatter={(val) => fmtTHB(Number(val), 0)}
                  />
                  <Legend wrapperStyle={{ fontSize: "12px" }} />
                  <Line
                    type="monotone"
                    dataKey="strategy_thb"
                    name="ช่วยจัด"
                    stroke="#F3F2EE"
                    strokeWidth={2.2}
                    dot={false}
                  />
                  <Line
                    type="monotone"
                    dataKey="buy_hold_thb"
                    name="Buy & Hold"
                    stroke="#4CC38A"
                    strokeWidth={1.6}
                    dot={false}
                  />
                  <Line
                    type="monotone"
                    dataKey="benchmark_thb"
                    name={benchmark}
                    stroke="#7D7B74"
                    strokeWidth={1.5}
                    dot={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </section>

          <section className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {cards.map((m) => (
              <div
                key={m.title}
                className={`rounded-2xl border p-4 space-y-2.5 num ${
                  m.highlight
                    ? "border-white/[0.14] bg-[#191B19]"
                    : "border-white/[0.06] bg-[#151615]"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-[14px] font-semibold text-[#F3F2EE]">{m.title}</span>
                  <span className="text-[14px] font-bold text-[#4CC38A]">
                    {fmtPct(m.total_return_pct)}
                  </span>
                </div>
                <div className="text-[20px] font-bold text-[#F3F2EE]">
                  {fmtTHB(m.final_value_thb)}
                </div>
                <div className="grid grid-cols-3 gap-1 pt-2 border-t border-white/[0.06] text-[12px]">
                  <div>
                    <div className="text-[#8E8C85]">CAGR</div>
                    <div className="text-[#F3F2EE] font-semibold">{fmtPct(m.cagr_pct)}</div>
                  </div>
                  <div>
                    <div className="text-[#8E8C85]">Max DD</div>
                    <div className="text-[#E87166] font-semibold">{m.max_drawdown_pct.toFixed(1)}%</div>
                  </div>
                  <div>
                    <div className="text-[#8E8C85]">ค่าคอมฯ</div>
                    <div className="text-[#C5C2BA] font-semibold">{fmtTHB(m.total_fees_thb, 0)}</div>
                  </div>
                </div>
              </div>
            ))}
          </section>
        </>
      )}
    </div>
  );
}
