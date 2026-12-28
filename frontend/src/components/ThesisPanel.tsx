"use client";

import React, { useEffect, useState } from "react";
import { ExternalLink, RefreshCw } from "lucide-react";
import type { StockThesis } from "@/lib/types";
import { api } from "@/lib/api";

interface Props {
  ticker: string;
  initialThesis?: StockThesis | null;
  compact?: boolean;
}

export default function ThesisPanel({ ticker, initialThesis = null, compact = false }: Props) {
  const [thesis, setThesis] = useState<StockThesis | null>(initialThesis);
  const [loading, setLoading] = useState(!initialThesis);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    if (initialThesis) {
      setThesis(initialThesis);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    api
      .getThesis(ticker, false)
      .then((res) => {
        if (!cancelled) setThesis(res);
      })
      .catch(() => {
        // ignore network hiccup
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [ticker, initialThesis]);

  const handleScrapeFresh = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setRefreshing(true);
    try {
      const res = await api.getThesis(ticker, true);
      setThesis(res);
    } finally {
      setRefreshing(false);
    }
  };

  if (loading && !thesis) {
    return (
      <div className="py-3 text-xs text-[#71717A]">
        กำลังดึง Investment Thesis และข่าววิเคราะห์ล่าสุดของ {ticker}...
      </div>
    );
  }

  if (!thesis) return null;

  return (
    <div className="space-y-4 text-xs" onClick={(e) => e.stopPropagation()}>
      {/* Header & Theme */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[#F4F4F5]">
              Investment Thesis
            </span>
            <span className="text-[#3F3F46]">·</span>
            <span className="text-[#A1A1AA]">{thesis.theme}</span>
            <span className="rounded border border-[#27272A] bg-[#18181B] px-1.5 py-0.5 text-[10px] font-medium text-[#10B981]">
              {thesis.stance}
            </span>
          </div>
          <p className="mt-1 text-[#D4D4D8] leading-relaxed">{thesis.summary}</p>
        </div>

        <button
          onClick={handleScrapeFresh}
          disabled={refreshing}
          className="inline-flex items-center gap-1 rounded border border-[#27272A] bg-[#111113] px-2.5 py-1 text-[11px] text-[#A1A1AA] hover:border-[#3F3F46] hover:text-white transition shrink-0"
          title="Scrape ข่าวและบทวิเคราะห์ล่าสุด"
        >
          <RefreshCw className={`h-3 w-3 ${refreshing ? "animate-spin" : ""}`} />
          Scrape ล่าสุด
        </button>
      </div>

      {/* Bull vs Risk */}
      {!compact && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium text-[#10B981]">Bull Case &amp; Catalysts</div>
            <ul className="space-y-1 text-[#A1A1AA] leading-relaxed">
              {thesis.bull_points.map((b, i) => (
                <li key={i} className="flex items-start gap-2">
                  <span className="text-[#10B981] font-mono">+</span>
                  <span>{b}</span>
                </li>
              ))}
            </ul>
          </div>
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium text-[#EF4444]">Key Risks</div>
            <ul className="space-y-1 text-[#A1A1AA] leading-relaxed">
              {thesis.risk_points.map((r, i) => (
                <li key={i} className="flex items-start gap-2">
                  <span className="text-[#EF4444] font-mono">−</span>
                  <span>{r}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {/* Scraped Articles with Outbound Link-Outs */}
      <div className="pt-2 border-t border-[#232327] space-y-2">
        <div className="flex items-center justify-between text-[11px] text-[#71717A]">
          <span>บทความและแหล่งอ้างอิงที่ Scrape มา ({thesis.articles.length})</span>
          <span className="mono-num text-[10px]">
            {thesis.scrape_status === "live_scraped" ? "Live RSS" : "Research Links"} ·{" "}
            {thesis.scraped_at.slice(0, 10)}
          </span>
        </div>

        <div className="divide-y divide-[#1D1D21] rounded border border-[#232327] bg-[#0D0D0F]">
          {thesis.articles.slice(0, compact ? 3 : 6).map((art, i) => (
            <a
              key={i}
              href={art.url}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-between gap-3 px-3 py-2 hover:bg-[#161619] transition group"
            >
              <div className="min-w-0 flex items-center gap-2">
                <span className="shrink-0 rounded border border-[#27272A] px-1.5 py-0.5 text-[9px] font-mono text-[#A1A1AA]">
                  {art.tag}
                </span>
                <span className="truncate text-[#E4E4E7] group-hover:text-white group-hover:underline">
                  {art.title}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0 text-[10px] text-[#71717A]">
                <span className="hidden sm:inline">{art.publisher}</span>
                {art.published_at && <span className="mono-num">{art.published_at}</span>}
                <ExternalLink className="h-3 w-3 text-[#71717A] group-hover:text-[#F4F4F5]" />
              </div>
            </a>
          ))}
        </div>

        {/* Direct Deep-Dive Outbound Links */}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <span className="text-[11px] text-[#71717A]">อ่านข้อมูลเชิงลึกเพิ่มเติม:</span>
          {thesis.quick_links.map((ql) => (
            <a
              key={ql.label}
              href={ql.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded border border-[#27272A] bg-[#111113] px-2 py-0.5 text-[11px] text-[#D4D4D8] hover:border-[#52525B] hover:text-white transition"
            >
              {ql.label}
              <ExternalLink className="h-2.5 w-2.5 text-[#71717A]" />
            </a>
          ))}
        </div>
      </div>
    </div>
  );
}
