"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  ChevronLeft,
  LayoutGrid,
  Link2,
  Mail,
  RefreshCw,
  Scale,
  Search,
  SlidersHorizontal,
} from "lucide-react";
import type { AlertRecord, PortfolioSnapshot } from "@/lib/types";
import { IS_NATIVE, api, connectionMethodLabel } from "@/lib/api";
import { applyApproachToSettings } from "@/lib/approaches";
import { installAndroidBackBridge } from "@/lib/backNav";
import OverviewTab from "@/components/OverviewTab";
import RebalanceTab from "@/components/RebalanceTab";
import ScreenerTab from "@/components/ScreenerTab";
import BacktestTab from "@/components/BacktestTab";
import SyncSettingsTab from "@/components/SyncSettingsTab";
import DimeConnectModal from "@/components/DimeConnectModal";

type TabId = "overview" | "rebalance" | "screener" | "backtest" | "sync";

const TAB_TITLES: Record<TabId, string> = {
  overview: "ช่วยจัด",
  rebalance: "จัดพอร์ต",
  screener: "คัดกรอง",
  backtest: "ทดสอบ",
  sync: "ตั้งค่า",
};

export default function HomePage() {
  const [activeTab, setActiveTab] = useState<TabId>("overview");
  const [tabHistory, setTabHistory] = useState<TabId[]>([]);
  const [currency, setCurrency] = useState<"THB" | "USD">("THB");
  const [snapshot, setSnapshot] = useState<PortfolioSnapshot | null>(null);
  const [alerts, setAlerts] = useState<AlertRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [switchingApproach, setSwitchingApproach] = useState(false);
  const [syncingEmail, setSyncingEmail] = useState(false);
  const [syncToast, setSyncToast] = useState<{ text: string; needsSetup?: boolean } | null>(null);
  const [backToast, setBackToast] = useState(false);
  const [connectOpen, setConnectOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const lastBackPressRef = useRef<number>(0);
  const activeTabRef = useRef<TabId>("overview");
  const tabHistoryRef = useRef<TabId[]>([]);
  const connectOpenRef = useRef<boolean>(false);

  useEffect(() => {
    activeTabRef.current = activeTab;
  }, [activeTab]);
  useEffect(() => {
    tabHistoryRef.current = tabHistory;
  }, [tabHistory]);
  useEffect(() => {
    connectOpenRef.current = connectOpen;
  }, [connectOpen]);

  const navigateTab = useCallback((next: TabId) => {
    setActiveTab((cur) => {
      if (cur === next) return cur;
      setTabHistory((prev) => [...prev.slice(-8), cur]);
      return next;
    });
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
    }
  }, []);

  const handleHeaderBack = useCallback(() => {
    if (tabHistoryRef.current.length > 0) {
      const prev = tabHistoryRef.current[tabHistoryRef.current.length - 1];
      setTabHistory((h) => h.slice(0, -1));
      setActiveTab(prev);
      return;
    }
    setActiveTab("overview");
  }, []);

  useEffect(() => {
    if (IS_NATIVE) {
      import("@capacitor/status-bar")
        .then(({ StatusBar, Style }) => {
          StatusBar.setOverlaysWebView({ overlay: false }).catch(() => {});
          StatusBar.setStyle({ style: Style.Dark }).catch(() => {});
          StatusBar.setBackgroundColor({ color: "#0D0E0D" }).catch(() => {});
        })
        .catch(() => {});
    }

    return installAndroidBackBridge(() => {
      if (connectOpenRef.current) {
        setConnectOpen(false);
        return "handled";
      }
      if (tabHistoryRef.current.length > 0) {
        const prev = tabHistoryRef.current[tabHistoryRef.current.length - 1];
        setTabHistory((h) => h.slice(0, -1));
        setActiveTab(prev);
        return "handled";
      }
      if (activeTabRef.current !== "overview") {
        setActiveTab("overview");
        return "handled";
      }
      const now = Date.now();
      if (now - lastBackPressRef.current < 2200) {
        return "exit";
      }
      lastBackPressRef.current = now;
      setBackToast(true);
      setTimeout(() => setBackToast(false), 2100);
      return "handled";
    });
  }, []);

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
        setError(e instanceof Error ? e.message : "โหลดข้อมูลไม่สำเร็จ");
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

  const handleSelectApproach = async (approachId: string) => {
    if (!snapshot || switchingApproach) return;
    setSwitchingApproach(true);
    try {
      const next = applyApproachToSettings(snapshot.settings, approachId);
      await api.updateSettings(next);
      await loadData(false);
    } finally {
      setSwitchingApproach(false);
    }
  };

  const handleSyncEmailNow = async () => {
    if (snapshot && (!snapshot.connection.imap_email || !snapshot.connection.has_imap_password)) {
      setConnectOpen(true);
      return;
    }
    setSyncingEmail(true);
    setSyncToast(null);
    try {
      const res = await api.syncDimeNow(60);
      await loadData(false);
      setSyncToast({
        text: res.message,
        needsSetup:
          res.status === "needs_email_setup" ||
          res.status === "auth_error" ||
          res.status === "connection_error",
      });
    } catch (e: unknown) {
      setSyncToast({
        text: e instanceof Error ? e.message : "ซิงก์ไม่สำเร็จ",
        needsSetup: true,
      });
    } finally {
      setSyncingEmail(false);
    }
  };

  const unreadAlerts = alerts.filter((a) => !a.acknowledged).length;

  const navItems: {
    id: TabId;
    label: string;
    icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
    badge?: number;
  }[] = [
    { id: "overview", label: "พอร์ต", icon: LayoutGrid },
    { id: "rebalance", label: "จัดพอร์ต", icon: Scale },
    { id: "screener", label: "คัดกรอง", icon: Search },
    { id: "backtest", label: "ทดสอบ", icon: Activity },
    { id: "sync", label: "ตั้งค่า", icon: SlidersHorizontal, badge: unreadAlerts },
  ];

  return (
    <div className="min-h-screen bg-[#0D0E0D] text-[#F3F2EE] flex flex-col lg:flex-row">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-60 lg:shrink-0 border-r border-white/[0.06] bg-[#111211] px-4 py-6 justify-between sticky top-0 h-screen">
        <div className="space-y-7">
          <div className="px-2 flex items-center gap-2.5">
            <img
              src="/logo.png"
              alt="ช่วยจัด"
              className="h-8 w-8 rounded-[10px] object-cover ring-1 ring-white/10"
            />
            <div>
              <div className="text-[17px] font-bold tracking-[-0.02em] text-[#F3F2EE]">ช่วยจัด</div>
              <div className="text-[12px] text-[#8E8C85]">Dime! US</div>
            </div>
          </div>

          <nav className="space-y-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => navigateTab(item.id)}
                  className={`w-full flex items-center justify-between rounded-xl px-3.5 py-2.5 text-[14px] transition ${
                    active
                      ? "bg-[#1D1F1D] font-semibold text-[#F3F2EE]"
                      : "text-[#8E8C85] hover:bg-white/[0.04] hover:text-[#F3F2EE]"
                  }`}
                >
                  <span className="inline-flex items-center gap-3">
                    <Icon className="h-[18px] w-[18px]" strokeWidth={active ? 2.1 : 1.75} />
                    {item.label}
                  </span>
                  {item.badge && item.badge > 0 ? (
                    <span className="rounded-full bg-[#F3F2EE] px-2 py-0.5 text-[11px] font-semibold text-[#0D0E0D] num">
                      {item.badge}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="space-y-3 border-t border-white/[0.06] pt-4">
          {snapshot && (
            <div className="px-1 space-y-2.5">
              <div className="flex items-center justify-between text-[12px]">
                <span className="inline-flex items-center gap-1.5 text-[#8E8C85]">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      snapshot.connection.is_sample ? "bg-[#D9A74A]" : "bg-[#4CC38A]"
                    }`}
                  />
                  {snapshot.connection.is_sample
                    ? "ตัวอย่าง"
                    : connectionMethodLabel(snapshot.connection.connection_method)}
                </span>
                <span className="mono-num text-[#8E8C85]">฿{snapshot.usd_thb_rate.toFixed(2)}</span>
              </div>

              <button
                onClick={handleSyncEmailNow}
                disabled={syncingEmail}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#F3F2EE] px-3 py-2.5 text-[13px] font-semibold text-[#0D0E0D] hover:bg-white disabled:opacity-60 transition"
              >
                {syncingEmail ? (
                  <RefreshCw className="h-4 w-4 animate-spin" />
                ) : (
                  <Mail className="h-4 w-4" />
                )}
                ซิงก์เมล
              </button>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => setConnectOpen(true)}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#151615] py-2 text-[12px] text-[#C5C2BA] hover:text-[#F3F2EE]"
                >
                  <Link2 className="h-3.5 w-3.5" />
                  เชื่อม
                </button>
                <button
                  onClick={() => setCurrency(currency === "THB" ? "USD" : "THB")}
                  className="rounded-xl border border-white/[0.08] bg-[#151615] px-3 py-2 text-[12px] font-semibold text-[#F3F2EE]"
                >
                  {currency === "THB" ? "฿" : "$"}
                </button>
                <button
                  onClick={() => loadData(true)}
                  disabled={refreshing}
                  className="rounded-xl border border-white/[0.08] bg-[#151615] p-2 text-[#8E8C85] hover:text-[#F3F2EE]"
                >
                  <RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />
                </button>
              </div>
            </div>
          )}
        </div>
      </aside>

      {/* Mobile Calm Header (sibling to ช่วยจด) */}
      <header className="lg:hidden sticky top-0 z-30 border-b border-white/[0.06] bg-[#0D0E0D]">
        <div className="px-4 py-2.5 flex items-center justify-between gap-2">
          {activeTab === "overview" ? (
            <div className="flex items-center gap-2.5">
              <img
                src="/logo.png"
                alt="ช่วยจัด"
                className="h-7 w-7 rounded-[9px] object-cover ring-1 ring-white/10"
              />
              <div className="flex items-baseline gap-2">
                <span className="text-[18px] font-bold tracking-[-0.02em] text-[#F3F2EE]">
                  ช่วยจัด
                </span>
                {snapshot && (
                  <span className="text-[12px] mono-num text-[#8E8C85]">
                    ฿{snapshot.usd_thb_rate.toFixed(2)}
                  </span>
                )}
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={handleHeaderBack}
              aria-label="ย้อนกลับ"
              className="-ml-2 inline-flex h-9 items-center gap-1 rounded-full pl-1.5 pr-3 text-[#F3F2EE] transition active:bg-white/[0.08]"
            >
              <ChevronLeft className="h-5 w-5 text-[#C5C2BA]" strokeWidth={2.2} />
              <span className="text-[17px] font-semibold tracking-[-0.015em]">
                {TAB_TITLES[activeTab]}
              </span>
            </button>
          )}

          <div className="flex items-center gap-1">
            <button
              onClick={() => setConnectOpen(true)}
              aria-label="เชื่อม Dime!"
              className="flex h-9 w-9 items-center justify-center rounded-full text-[#C5C2BA] transition hover:bg-white/[0.06] hover:text-[#F3F2EE] active:bg-white/[0.08]"
            >
              <Link2 className="h-[18px] w-[18px]" strokeWidth={1.85} />
            </button>
            <button
              onClick={() => setCurrency(currency === "THB" ? "USD" : "THB")}
              aria-label="สลับสกุลเงิน"
              className="flex h-9 px-2.5 items-center justify-center rounded-full text-[13px] font-semibold text-[#F3F2EE] num transition hover:bg-white/[0.06] active:bg-white/[0.08]"
            >
              {currency === "THB" ? "฿" : "$"}
            </button>
            <button
              onClick={() => loadData(true)}
              disabled={refreshing}
              aria-label="รีเฟรชราคา"
              className="flex h-9 w-9 items-center justify-center rounded-full text-[#C5C2BA] transition hover:bg-white/[0.06] hover:text-[#F3F2EE] active:bg-white/[0.08]"
            >
              <RefreshCw
                className={`h-[17px] w-[17px] ${refreshing ? "animate-spin" : ""}`}
                strokeWidth={1.85}
              />
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 min-w-0 pb-24 lg:pb-8">
        <div className="mx-auto max-w-[920px] px-4 sm:px-7 py-3.5 sm:py-7">
          {syncToast && (
            <div className="mb-4 flex items-center justify-between gap-2 rounded-2xl border border-white/[0.08] bg-[#151615] px-4 py-3 text-[13px] text-[#F3F2EE]">
              <span className="leading-snug">{syncToast.text}</span>
              <div className="flex items-center gap-2 shrink-0">
                {syncToast.needsSetup && (
                  <button
                    onClick={() => {
                      setSyncToast(null);
                      setConnectOpen(true);
                    }}
                    className="rounded-lg bg-[#F3F2EE] px-3 py-1.5 text-[12px] font-semibold text-[#0D0E0D]"
                  >
                    ตั้งค่า
                  </button>
                )}
                <button
                  onClick={() => setSyncToast(null)}
                  className="text-[12px] text-[#8E8C85] hover:text-[#F3F2EE]"
                >
                  ปิด
                </button>
              </div>
            </div>
          )}

          {loading && !snapshot ? (
            <div className="py-24 text-center text-[14px] text-[#8E8C85]">กำลังโหลด...</div>
          ) : error ? (
            <div className="card-sheet p-6 text-center space-y-3">
              <div className="text-[14px] font-medium text-[#E87166]">{error}</div>
              <button
                onClick={() => loadData(false)}
                className="rounded-xl bg-[#F3F2EE] px-5 py-2.5 text-[14px] font-semibold text-[#0D0E0D]"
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
                  onGoToRebalance={() => navigateTab("rebalance")}
                  onOpenConnect={() => setConnectOpen(true)}
                  onSyncEmail={handleSyncEmailNow}
                  syncingEmail={syncingEmail}
                  onSelectApproach={handleSelectApproach}
                  switchingApproach={switchingApproach}
                  onRefresh={() => loadData(false)}
                />
              )}
              {activeTab === "rebalance" && (
                <RebalanceTab
                  snapshot={snapshot}
                  onSelectApproach={handleSelectApproach}
                  switchingApproach={switchingApproach}
                  onPlanExecuted={() => loadData(false)}
                />
              )}
              {activeTab === "screener" && (
                <ScreenerTab
                  snapshot={snapshot}
                  onSelectApproach={handleSelectApproach}
                  switchingApproach={switchingApproach}
                  onPortfolioChanged={() => loadData(false)}
                />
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

      {/* Monochrome Minimal Bottom Navigation (matching ช่วยจด) */}
      <nav className="lg:hidden fixed bottom-0 inset-x-0 z-40 border-t border-white/[0.06] bg-[#0D0E0D] px-1 pt-1 pb-2">
        <div className="grid grid-cols-5">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => navigateTab(item.id)}
                className={`relative flex flex-col items-center justify-center gap-1 py-2 text-[11px] transition ${
                  active ? "font-semibold text-[#F3F2EE]" : "font-medium text-[#686660]"
                }`}
              >
                {active && (
                  <span className="absolute top-0 h-[2px] w-5 rounded-full bg-[#F3F2EE]" />
                )}
                <span className="relative">
                  <Icon className="h-[19px] w-[19px]" strokeWidth={active ? 2.1 : 1.7} />
                  {item.badge && item.badge > 0 ? (
                    <span className="absolute -top-0.5 -right-1 h-1.5 w-1.5 rounded-full bg-[#4CC38A]" />
                  ) : null}
                </span>
                <span className="leading-none">{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {backToast && (
        <div className="pointer-events-none fixed bottom-20 left-1/2 -translate-x-1/2 z-50">
          <div className="flex items-center gap-2 whitespace-nowrap rounded-full border border-white/10 bg-[#1F211F]/95 px-4 py-2.5 text-[13px] font-medium text-[#F3F2EE] shadow-xl backdrop-blur-md">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#D9A74A]" />
            <span>กดย้อนกลับอีกครั้งเพื่อออก</span>
          </div>
        </div>
      )}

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
