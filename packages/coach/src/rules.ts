// The user's own rules ("teach tome"). Every field is optional: when a rule is not set, the detector
// uses the admin-editable default from the config table (coach.default_*) and says so in its line.
import { z } from "zod";

export const Rules = z.object({
  maxLeverage: z.number().positive().optional().describe("highest leverage, position or notional / equity"),
  maxRiskPctAtStop: z.number().positive().optional().describe("most of equity lost if the stop is hit, in %; no stop counts the whole position"),
  stopRequiredWithinMin: z.number().nonnegative().optional().describe("minutes after opening by which a stop must be on the venue"),
  maxPositionPctEquity: z.number().positive().optional().describe("largest single position (or same-direction correlated group) as % of equity"),
  dailyLossLimitUsd: z.number().positive().optional().describe("stop opening trades after losing this much in a UTC day"),
  maxTradesPerDay: z.number().int().positive().optional(),
  coolOffAfterLosses: z.number().int().positive().optional().describe("losses in a row that start a cool-off"),
  coolOffMinutes: z.number().positive().optional(),
  allowedMarkets: z.array(z.string()).optional().describe("only trade these coins"),
  eventBlackoutMin: z.number().nonnegative().optional().describe("no new or larger positions this many minutes before FOMC or CPI"),
  minHoldMin: z.number().nonnegative().optional(),
  maxHoldHoursLosing: z.number().positive().optional().describe("close a losing position after this many hours"),
});
export type Rules = z.infer<typeof Rules>;

/** Detector constants and rule defaults, loaded from config (coach.*). */
export interface CoachConfig {
  defaultMaxLeverage: number;
  defaultMaxRiskPct: number;
  defaultStopGraceMin: number;
  defaultMaxPositionPct: number;
  defaultMaxTradesPerDay: number;
  defaultCoolOffLosses: number;
  defaultCoolOffMin: number;
  defaultEventWindowMin: number;
  revengeWindowMin: number;
  revengeSizeMult: number;
  overtradingBaselineMult: number;
  overtradingMinDays: number;
  stopWidenMinPct: number;
  chasingKVol: number;
  chasingLookbackMin: number;
  fundingMaxDailyPct: number;
  fundingMinHours: number;
  concentrationMaxPct: number;
  correlatedGroups: string[][];
  dispositionMinTrips: number;
  dispositionRatio: number;
  highSeverityMult: number;
}

/** config key (without the coach. prefix) for every CoachConfig field. */
export const CONFIG_KEYS: Record<keyof CoachConfig, string> = {
  defaultMaxLeverage: "default_max_leverage",
  defaultMaxRiskPct: "default_max_risk_pct",
  defaultStopGraceMin: "default_stop_grace_min",
  defaultMaxPositionPct: "default_max_position_pct",
  defaultMaxTradesPerDay: "default_max_trades_per_day",
  defaultCoolOffLosses: "default_cool_off_losses",
  defaultCoolOffMin: "default_cool_off_min",
  defaultEventWindowMin: "default_event_window_min",
  revengeWindowMin: "revenge_window_min",
  revengeSizeMult: "revenge_size_mult",
  overtradingBaselineMult: "overtrading_baseline_mult",
  overtradingMinDays: "overtrading_min_days",
  stopWidenMinPct: "stop_widen_min_pct",
  chasingKVol: "chasing_k_vol",
  chasingLookbackMin: "chasing_lookback_min",
  fundingMaxDailyPct: "funding_max_daily_pct",
  fundingMinHours: "funding_min_hours",
  concentrationMaxPct: "concentration_max_pct",
  correlatedGroups: "correlated_groups",
  dispositionMinTrips: "disposition_min_trips",
  dispositionRatio: "disposition_ratio",
  highSeverityMult: "high_severity_mult",
};

/** A threshold: the user's rule when set, else the config default. `rule` names the rule only when it is the user's. */
export function threshold(rules: Rules, name: keyof Rules, fallback: number): { value: number; rule: string | null } {
  const v = rules[name];
  return typeof v === "number" ? { value: v, rule: name } : { value: fallback, rule: null };
}
