// Sentiment triggers and the item fields the workflow page reads (docs/WORKFLOW-POLISH.md). No network, no
// database, no model: an in-memory store and a stubbed classifier.
import { test, expect } from "vitest";
import { StrategyDraft } from "@tome/core";
import { evaluate, judgeSentiment, readSignal, sentimentMet, subjectOf, type Classifier, type Reading, type SentimentStore } from "../src/index.ts";
import { toTweet, tweetItem } from "../src/readers/x.ts";
import { fakeDeps } from "./helpers.ts";

function memStore(): SentimentStore & { rows: Map<string, string>; calls: Map<string, number> } {
  const rows = new Map<string, string>(), calls = new Map<string, number>();
  return {
    rows, calls,
    async get(r, i, s) { return (rows.get(`${r}|${i}|${s}`) as any) ?? null; },
    async put(r, i, s, v) { rows.set(`${r}|${i}|${s}`, v); },
    async claim(scope, max) { const n = calls.get(scope) ?? 0; if (n >= max) return false; calls.set(scope, n + 1); return true; },
  };
}
const cfg = (max: number) => ({ cfg: async <T>(k: string) => ({ sentiment_max_per_day: max, sentiment_max_chars: 1000 } as any)[k] as T });

const draft = StrategyDraft.parse({
  name: "AP", thesis: "news",
  signals: [{ id: "n", kind: "news", label: "Anthropic headlines", params: { query: "anthropic" } }],
  triggers: [
    { id: "good", signal: "n", op: "sentiment_positive", label: "Good news for Anthropic?" },
    { id: "bad", signal: "n", op: "sentiment_negative", subject: "OpenAI", label: "Bad news for OpenAI?" },
  ],
  actions: [
    { id: "buy", venue: "hyperliquid", kind: "open", market: "ETH", side: "long", size: { usd: 5 }, leverage: 1, when: ["good"], label: "Long" },
    { id: "sell", venue: "hyperliquid", kind: "open", market: "BTC", side: "short", size: { usd: 5 }, leverage: 1, when: ["bad"], label: "Short" },
  ],
  limits: { budgetUsd: 20, maxPerTradeUsd: 10, maxLeverage: 2, maxRuns: 1 },
});
const item = (id: string, title: string, match = true) => ({ id, title, by: "CoinDesk", at: "2026-12-24T10:00:00.000Z", source: "news", match });
const readings = (): Record<string, Reading> => ({ n: { ok: true, value: 2, unit: "count", at: 1, source: "rss", detail: { items: [item("1", "Anthropic wins"), item("2", "OpenAI sued"), item("3", "old", false)] } } });

test("the schema takes sentiment ops on news and x_posts only, with an optional subject", () => {
  expect(draft.triggers[1]!.subject).toBe("OpenAI");
  const bad = StrategyDraft.safeParse({ ...draft, signals: [{ id: "n", kind: "price", label: "ETH", params: { market: "ETH" } }] });
  expect(bad.success).toBe(false);
  expect(JSON.stringify(bad.error?.issues)).toMatch(/needs a news or x_posts signal/);
});

test("subjects: the trigger's own, else the signal's topic, query or handle", () => {
  expect(subjectOf(draft.triggers[0]!, draft.signals[0])).toBe("anthropic");
  expect(subjectOf(draft.triggers[1]!, draft.signals[0])).toBe("OpenAI");
  expect(subjectOf({ id: "t", signal: "x", op: "sentiment_positive", label: "L" }, { id: "x", kind: "x_posts", label: "AP", params: { handle: "AP" } })).toBe("AP");
});

