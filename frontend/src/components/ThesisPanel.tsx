"use client";

import React, { useEffect, useState } from "react";
import { ExternalLink, RefreshCw } from "lucide-react";
import type { StockThesis } from "@/lib/types";
import { api, openExternalLink } from "@/lib/api";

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
      .catch(() => {})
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
    return <div className="py-2 text-[12px] text-[#8E8C85]">กำลังโหลดข้อมูล {ticker}...</div>;
  }

  if (!thesis) return null;

  return (
    <div className="space-y-3 text-[13px]" onClick={(e) => e.stopPropagation()}>
      <div className="flex items-start justify-between gap-2">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-[#4CC38A]/15 px-2.5 py-0.5 text-[11px] font-medium text-[#4CC38A]">
              {thesis.stance}
            </span>
            <span className="text-[12px] text-[#8E8C85]">{thesis.theme}</span>
          </div>
          {!compact && <p className="text-[#C5C2BA] leading-relaxed">{thesis.summary}</p>}
        </div>

        <button
          onClick={handleScrapeFresh}
          disabled={refreshing}
          className="inline-flex items-center gap-1 rounded-xl border border-white/[0.08] bg-[#151615] px-2.5 py-1.5 text-[11px] text-[#C5C2BA] hover:text-[#F3F2EE] shrink-0"
        >
          <RefreshCw className={`h-3 w-3 ${refreshing ? "animate-spin" : ""}`} />
          ข่าวล่าสุด
        </button>
      </div>

      {!compact && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[12px]">
          <ul className="space-y-1 text-[#C5C2BA]">
            {thesis.bull_points.slice(0, 2).map((b, i) => (
              <li key={i} className="flex items-start gap-1.5">
                <span className="text-[#4CC38A] font-mono">+</span>
                <span>{b}</span>
              </li>
            ))}
          </ul>
          <ul className="space-y-1 text-[#C5C2BA]">
            {thesis.risk_points.slice(0, 2).map((r, i) => (
              <li key={i} className="flex items-start gap-1.5">
                <span className="text-[#E87166] font-mono">−</span>
                <span>{r}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="divide-y divide-white/[0.06] rounded-xl border border-white/[0.06] bg-[#151615]">
        {thesis.articles.slice(0, compact ? 3 : 5).map((art, i) => (
          <a
            key={i}
            href={art.url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => {
              if (api.isNativeAndroid()) {
                e.preventDefault();
                openExternalLink(art.url);
              }
            }}
            className="flex items-center justify-between gap-2 px-3 py-2.5 hover:bg-white/[0.03] transition"
          >
            <span className="truncate text-[12px] text-[#F3F2EE]">{art.title}</span>
            <ExternalLink className="h-3.5 w-3.5 text-[#8E8C85] shrink-0" />
          </a>
        ))}
      </div>

      <div className="flex flex-wrap gap-1.5">
        {thesis.quick_links.map((ql) => (
          <a
            key={ql.label}
            href={ql.url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => {
              if (api.isNativeAndroid()) {
                e.preventDefault();
                openExternalLink(ql.url);
              }
            }}
            className="inline-flex items-center gap-1 rounded-full border border-white/[0.08] bg-[#151615] px-2.5 py-1 text-[11px] text-[#C5C2BA]"
          >
            {ql.label}
            <ExternalLink className="h-2.5 w-2.5 text-[#8E8C85]" />
          </a>
        ))}
      </div>
    </div>
  );
}
