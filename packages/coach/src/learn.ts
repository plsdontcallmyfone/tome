// Pure parts of what tome learns from real trades (docs/COACH.md, Learning): a trip's return, which
// habits were on it, how much a trader's data counts in shared models, links from trades to ideas, and
// the fingerprint that goes into the devnet commit. No I/O here; services/coach does the reading.
import crypto from "node:crypto";
import { FLAG_KINDS } from "./detect.ts";
import type { FlagKind, Trip } from "./types.ts";
import { Rules } from "./rules.ts";

/** Net return of a closed trip in % of the largest notional it carried (entry price x max size). */
export function tripReturnPct(t: Pick<Trip, "pnl" | "fees" | "entryPx" | "maxSize">): number | null {
  const base = t.entryPx * t.maxSize;
  if (!Number.isFinite(base) || base <= 0) return null;
  return ((t.pnl - t.fees) / base) * 100;
}

/** One 0/1 feature per flag kind: was this habit flagged on the trip. */
export type HabitFeatures = Record<FlagKind, number>;
export function habitFeatures(kindsOnTrip: Iterable<string>): HabitFeatures {
  const on = new Set(kindsOnTrip);
  const f = {} as HabitFeatures;
  for (const k of FLAG_KINDS) f[k] = on.has(k) ? 1 : 0;
  return f;
}

/**
 * How much a trader's data counts in shared models: the conservative rating (mu - 2 phi) mapped to 0..1
 * between a floor and a full mark, scaled by how many rated trades stand behind it (full at minTrades).
 * A new, thin or losing record counts for about nothing.
 */
export function trustWeight(r: { mu: number; phi: number; n?: number } | null, floor: number, full: number, minTrades = 0): number {
  if (!r || full <= floor) return 0;
  const byRating = Math.min(1, Math.max(0, (r.mu - 2 * r.phi - floor) / (full - floor)));
  const byCount = minTrades > 0 ? Math.min(1, (r.n ?? 0) / minTrades) : 1;
  return byRating * byCount;
}

export interface LinkIdea {
  id: string;
  authorId: string;
  visibility: "public" | "private";
  direction: string;
  coins: string[];          // Hyperliquid symbols the idea names
  committedAt: number;      // when its hash was committed (the idea's provable time)
}
export interface TradeLink { tripKey: string; ideaId: string; w: number; matchedBy: "own_idea" | "public_idea" }

const bare = (c: string) => (c.includes(":") ? c.slice(c.indexOf(":") + 1) : c).toUpperCase();

/**
 * Real trades that express an idea: same market and direction, opened after the idea was committed and
 * within maxDays of it. The trader's own ideas link at weight 1; someone else's public idea links at
 * publicWeight (tome cannot know the trader read it). Private ideas of others never link.
 */
export function matchTrips(userId: string, trips: Pick<Trip, "key" | "coin" | "side" | "openedAt" | "partial">[], ideas: LinkIdea[], opts: { maxDays: number; publicWeight: number }): TradeLink[] {
  const out: TradeLink[] = [];
  const window = opts.maxDays * 86_400_000;
  for (const t of trips) {
    if (t.partial) continue;
    for (const i of ideas) {
      const own = i.authorId === userId;
      if (!own && i.visibility !== "public") continue;
      if (i.direction !== t.side) continue;
      if (!i.coins.some((c) => bare(c) === bare(t.coin))) continue;
      if (t.openedAt <= i.committedAt || t.openedAt - i.committedAt > window) continue;
      if (!own && opts.publicWeight <= 0) continue;
      out.push({ tripKey: t.key, ideaId: i.id, w: own ? 1 : opts.publicWeight, matchedBy: own ? "own_idea" : "public_idea" });
    }
  }
  return out;
}

/** The fingerprint of a closed round trip. Only merkle roots of these go on chain. */
export function tripFingerprint(x: { venue: string; network: string; address: string; key: string; coin: string; side: string; openedAt: number; closedAt: number; entryPx: number; exitPx: number | null; maxSize: number; pnl: number; fees: number }): string {
  const canon = JSON.stringify([x.venue, x.network, x.address.toLowerCase(), x.key, x.coin, x.side, x.openedAt, x.closedAt, x.entryPx, x.exitPx, x.maxSize, x.pnl, x.fees]);
  return crypto.createHash("sha256").update(canon).digest("hex");
}

/**
 * Which habits cost this trader money, from their own trips: the average return of trips carrying each
 * flag against the average of all their trips. A kind needs at least minTrips flagged trips to be listed.
 */
export function flagCosts(trips: { key: string; retPct: number }[], kindsByTrip: Map<string, Set<string>>, minTrips = 5): { baselinePct: number | null; kinds: Record<string, { trips: number; avgRetPct: number; vsBaselinePct: number }> } {
  if (trips.length === 0) return { baselinePct: null, kinds: {} };
  const r2 = (x: number) => Math.round(x * 100) / 100;
  const base = trips.reduce((a, t) => a + t.retPct, 0) / trips.length;
  const kinds: Record<string, { trips: number; avgRetPct: number; vsBaselinePct: number }> = {};
  for (const k of FLAG_KINDS) {
    const hit = trips.filter((t) => kindsByTrip.get(t.key)?.has(k));
    if (hit.length < minTrips) continue;
    const avg = hit.reduce((a, t) => a + t.retPct, 0) / hit.length;
    kinds[k] = { trips: hit.length, avgRetPct: r2(avg), vsBaselinePct: r2(avg - base) };
  }
  return { baselinePct: r2(base), kinds };
}

export interface RuleChange { rule: keyof Rules; from: unknown; to: unknown }
/** A proposal merged onto the current rules; a field set to null in the proposal removes that rule. */
export function mergeRules(current: Rules, proposed: Record<string, unknown>): { merged: Rules; changes: RuleChange[] } {
  const next: Record<string, unknown> = { ...current };
  const changes: RuleChange[] = [];
  for (const [k, v] of Object.entries(proposed)) {
    const from = (current as Record<string, unknown>)[k];
    if (v === null || v === undefined) { if (from !== undefined) { delete next[k]; changes.push({ rule: k as keyof Rules, from, to: null }); } continue; }
    if (JSON.stringify(from) === JSON.stringify(v)) continue;
    next[k] = v;
    changes.push({ rule: k as keyof Rules, from: from ?? null, to: v });
  }
  return { merged: Rules.parse(next), changes };
}

/** Sentence-case labels for each rule, shared by the chat card and the Coach page. */
export const RULE_LABELS: Record<keyof Rules, { label: string; unit: string }> = {
  maxLeverage: { label: "Highest leverage", unit: "x" },
  maxRiskPctAtStop: { label: "Most risked per trade", unit: "% of equity" },
  stopRequiredWithinMin: { label: "Stop must be set within", unit: "minutes" },
  maxPositionPctEquity: { label: "Largest position", unit: "% of equity" },
  dailyLossLimitUsd: { label: "Daily loss limit", unit: "USD" },
  maxTradesPerDay: { label: "Most trades a day", unit: "trades" },
  coolOffAfterLosses: { label: "Pause after losses in a row", unit: "losses" },
  coolOffMinutes: { label: "Pause length", unit: "minutes" },
  allowedMarkets: { label: "Only these markets", unit: "" },
  eventBlackoutMin: { label: "Nothing new before FOMC or CPI", unit: "minutes" },
  minHoldMin: { label: "Shortest hold", unit: "minutes" },
  maxHoldHoursLosing: { label: "Close a loser after", unit: "hours" },
};
