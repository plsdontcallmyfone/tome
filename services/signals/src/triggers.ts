// Pure trigger evaluation: given the current readings and the previous tick's readings, decide which
// triggers are met. A strategy fires only when EVERY trigger is met and no reading is missing.
import type { StrategyDraft, Trigger } from "@tome/core";
import type { Reading } from "./read.ts";

export interface TickState {
  values: Record<string, number>; // signal id -> value
  at: number;
}

export interface History {
  /** value of the signal `secsAgo` seconds ago, or null when unknown */
  valueAt(signalId: string, secsAgo: number): number | null;
}

export function triggerMet(t: Trigger, now: number | undefined, prev: number | undefined, history?: History): boolean | null {
  if (now === undefined) return null;
  const v = t.value ?? 0;
  switch (t.op) {
    case "lt": return now < v;
    case "lte": return now <= v;
    case "gt": return now > v;
    case "gte": return now >= v;
    case "crosses_above": return prev === undefined ? false : prev <= v && now > v;
    case "crosses_below": return prev === undefined ? false : prev >= v && now < v;
    case "change_pct_gte":
    case "change_pct_lte": {
      const past = history?.valueAt(t.signal, t.windowSecs ?? 0) ?? null;
      if (past === null || past === 0) return null;
      const ch = ((now - past) / Math.abs(past)) * 100;
      return t.op === "change_pct_gte" ? ch >= v : ch <= v;
    }
    case "event": return now > 0;
  }
}

export function evaluate(draft: StrategyDraft, readings: Record<string, Reading>, prev: TickState | null, history?: History) {
  const values: Record<string, number> = {};
  const missing: Record<string, string> = {};
  for (const [id, r] of Object.entries(readings)) {
    if (r.ok) values[id] = r.value; else missing[id] = r.reason;
  }
  const met: Record<string, boolean | null> = {};
  for (const t of draft.triggers) met[t.id] = triggerMet(t, values[t.signal], prev?.values[t.signal], history);
  const fired = draft.triggers.every((t) => met[t.id] === true);
  return { values, missing, met, fired };
}
