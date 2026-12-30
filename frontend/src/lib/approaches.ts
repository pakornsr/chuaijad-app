import type { StrategySettings } from "./types";

export interface InvestmentApproach {
  id: string;
  label: string;
  shortTag: string;
  growth_weight: number;
  value_weight: number;
  quality_weight: number;
  drift_threshold_pct: number;
  max_position_weight_pct: number;
  min_position_weight_pct: number;
  max_sector_weight_pct: number;
  target_cash_pct: number;
  overheated_value_floor: number;
  breakdown_growth_floor: number;
  breakdown_quality_floor: number;
}

export const INVESTMENT_APPROACHES: InvestmentApproach[] = [
  {
    id: "vi_growth",
    label: "VI + Growth",
    shortTag: "G45 · V45 · Q10",
    growth_weight: 0.45,
    value_weight: 0.45,
    quality_weight: 0.1,
    drift_threshold_pct: 4.5,
    max_position_weight_pct: 18.0,
    min_position_weight_pct: 3.0,
    max_sector_weight_pct: 45.0,
    target_cash_pct: 5.0,
    overheated_value_floor: 32.0,
    breakdown_growth_floor: 32.0,
    breakdown_quality_floor: 35.0,
  },
  {
    id: "deep_vi",
    label: "VI คุ้มค่า",
    shortTag: "G20 · V60 · Q20",
    growth_weight: 0.2,
    value_weight: 0.6,
    quality_weight: 0.2,
    drift_threshold_pct: 4.0,
    max_position_weight_pct: 16.0,
    min_position_weight_pct: 3.0,
    max_sector_weight_pct: 40.0,
    target_cash_pct: 8.0,
    overheated_value_floor: 38.0,
    breakdown_growth_floor: 24.0,
    breakdown_quality_floor: 40.0,
  },
  {
    id: "hyper_growth",
    label: "Growth",
    shortTag: "G65 · V20 · Q15",
    growth_weight: 0.65,
    value_weight: 0.2,
    quality_weight: 0.15,
    drift_threshold_pct: 5.5,
    max_position_weight_pct: 22.0,
    min_position_weight_pct: 3.0,
    max_sector_weight_pct: 55.0,
    target_cash_pct: 3.0,
    overheated_value_floor: 22.0,
    breakdown_growth_floor: 40.0,
    breakdown_quality_floor: 30.0,
  },
  {
    id: "quality_moat",
    label: "Quality",
    shortTag: "G30 · V30 · Q40",
    growth_weight: 0.3,
    value_weight: 0.3,
    quality_weight: 0.4,
    drift_threshold_pct: 5.0,
    max_position_weight_pct: 18.0,
    min_position_weight_pct: 3.0,
    max_sector_weight_pct: 45.0,
    target_cash_pct: 5.0,
    overheated_value_floor: 30.0,
    breakdown_growth_floor: 28.0,
    breakdown_quality_floor: 48.0,
  },
  {
    id: "defensive_core",
    label: "มั่นคง",
    shortTag: "G20 · V40 · Q40",
    growth_weight: 0.2,
    value_weight: 0.4,
    quality_weight: 0.4,
    drift_threshold_pct: 4.0,
    max_position_weight_pct: 14.0,
    min_position_weight_pct: 3.0,
    max_sector_weight_pct: 35.0,
    target_cash_pct: 10.0,
    overheated_value_floor: 36.0,
    breakdown_growth_floor: 22.0,
    breakdown_quality_floor: 45.0,
  },
];

export function normalizeApproachId(preset: string | undefined): string {
  if (!preset || preset === "balanced_garp") return "vi_growth";
  if (preset === "deep_value_growth") return "deep_vi";
  if (preset === "quality_growth") return "hyper_growth";
  return INVESTMENT_APPROACHES.some((a) => a.id === preset) ? preset : "vi_growth";
}

export function getApproachById(preset: string | undefined): InvestmentApproach {
  const id = normalizeApproachId(preset);
  return INVESTMENT_APPROACHES.find((a) => a.id === id) || INVESTMENT_APPROACHES[0];
}

export function applyApproachToSettings(
  current: StrategySettings,
  approachId: string
): StrategySettings {
  const a = getApproachById(approachId);
  return {
    ...current,
    preset: a.id,
    growth_weight: a.growth_weight,
    value_weight: a.value_weight,
    quality_weight: a.quality_weight,
    drift_threshold_pct: a.drift_threshold_pct,
    max_position_weight_pct: a.max_position_weight_pct,
    min_position_weight_pct: a.min_position_weight_pct,
    max_sector_weight_pct: a.max_sector_weight_pct,
    target_cash_pct: a.target_cash_pct,
    overheated_value_floor: a.overheated_value_floor,
    breakdown_growth_floor: a.breakdown_growth_floor,
    breakdown_quality_floor: a.breakdown_quality_floor,
  };
}
