// The pre-trade check: an order the user is about to place, against their rules and their account.
// Used by the extension before HL's submit and by the wallet approval window. Advisory: the user can go ahead.
import type { Account, CalEvent, Trip } from "./types.ts";
import { threshold, type CoachConfig, type Rules } from "./rules.ts";

export interface OrderDraft {
  coin: string;
  side: "long" | "short";
  notionalUsd: number;      // size x price
  leverage: number;
  entryPx: number;
  stopPx?: number;
  reduceOnly?: boolean;
}

export interface CheckHistory { now: number; trips: Trip[]; events: CalEvent[] }

export interface Check {
  rule: string;             // the Rules field, or a default's name
  yours: boolean;           // the user's own rule (false: a tome default)
  ok: boolean;
  evidence: Record<string, number | string | boolean>;
}

const r2 = (x: number) => Math.round(x * 100) / 100;
const MIN = 60_000;
const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10);

export function checkOrder(d: OrderDraft, rules: Rules, cfg: CoachConfig, account: Account | null, h: CheckHistory): { ok: boolean; checks: Check[] } {
  const checks: Check[] = [];
  const add = (rule: string, yours: boolean, ok: boolean, evidence: Check["evidence"]) => checks.push({ rule, yours, ok, evidence });
  if (d.reduceOnly) return { ok: true, checks };   // closing or reducing never breaks a rule
  const equity = account?.equity ?? 0;

  const lev = threshold(rules, "maxLeverage", cfg.defaultMaxLeverage);
  add("maxLeverage", lev.rule !== null, d.leverage <= lev.value, { leverage: d.leverage, limit: lev.value });

  if (equity > 0) {
    const risk = threshold(rules, "maxRiskPctAtStop", cfg.defaultMaxRiskPct);
    const valid = d.stopPx !== undefined && (d.side === "long" ? d.stopPx < d.entryPx : d.stopPx > d.entryPx);
    const atRisk = valid ? (Math.abs(d.entryPx - d.stopPx!) / d.entryPx) * d.notionalUsd : d.notionalUsd;
    const pct = (atRisk / equity) * 100;
    add("maxRiskPctAtStop", risk.rule !== null, pct <= risk.value, { riskPct: r2(pct), limitPct: risk.value, riskUsd: r2(atRisk), hasStop: valid });

    const pos = threshold(rules, "maxPositionPctEquity", cfg.defaultMaxPositionPct);
    const existing = account!.positions.find((p) => p.coin === d.coin);
    const same = existing && (existing.szi > 0) === (d.side === "long") ? existing.positionValue : 0;
    const pp = ((same + d.notionalUsd) / equity) * 100;
    add("maxPositionPctEquity", pos.rule !== null, pp <= pos.value, { pctOfEquity: r2(pp), limitPct: pos.value });
  }

  add("stopRequired", rules.stopRequiredWithinMin !== undefined, d.stopPx !== undefined, { hasStop: d.stopPx !== undefined });

  if (rules.allowedMarkets) add("allowedMarkets", true, rules.allowedMarkets.includes(d.coin), { coin: d.coin, allowed: rules.allowedMarkets.join(", ") });

  const win = threshold(rules, "eventBlackoutMin", cfg.defaultEventWindowMin);
  const ev = h.events.find((e) => e.at >= h.now && e.at - h.now <= win.value * MIN);
  add("eventBlackoutMin", win.rule !== null, !ev, ev ? { event: ev.name, minutesBefore: Math.round((ev.at - h.now) / MIN), windowMin: win.value } : { windowMin: win.value });

  const closedToday = h.trips.filter((t) => t.closedAt !== null && dayOf(t.closedAt) === dayOf(h.now));
  if (rules.dailyLossLimitUsd !== undefined) {
    const pnl = closedToday.reduce((s, t) => s + t.pnl - t.fees, 0);
    add("dailyLossLimitUsd", true, pnl > -rules.dailyLossLimitUsd, { lossTodayUsd: r2(Math.max(0, -pnl)), limitUsd: rules.dailyLossLimitUsd });
  }

  const per = threshold(rules, "maxTradesPerDay", cfg.defaultMaxTradesPerDay);
  const opened = h.trips.filter((t) => dayOf(t.openedAt) === dayOf(h.now)).length;
  add("maxTradesPerDay", per.rule !== null, opened + 1 <= per.value, { tradesToday: opened, limit: per.value });

  const coolN = threshold(rules, "coolOffAfterLosses", cfg.defaultCoolOffLosses);
  const coolMin = threshold(rules, "coolOffMinutes", cfg.defaultCoolOffMin);
  const recent = h.trips.filter((t) => t.closedAt !== null && !t.partial).sort((a, b) => b.closedAt! - a.closedAt!);
  let streak = 0;
  for (const t of recent) { if (t.pnl - t.fees < 0) streak++; else break; }
  const since = recent[0] ? (h.now - recent[0].closedAt!) / MIN : Infinity;
  const cooling = streak >= coolN.value && since < coolMin.value;
  add("coolOff", coolN.rule !== null || coolMin.rule !== null, !cooling, { lossesInARow: streak, coolOffLosses: coolN.value, minutesSinceLastLoss: Number.isFinite(since) ? Math.round(since) : -1, coolOffMin: coolMin.value });

  return { ok: checks.every((c) => c.ok), checks };
}
