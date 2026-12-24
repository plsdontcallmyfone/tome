// Pure trigger evaluation: given the current readings and the previous tick's readings, decide which
// triggers are met and which actions are due. An action is due when every trigger it waits on is met
// and none of their readings is missing: all the triggers, unless the action names its own (`when`).
// A strategy without branches therefore fires only when EVERY trigger is met.
import { isSentimentOp, type StrategyDraft, type Trigger } from "@tome/core";
import type { Reading } from "./read.ts";
import { sentimentMet, type SentimentTally } from "./sentiment.ts";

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
    // read through sentimentMet with the tally of the check (evaluate does this); without one there is no reading
    case "sentiment_positive":
    case "sentiment_negative": return null;
  }
}

/** `sentiment`: the tally per sentiment trigger id from judgeSentiment (sentiment.ts); a sentiment trigger without one has no reading. */
export function evaluate(draft: StrategyDraft, readings: Record<string, Reading>, prev: TickState | null, history?: History, sentiment: Record<string, SentimentTally> = {}) {
  const values: Record<string, number> = {};
  const missing: Record<string, string> = {};
  for (const [id, r] of Object.entries(readings)) {
    if (r.ok) values[id] = r.value; else missing[id] = r.reason;
  }
  const met: Record<string, boolean | null> = {};
  for (const t of draft.triggers) {
    met[t.id] = isSentimentOp(t.op) ? (values[t.signal] === undefined ? null : sentimentMet(t, sentiment[t.id])) : triggerMet(t, values[t.signal], prev?.values[t.signal], history);
  }
  // ids of the actions whose own triggers all hold; an id that is not a trigger never holds
  const due = draft.actions.filter((a) => (a.when?.length ? a.when : draft.triggers.map((t) => t.id)).every((id) => met[id] === true)).map((a) => a.id);
  // a watch has no actions, so nothing is ever due: it fires when its triggers hold, and the engine only alerts
  const fired = draft.watch ? draft.triggers.length > 0 && draft.triggers.every((t) => met[t.id] === true) : due.length > 0;
  return { values, missing, met, due, fired };
}