test("judge: one call per counted item and subject, cached, tallied, and match narrowed to items read the trigger's way", async () => {
  const store = memStore();
  const seen: string[] = [];
  const classify: Classifier = async (x) => { seen.push(`${x.subject}:${x.text}`); return { sentiment: x.text.includes("wins") === (x.subject === "anthropic") ? "positive" : "negative", model: "stub" }; };
  const r = readings();
  const t = await judgeSentiment(draft, r, { scope: "s1", userId: "u", classify, store, deps: cfg(10) });
  // two subjects x two counted items; the uncounted item is never sent
  expect(seen.sort()).toEqual(["OpenAI:Anthropic wins", "OpenAI:OpenAI sued", "anthropic:Anthropic wins", "anthropic:OpenAI sued"].sort());
  expect(t.good).toMatchObject({ positive: 1, negative: 1, unclassified: 0, subject: "anthropic", reason: null });
  expect(t.bad).toMatchObject({ positive: 1, negative: 1, subject: "OpenAI" });
  const items = (r.n as any).detail.items;
  // "Anthropic wins" is good for Anthropic and bad for OpenAI; "OpenAI sued" reads neither way the triggers ask with this stub
  expect(items.map((i: any) => i.match)).toEqual([true, false, false]);
  const e = evaluate(draft, r, null, undefined, t);
  expect(e.met).toEqual({ good: true, bad: true });
  expect(e.due.sort()).toEqual(["buy", "sell"]);
  // cached: the same items again cost nothing
  await judgeSentiment(draft, readings(), { scope: "s2", userId: "u", classify, store, deps: cfg(10) });
  expect(seen).toHaveLength(4);
  expect(store.calls.get("s2")).toBeUndefined();
});

test("the daily cap, no classifier and a failing classifier all leave items unclassified: no reading, never a guess", async () => {
  const store = memStore();
  const ok: Classifier = async () => ({ sentiment: "positive", model: "stub" });
  const capped = await judgeSentiment(draft, readings(), { scope: "s", userId: "u", classify: ok, store, deps: cfg(1) });
  expect(capped.good).toMatchObject({ positive: 1, unclassified: 1, reason: "cap" });
  expect(capped.bad).toMatchObject({ unclassified: 2, reason: "cap" });
  expect(sentimentMet(draft.triggers[0]!, capped.good)).toBe(true);
  expect(sentimentMet(draft.triggers[1]!, capped.bad)).toBeNull();
  const none = await judgeSentiment(draft, readings(), { scope: "z", userId: "u", classify: null, store: memStore(), deps: cfg(10) });
  expect(none.good).toMatchObject({ unclassified: 2, reason: "no_classifier" });
  const broken = await judgeSentiment(draft, readings(), { scope: "z", userId: "u", classify: async () => ({ sentiment: "maybe" as any, model: "stub" }), store: memStore(), deps: cfg(10) });
  expect(broken.good).toMatchObject({ unclassified: 2, reason: "error" });
  const e = evaluate(draft, readings(), null, undefined, none);
  expect(e.met).toEqual({ good: null, bad: null });
  expect(e.fired).toBe(false);
  // nothing counted: plainly false
  const empty: Record<string, Reading> = { n: { ok: true, value: 0, unit: "count", at: 1, source: "rss", detail: { items: [item("9", "old", false)] } } };
  const t = await judgeSentiment(draft, empty, { scope: "e", userId: "u", classify: ok, store: memStore(), deps: cfg(10) });
  expect(evaluate(draft, empty, null, undefined, t).met).toEqual({ good: false, bad: false });
});

test("news items carry id, source and match (the headlines counted this check)", async () => {
  const deps = fakeDeps(Date.parse("2026-11-09T21:10:00Z"));
  const r = await readSignal({ id: "n", kind: "news", label: "n", params: { query: "bitcoin", windowMins: 1440 } }, { deps });
  expect(r.ok).toBe(true);
  const items = (r as any).detail?.items ?? [];
  expect(items.length).toBeGreaterThan(0);
  for (const i of items) expect(i).toMatchObject({ source: "news", match: true, id: expect.any(String) });
});

test("X items carry id, source, handle, name and avatar (only from X's image host)", () => {
  const t = toTweet({ id: "42", text: "hello", createdAt: "Mon Nov 09 21:01:51 +0000 2026", author: { userName: "AP", name: "The Associated Press", profilePicture: "https://pbs.twimg.com/a.jpg" } })!;
  expect(tweetItem(t, "", new Set(["42"]))).toMatchObject({ id: "42", source: "x", handle: "AP", by: "@AP", name: "The Associated Press", avatar: "https://pbs.twimg.com/a.jpg", match: true });
  const evil = toTweet({ id: "43", text: "x", createdAt: "Mon Nov 09 21:01:51 +0000 2026", author: { userName: "AP", profilePicture: "javascript:alert(1)" } })!;
  expect(tweetItem(evil)?.avatar).toBeUndefined();
  expect(tweetItem(evil)?.match).toBeUndefined();
});
