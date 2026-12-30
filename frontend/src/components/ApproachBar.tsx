"use client";

import React from "react";
import { INVESTMENT_APPROACHES, normalizeApproachId } from "@/lib/approaches";

interface Props {
  activePreset: string;
  busy?: boolean;
  onSelect: (approachId: string) => void;
}

export default function ApproachBar({ activePreset, busy = false, onSelect }: Props) {
  const activeId = normalizeApproachId(activePreset);
  return (
    <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
      {INVESTMENT_APPROACHES.map((a) => {
        const active = activeId === a.id;
        return (
          <button
            key={a.id}
            type="button"
            disabled={busy}
            onClick={() => onSelect(a.id)}
            className={`rounded-full px-3.5 py-1.5 text-[13px] font-medium whitespace-nowrap transition shrink-0 ${
              active
                ? "bg-[#F3F2EE] text-[#0D0E0D]"
                : "border border-white/[0.08] bg-[#151615] text-[#8E8C85] hover:text-[#F3F2EE]"
            }`}
          >
            {a.label}
          </button>
        );
      })}
    </div>
  );
}
