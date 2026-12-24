// Sentiment triggers (docs/WORKFLOW-POLISH.md, owner 2026-12-24): "Positive: good news for Anthropic?".
// After a strategy's signals are read, each sentiment trigger looks at the items its signal counted this
// check (new posts or headlines, or those inside the window) and asks Claude, once per item and subject,
// whether the item is positive, negative or neutral for the trigger's subject.
//
// - One call per new item: the answer is cached per (reader kind, item id, subject) in signal_sentiment, so
//   the same headline is never paid for twice, whichever strategy sees it.
// - Capped: at most signals.sentiment_max_per_day calls per strategy per UTC day (signal_sentiment_usage).
//   Past the cap an item stays unclassified, and a trigger with only unclassified items has no reading.
// - Fails closed: no classifier on this server, a refused or broken answer, a failed call: the item stays
//   unclassified. A sentiment is never guessed, and an unclassified item never makes a trigger hold.
// - Only the newest signals.detail_max_items items a reader keeps are judged (the same ones the page shows).
//
// The classifier itself (a Claude call through packages/model, usage recorded on the user's ledger) is
// registered by the API at start (setSentimentClassifier), so this package needs no model client.
import { isSentimentOp, type Signal, type StrategyDraft, type Trigger } from "@tome/core";
import { q, one } from "@tome/db";
import { realDeps, type Deps } from "./deps.ts";
import type { Item, Reading } from "./readers/types.ts";

export type Sentiment = "positive" | "negative" | "neutral";
export const SENTIMENTS: readonly Sentiment[] = ["positive", "negative", "neutral"];

export interface SentimentInput { userId: string; subject: string; text: string; by?: string; source?: string }
/** One Claude call. Resolves to the reading and the model version it came from (model id and prompt hash); throws on any failure. */
export type Classifier = (x: SentimentInput) => Promise<{ sentiment: Sentiment; model: string }>;

let registered: Classifier | null = null;
/** The API sets the real classifier at start; tests set a stub. Null switches classification off (everything stays unclassified). */
export function setSentimentClassifier(c: Classifier | null): void { registered = c; }

export interface SentimentStore {
  get(reader: string, itemId: string, subject: string): Promise<Sentiment | null>;
  put(reader: string, itemId: string, subject: string, s: Sentiment, model: string): Promise<void>;
  /** Count one classification for `scope` today, only while fewer than `max` were made. False at the cap. */
  claim(scope: string, max: number): Promise<boolean>;
}

export const dbSentimentStore: SentimentStore = {
  async get(reader, itemId, subject) {
    return (await one<{ sentiment: Sentiment }>("select sentiment from signal_sentiment where reader = $1 and item_id = $2 and subject = $3", [reader, itemId, subject]))?.sentiment ?? null;
  },
  async put(reader, itemId, subject, s, model) {
    await q(
      `insert into signal_sentiment (reader, item_id, subject, sentiment, model) values ($1,$2,$3,$4,$5)
       on conflict (reader, item_id, subject) do update set sentiment = $4, model = $5, classified_at = now()`,
      [reader, itemId, subject, s, model],
    );
  },
  async claim(scope, max) {
    if (!(max > 0)) return false;
    // one statement: two ticks racing for the last call of the day cannot both get it
    const r = await one(
      `insert into signal_sentiment_usage (scope, day, calls) values ($1, (now() at time zone 'utc')::date, 1)
       on conflict (scope, day) do update set calls = signal_sentiment_usage.calls + 1 where signal_sentiment_usage.calls < $2
       returning calls`,
      [scope, max],
    );
    return Boolean(r);
  },
};

/** Why a trigger has no sentiment reading, when it has none. */
export type NoReading = "cap" | "no_classifier" | "error";
/** What a sentiment trigger saw this check: counts by reading over the items its signal counted. */
export interface SentimentTally { positive: number; negative: number; neutral: number; unclassified: number; subject: string; reason: NoReading | null }

