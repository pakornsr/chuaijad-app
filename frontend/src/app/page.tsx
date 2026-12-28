"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  LayoutGrid,
  Link2,
  Mail,
  RefreshCw,
  Scale,
  Search,
  SlidersHorizontal,
} from "lucide-react";
import type { AlertRecord, PortfolioSnapshot } from "@/lib/types";
import { api, connectionMethodLabel } from "@/lib/api";
import OverviewTab from "@/components/OverviewTab";
import RebalanceTab from "@/components/RebalanceTab";
import ScreenerTab from "@/components/ScreenerTab";
import BacktestTab from "@/components/BacktestTab";
import SyncSettingsTab from "@/components/SyncSettingsTab";
import DimeConnectModal from "@/components/DimeConnectModal";

type TabId = "overview" | "rebalance" | "screener" | "backtest" | "sync";

export default function HomePage() {
  const [activeTab, setActiveTab] = useState<TabId>("overview");
  const [currency, setCurrency] = useState<"THB" | "USD">("THB");
  const [snapshot, setSnapshot] = useState<PortfolioSnapshot | null>(null);
  const [alerts, setAlerts] = useState<AlertRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [syncingEmail, setSyncingEmail] = useState(false);
  const [syncToast, setSyncToast] = useState<{ text: string; needsSetup?: boolean } | null>(null);
  const [connectOpen, setConnectOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(
    async (forceRefresh = false) => {
      if (forceRefresh) setRefreshing(true);
      else setLoading((prev) => prev && !snapshot);
      setError(null);
      try {
        const [snapRes, alertRes] = await Promise.all([
          api.getSnapshot(forceRefresh),
          api.getAlerts(),
        ]);
        setSnapshot(snapRes);
        setAlerts(alertRes.alerts || []);
      } catch (e: unknown) {
        setError(
          e instanceof Error
            ? e.message
            : "ไม่สามารถเชื่อมต่อ Backend API พอร์ต 8010 ได้ กรุณารันคำสั่ง dime ใน Terminal"
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [snapshot]
  );

  useEffect(() => {
    loadData(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSyncEmailNow = async () => {
    setSyncingEmail(true);
    setSyncToast(null);
    try {
      const res = await api.syncDimeNow(60);
      await loadData(false);
      setSyncToast({
        text: res.message,
        needsSetup: res.status === "needs_email_setup",
      });
    } catch (e: unknown) {
      setSyncToast({
        text: e instanceof Error ? e.message : "ซิงก์อีเมลไม่สำเร็จ",
      });
    } finally {
      setSyncingEmail(false);
    }
  };

  const unreadAlerts = alerts.filter((a) => !a.acknowledged).length;

  const navItems: { id: TabId; label: string; icon: React.ReactNode; badge?: number }[] = [
    { id: "overview", label: "พอร์ตของฉัน", icon: <LayoutGrid className="h-4 w-4" /> },
    { id: "rebalance", label: "ปรับพอร์ต Dime!", icon: <Scale className="h-4 w-4" /> },
    { id: "screener", label: "คัดกรองหุ้น US", icon: <Search className="h-4 w-4" /> },
    { id: "backtest", label: "ทดสอบย้อนหลัง", icon: <Activity className="h-4 w-4" /> },
    {
      id: "sync",
      label: "ตั้งค่าและแจ้งเตือน",
      icon: <SlidersHorizontal className="h-4 w-4" />,
      badge: unreadAlerts,
    },
  ];

  return (
    <div className="min-h-screen bg-[#0A0A0B] text-[#F4F4F5] flex flex-col lg:flex-row">
      {/* Left Navigation Rail — Minimal Monochrome Dark */}
      <aside className="hidden lg:flex lg:flex-col lg:w-60 lg:shrink-0 border-r border-[#232327] bg-[#0D0D0F] px-4 py-6 justify-between sticky top-0 h-screen">
        <div className="space-y-8">
          <div className="px-2">
            <div className="flex items-baseline gap-1">
              <span className="text-xl font-bold tracking-tight text-[#F4F4F5]">dime</span>
              <span className="h-1.5 w-1.5 rounded-full bg-[#10B981] inline-block" />
            </div>
            <div className="text-[11px] text-[#71717A] tracking-wide mt-0.5">
              US Growth × Value
            </div>
          </div>

          <nav className="space-y-1">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => setActiveTab(item.id)}
                  className={`w-full flex items-center justify-between rounded-md px-3 py-2 text-[13px] transition ${
                    active
                      ? "bg-[#1A1A1E] font-medium text-[#F4F4F5]"
                      : "text-[#A1A1AA] hover:bg-[#141417] hover:text-[#F4F4F5]"
                  }`}
                >
                  <span className="inline-flex items-center gap-2.5">
                    <span className={active ? "text-[#F4F4F5]" : "text-[#71717A]"}>
                      {item.icon}
                    </span>
                    {item.label}
                  </span>
                  {item.badge && item.badge > 0 ? (
                    <span className="rounded-full bg-[#27272A] px-1.5 py-0.5 text-[10px] font-medium text-[#F4F4F5] num">
                      {item.badge}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Bottom Sidebar */}
        <div className="space-y-3 border-t border-[#232327] pt-4">
          {snapshot && (
            <div className="px-1.5 space-y-2.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="inline-flex items-center gap-1.5 text-[#A1A1AA]">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      snapshot.connection.is_sample ? "bg-[#F59E0B]" : "bg-[#10B981]"
                    }`}
                  />
                  {snapshot.connection.is_sample
                    ? "Demo Mode"
                    : connectionMethodLabel(snapshot.connection.connection_method)}
                </span>
                <span className="mono-num text-[#71717A]">
                  ฿{snapshot.usd_thb_rate.toFixed(2)}
                </span>
              </div>

              <button
                onClick={handleSyncEmailNow}
                disabled={syncingEmail}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-md bg-[#F4F4F5] px-3 py-2 text-xs font-medium text-[#0A0A0B] hover:bg-white disabled:opacity-60 transition"
              >
                {syncingEmail ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Mail className="h-3.5 w-3.5" />
                )}
                {syncingEmail ? "กำลังซิงก์อีเมล..." : "ซิงก์อีเมล Dime!"}
              </button>

              <button
                onClick={() => setConnectOpen(true)}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-md border border-[#232327] bg-[#111113] px-3 py-1.5 text-[11px] text-[#A1A1AA] hover:text-white hover:border-[#3F3F46] transition"
              >
                <Link2 className="h-3 w-3" />
                จัดการการเชื่อม / นำเข้าไฟล์
              </button>

              <div className="flex items-center gap-1.5">
                <div className="flex-1 grid grid-cols-2 rounded-md border border-[#232327] bg-[#111113] p-0.5 text-[11px] font-medium">
                  <button
                    onClick={() => setCurrency("THB")}
                    className={`rounded py-1 transition ${
                      currency === "THB"
                        ? "bg-[#232327] text-[#F4F4F5]"
                        : "text-[#71717A] hover:text-[#A1A1AA]"
                    }`}
                  >
                    THB
                  </button>
                  <button
                    onClick={() => setCurrency("USD")}
                    className={`rounded py-1 transition ${
                      currency === "USD"
                        ? "bg-[#232327] text-[#F4F4F5]"
                        : "text-[#71717A] hover:text-[#A1A1AA]"
                    }`}
                  >
                    USD
                  </button>
                </div>
                <button
                  onClick={() => loadData(true)}
                  disabled={refreshing}
                  title="อัปเดตราคาตลาดล่าสุด"
                  className="rounded-md border border-[#232327] bg-[#111113] p-1.5 text-[#A1A1AA] hover:text-white"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
                </button>
              </div>

              <div className="text-[10px] text-[#71717A] flex items-center justify-between">
                <span>
                  {snapshot.data_source_summary.includes("yfinance")
                    ? "Yahoo Finance Live"
                    : "Cached Snapshot"}
                </span>
                {snapshot.lifetime.first_trade_date && (
                  <span className="mono-num">Since {snapshot.lifetime.first_trade_date.slice(0, 7)}</span>
                )}
              </div>
            </div>
          )}
        </div>
      </aside>

      {/* Mobile Header */}
      <header className="lg:hidden sticky top-0 z-30 border-b border-[#232327] bg-[#0D0D0F]">
        <div className="px-4 py-3 flex items-center justify-between">
          <div className="flex items-baseline gap-1">
            <span className="text-lg font-bold tracking-tight text-[#F4F4F5]">dime</span>
            <span className="h-1.5 w-1.5 rounded-full bg-[#10B981] inline-block" />
            <span className="text-xs text-[#71717A] ml-1.5">US Portfolio</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={handleSyncEmailNow}
              disabled={syncingEmail}
              className="inline-flex items-center gap-1 rounded-md bg-[#F4F4F5] px-2.5 py-1.5 text-[11px] font-medium text-[#0A0A0B]"
            >
              {syncingEmail ? (
                <RefreshCw className="h-3 w-3 animate-spin" />
              ) : (
                <Mail className="h-3 w-3" />
              )}
              ซิงก์อีเมล
            </button>
            <button
              onClick={() => setCurrency(currency === "THB" ? "USD" : "THB")}
              className="rounded-md border border-[#232327] px-2 py-1.5 text-[11px] text-[#E4E4E7]"
            >
              {currency}
            </button>
            <button
              onClick={() => loadData(true)}
              disabled={refreshing}
              className="rounded-md border border-[#232327] p-1.5 text-[#A1A1AA]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>
        <div className="flex items-center gap-1 px-3 overflow-x-auto border-t border-[#1C1C20]">
          {navItems.map((t) => (
            <button
              key={t.id}
              onClick={() => setActiveTab(t.id)}
              className={`border-b-2 px-3 py-2 text-xs font-medium whitespace-nowrap ${
                activeTab === t.id
                  ? "border-[#F4F4F5] text-[#F4F4F5]"
                  : "border-transparent text-[#71717A]"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 min-w-0">
        <div className="mx-auto max-w-6xl px-4 sm:px-8 py-7">
          {syncToast && (
            <div className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#2E2E34] bg-[#111113] px-4 py-2.5 text-xs text-[#E4E4E7]">
              <span>{syncToast.text}</span>
              <div className="flex items-center gap-2 shrink-0">
                {syncToast.needsSetup && (
                  <button
                    onClick={() => {
                      setSyncToast(null);
                      setConnectOpen(true);
                    }}
                    className="rounded bg-[#F4F4F5] px-2.5 py-1 text-[11px] font-medium text-[#0A0A0B]"
                  >
                    ตั้งค่า Gmail
                  </button>
                )}
                <button
                  onClick={() => setSyncToast(null)}
                  className="text-[#71717A] hover:text-white"
                >
                  ปิด
                </button>
              </div>
            </div>
          )}
          {loading && !snapshot ? (
            <div className="py-24 text-center text-xs text-[#71717A]">
              กำลังโหลดข้อมูลพอร์ต...
            </div>
          ) : error ? (
            <div className="rounded-lg border border-[#3F1D21] bg-[#190F11] p-6 text-center space-y-3">
              <div className="text-sm font-semibold text-[#EF4444]">เชื่อมต่อ Backend ไม่ได้</div>
              <p className="text-xs text-[#A1A1AA]">{error}</p>
              <button
                onClick={() => loadData(false)}
                className="rounded-md bg-[#F4F4F5] px-4 py-2 text-xs font-medium text-[#0A0A0B]"
              >
                ลองใหม่
              </button>
            </div>
          ) : snapshot ? (
            <>
              {activeTab === "overview" && (
                <OverviewTab
                  snapshot={snapshot}
                  currency={currency}
                  onGoToRebalance={() => setActiveTab("rebalance")}
                  onOpenConnect={() => setConnectOpen(true)}
                  onSyncEmail={handleSyncEmailNow}
                  syncingEmail={syncingEmail}
                  onRefresh={() => loadData(false)}
                />
              )}
              {activeTab === "rebalance" && (
                <RebalanceTab snapshot={snapshot} onPlanExecuted={() => loadData(false)} />
              )}
              {activeTab === "screener" && (
                <ScreenerTab snapshot={snapshot} onPortfolioChanged={() => loadData(false)} />
              )}
              {activeTab === "backtest" && <BacktestTab snapshot={snapshot} />}
              {activeTab === "sync" && (
                <SyncSettingsTab
                  snapshot={snapshot}
                  alerts={alerts}
                  onOpenConnect={() => setConnectOpen(true)}
                  onDataChanged={() => loadData(false)}
                />
              )}
            </>
          ) : null}
        </div>
      </main>

      {snapshot && (
        <DimeConnectModal
          open={connectOpen}
          snapshot={snapshot}
          onClose={() => setConnectOpen(false)}
          onSynced={() => loadData(true)}
        />
      )}
    </div>
  );
}