/** The subject a trigger judges for: its own, else the signal's topic (about, query) or account. */
export function subjectOf(t: Trigger, sig: Signal | undefined): string {
  const p = (sig?.params ?? {}) as Record<string, unknown>;
  const pick = [t.subject, p.about, p.query, p.handle, sig?.label].find((v) => typeof v === "string" && v.trim());
  return String(pick ?? t.label).trim().slice(0, 120);
}
const subjectKey = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
const readerOf = (item: Item, sig: Signal | undefined) => String(item.source ?? sig?.kind ?? "unknown");

export interface JudgeOptions {
  /** the strategy: the daily cap is counted per strategy */
  scope: string;
  userId: string;
  classify?: Classifier | null;
  store?: SentimentStore;
  deps?: Pick<Deps, "cfg">;
}

/**
 * Judge the items behind every sentiment trigger of `draft`. Sets `sentiment` on the readings' detail items
 * (and narrows `match` to the items whose reading satisfies one of the signal's sentiment triggers), and
 * returns a tally per trigger id. Triggers whose signal did not read are left out (they are missing anyway).
 */
export async function judgeSentiment(draft: StrategyDraft, readings: Record<string, Reading>, o: JudgeOptions): Promise<Record<string, SentimentTally>> {
  const triggers = draft.triggers.filter((t) => isSentimentOp(t.op));
  if (triggers.length === 0) return {};
  const classify = o.classify === undefined ? registered : o.classify;
  const store = o.store ?? dbSentimentStore;
  const deps = o.deps ?? realDeps;
  const max = Number(await deps.cfg<number>("sentiment_max_per_day"));
  const maxChars = Number(await deps.cfg<number>("sentiment_max_chars"));
  const out: Record<string, SentimentTally> = {};
  // which items of a signal satisfy at least one of its sentiment triggers (for `match`)
  const hits = new Map<string, Set<Item>>();
  for (const t of triggers) {
    const r = readings[t.signal];
    if (!r || !r.ok) continue;
    const sig = draft.signals.find((s) => s.id === t.signal);
    const subject = subjectOf(t, sig);
    const key = subjectKey(subject);
    const tally: SentimentTally = { positive: 0, negative: 0, neutral: 0, unclassified: 0, subject, reason: null };
    const want: Sentiment = t.op === "sentiment_positive" ? "positive" : "negative";
    const set = hits.get(t.signal) ?? new Set<Item>();
    hits.set(t.signal, set);
    for (const item of r.detail?.items ?? []) {
      // only what the signal counted this check; an item without an id cannot be cached, so it is not paid for
      if (item.match !== true || !item.id) continue;
      const reader = readerOf(item, sig);
      let s = await store.get(reader, item.id, key);
      if (!s) {
        if (!classify) tally.reason ??= "no_classifier";
        else if (!(await store.claim(o.scope, max))) tally.reason ??= "cap";
        else {
          try {
            const got = await classify({ userId: o.userId, subject, text: item.title.slice(0, Math.max(1, maxChars)), by: item.by, source: reader });
            if (!SENTIMENTS.includes(got.sentiment)) throw new Error("not a sentiment");
            s = got.sentiment;
            await store.put(reader, item.id, key, s, got.model);
          } catch {
            tally.reason ??= "error";
          }
        }
      }
      if (!s) { tally.unclassified++; continue; }
      tally[s]++;
      item.sentiment = s;
      if (s === want) set.add(item);
    }
    out[t.id] = tally;
  }
  // a signal with sentiment triggers: the matching items are the counted ones that read the way a trigger asks
  for (const [signalId, set] of hits) {
    const r = readings[signalId];
    if (!r || !r.ok) continue;
    for (const item of r.detail?.items ?? []) if (item.match === true) item.match = set.has(item);
  }
  return out;
}

/**
 * Does a sentiment trigger hold? True when at least `value` (default 1) counted items read its way; null
 * (no reading) when none do and some could not be classified; false otherwise.
 */
export function sentimentMet(t: Trigger, tally: SentimentTally | undefined): boolean | null {
  if (!tally) return null;
  const n = t.op === "sentiment_positive" ? tally.positive : tally.negative;
  if (n >= Math.max(1, t.value ?? 1)) return true;
  return tally.unclassified > 0 ? null : false;
}
