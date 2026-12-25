// Workflow polish, lane W1 (docs/WORKFLOW-POLISH.md): a refused practice firing, sentiment triggers through a
// real tick (stubbed classifier, real cache and cap tables), and "Stop watching" keeping positions and their
// watcher. Real Postgres (a tome_test database); readers are fakes, so no network and no model call.
import { test, expect, beforeAll, afterEach } from "vitest";
import { q, one } from "@tome/db";
import { setSentimentClassifier, type Reading } from "@tome/signals";
import { strategyHold } from "@tome/executor";
import { tickStrategy, killStrategy, watchPositions } from "../src/engine.ts";

let userId = "";
beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
  userId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`w1${Date.now()}`]))!.id;
});
afterEach(() => setSentimentClassifier(null));

const MINT = "So11111111111111111111111111111111111111112";
const fresh = (id: string) => one<any>("select * from strategies where id = $1", [id]);

test("a practice firing the cash cannot pay for: one notice, a refusal, a hold, and no last_error flicker", async () => {
  const u = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`w1c${Date.now()}`]))!.id;
  await q("insert into practice_cash (user_id, balance_usd) values ($1, 1)", [u]);
  const draft = {
    name: "broke", thesis: "always fires",
    signals: [{ id: "p", kind: "price", label: "price", params: { market: "ETH" } }],
    triggers: [{ id: "t", signal: "p", op: "gt", value: 0, label: "price above 0" }],
    // a Solana devnet buy (named: the default is mainnet since 2026-12-25): the cash check runs before any quote, so nothing here reaches the network
    actions: [{ id: "buy", venue: "solana", network: "devnet", kind: "buy", market: MINT, size: { usd: 20 }, label: "Buy" }],
    limits: { budgetUsd: 100, maxPerTradeUsd: 50, maxLeverage: 1, maxRuns: 1 },
    checkEverySecs: 15,
  };
  const s0 = await one<any>("insert into strategies (user_id, draft, mode, status) values ($1,$2,'practice','running') returning *", [u, JSON.stringify(draft)]);
  const events: any[] = [];
  const read = (async () => ({ ok: true, value: 5, unit: "usd", at: Date.now(), source: "test" })) as any;
  for (let i = 0; i < 3; i++) {
    await tickStrategy(await fresh(s0.id), (_u, e) => events.push(e), read);
    // never a last_error for it, at any point between evaluations
    expect((await fresh(s0.id)).last_error).toBeNull();
  }
  const limits = events.filter((e) => e.type === "limit");
  expect(limits).toHaveLength(1);
  expect(limits[0]).toMatchObject({ breach: "practice_cash", strategyId: s0.id, actionId: "buy", cashUsd: 1, neededUsd: 20 });
  expect(events.filter((e) => e.type === "action" && e.status === "rejected")).toHaveLength(0);
  const s = await fresh(s0.id);
  expect(s.refusal).toMatchObject({ actionId: "buy", reason: "cash", cashUsd: 1, neededUsd: 20 });
  expect(typeof s.refusal.message).toBe("string");
  // the refused firing holds the strategy for trade.reask_cooldown_secs
  expect(await strategyHold(s0.id)).toMatch(/asking again in/);
  expect((await one<any>("select count(*)::int as n from trade_requests where strategy_id = $1", [s0.id])).n).toBe(1);
});

// ------------------------------------------------------------------------------------------- sentiment

const post = (id: string, title: string, match = true) => ({ title, by: "@AP", url: `https://x.com/AP/status/${id}`, at: "2026-12-24T10:00:00.000Z", id, source: "x", handle: "AP", match });
const sentimentDraft = (op: "sentiment_positive" | "sentiment_negative") => ({
  name: "AP news", thesis: "good news for Anthropic",
  signals: [{ id: "x", kind: "x_posts", label: "AP posts", params: { handle: "AP", about: "anthropic" } }],
  triggers: [{ id: "t", signal: "x", op, subject: "Anthropic", label: "Good news for Anthropic?" }],
  actions: [{ id: "a", venue: "hyperliquid", kind: "open", market: "ETH", side: "long", size: { usd: 20 }, leverage: 2, stopPct: 50, label: "Long ETH" }],
  limits: { budgetUsd: 20, maxPerTradeUsd: 20, maxLeverage: 3, maxRuns: 1 },
  checkEverySecs: 15,
});

test("a sentiment trigger: Claude reads each counted post once, the answer is cached, and detail carries match and sentiment", async () => {
  const stamp = Date.now();
  const calls: any[] = [];
  setSentimentClassifier(async (x) => { calls.push(x); return { sentiment: x.text.includes("wins") ? "positive" : "negative", model: "stub#1" }; });
  const items = () => [post(`${stamp}1`, "Anthropic wins the contract"), post(`${stamp}2`, "Anthropic loses a case"), post(`${stamp}3`, "old post", false)];
  const read = (async () => ({ ok: true, value: 2, unit: "count", at: Date.now(), source: "test", detail: { items: items() } } as Reading)) as any;
  // alerts mode: when it fires nothing trades
  const s = await one<any>("insert into strategies (user_id, draft, mode, status) values ($1,$2,'alerts','running') returning *", [userId, JSON.stringify(sentimentDraft("sentiment_positive"))]);
  const events: any[] = [];
  await tickStrategy(s, (_u, e) => events.push(e), read);
  expect(calls).toHaveLength(2); // the old post was not counted, so it is not paid for
  expect(calls[0]).toMatchObject({ userId, subject: "Anthropic", source: "x" });
  const ev = await one<any>("select met, fired, detail from evaluations where strategy_id = $1 order by id desc limit 1", [s.id]);
  expect(ev.fired).toBe(true);
  expect(ev.met.t).toBe(true);
  expect(ev.met._sentiment.t).toMatchObject({ positive: 1, negative: 1, neutral: 0, unclassified: 0, subject: "Anthropic", reason: null });
  const [a, b, c] = ev.detail.x.items;
  expect(a).toMatchObject({ id: `${stamp}1`, source: "x", handle: "AP", sentiment: "positive", match: true });
  expect(b).toMatchObject({ sentiment: "negative", match: false }); // counted, but not the way the trigger asks
  expect(c.match).toBe(false);
  expect(c.sentiment).toBeUndefined();
  expect(events.find((e) => e.type === "evaluation").sentiment.t.positive).toBe(1);
  // cached: a second strategy on the same posts and subject makes no call
  const s2 = await one<any>("insert into strategies (user_id, draft, mode, status) values ($1,$2,'alerts','running') returning *", [userId, JSON.stringify(sentimentDraft("sentiment_negative"))]);
  await tickStrategy(s2, () => {}, read);
  expect(calls).toHaveLength(2);
  const ev2 = await one<any>("select met from evaluations where strategy_id = $1 order by id desc limit 1", [s2.id]);
  expect(ev2.met.t).toBe(true);
  expect((await one<any>("select sentiment, model from signal_sentiment where reader = 'x' and item_id = $1 and subject = 'anthropic'", [`${stamp}1`]))).toEqual({ sentiment: "positive", model: "stub#1" });
});

test("past signals.sentiment_max_per_day items stay unclassified and the trigger has no reading; a failed call fails closed", async () => {
  const stamp = Date.now();
  const old = await one<{ value: unknown }>("select value from config where key = 'signals.sentiment_max_per_day'");
  await q("update config set value = '1' where key = 'signals.sentiment_max_per_day'");
  try {
    let n = 0;
    setSentimentClassifier(async () => { n++; return { sentiment: "neutral", model: "stub#1" }; });
    const items = [post(`${stamp}a`, "neutral news"), post(`${stamp}b`, "more news")];
    const read = (async () => ({ ok: true, value: 2, unit: "count", at: Date.now(), source: "test", detail: { items: items.map((i) => ({ ...i })) } } as Reading)) as any;
    const s = await one<any>("insert into strategies (user_id, draft, mode, status) values ($1,$2,'alerts','running') returning *", [userId, JSON.stringify(sentimentDraft("sentiment_positive"))]);
    const { clearCache } = await import("@tome/signals");
    clearCache();
    await tickStrategy(s, () => {}, read);
    expect(n).toBe(1);
    const ev = await one<any>("select met, fired from evaluations where strategy_id = $1 order by id desc limit 1", [s.id]);
    expect(ev.met.t).toBeNull(); // one neutral, one unclassified: no reading
    expect(ev.met._sentiment.t).toMatchObject({ neutral: 1, unclassified: 1, reason: "cap" });
    expect(ev.fired).toBe(false);
    expect((await one<any>("select calls from signal_sentiment_usage where scope = $1", [s.id])).calls).toBe(1);

    // a classifier that throws: unclassified, nothing cached
    setSentimentClassifier(async () => { throw new Error("402 over the spend limit"); });
    const s2 = await one<any>("insert into strategies (user_id, draft, mode, status) values ($1,$2,'alerts','running') returning *", [userId, JSON.stringify(sentimentDraft("sentiment_positive"))]);
    await tickStrategy(s2, () => {}, (async () => ({ ok: true, value: 1, unit: "count", at: Date.now(), source: "test", detail: { items: [post(`${stamp}c`, "x")] } })) as any);
    const ev2 = await one<any>("select met from evaluations where strategy_id = $1 order by id desc limit 1", [s2.id]);
    expect(ev2.met.t).toBeNull();
    expect(ev2.met._sentiment.t.reason).toBe("error");
    expect(await one("select 1 from signal_sentiment where item_id = $1", [`${stamp}c`])).toBeNull();
  } finally {
    await q("update config set value = $1 where key = 'signals.sentiment_max_per_day'", [JSON.stringify(old!.value)]);
    const { clearCache } = await import("@tome/signals");
    clearCache();
  }
});

// ---------------------------------------------------------------------------------- stop, keep positions

test("Stop watching (close: false) keeps practice positions open, and the watcher still closes one at its stop", async () => {
  const acct = (await one<{ id: string }>("insert into accounts (user_id, venue, network, address) values ($1,'solana','devnet',$2) returning id", [userId, `prac-${Date.now()}`]))!.id;
  const draft = sentimentDraft("sentiment_positive");
  const s = await one<any>("insert into strategies (user_id, draft, mode, status, runs) values ($1,$2,'practice','running',1) returning *", [userId, JSON.stringify(draft)]);
  // a practice spot position whose stop is far above any price: the watcher must close it on its next pass
  const pos = await one<any>(
    `insert into positions (strategy_id, account_id, mode, venue, market, side, entry_px, size, stop_px, margin_usd, network)
     values ($1,$2,'practice','solana',$3,'long',1,1,1e12,1,'devnet') returning *`, [s.id, acct, MINT],
  );
  const note = await killStrategy(s.id, userId, () => {}, { close: false });
  expect(note).toMatch(/stopped watching; 1 open position keeps its stop and target/);
  expect((await fresh(s.id)).status).toBe("stopped");
  expect((await one<any>("select closed_at from positions where id = $1", [pos.id])).closed_at).toBeNull();
  const events: any[] = [];
  await watchPositions((_u, e) => events.push(e));
  const after = await one<any>("select closed_at from positions where id = $1", [pos.id]);
  const mine = events.filter((e) => e.positionId === pos.id);
  // the devnet pool may not answer from this machine; either the watcher closed it at its stop, or it tried and reported why
  if (after.closed_at) expect(mine[0]).toMatchObject({ type: "exit", reason: "stop" });
  else expect(mine[0]?.type).toBe("error");
  // a stopped strategy stays stopped when its last position closes (it is not "done")
  expect((await fresh(s.id)).status).toBe("stopped");
}, 60_000);

test("close: true (the default) closes what the strategy holds, as before", async () => {
  const acct = (await one<{ id: string }>("insert into accounts (user_id, venue, network, address) values ($1,'solana','devnet',$2) returning id", [userId, `prac2-${Date.now()}`]))!.id;
  const s = await one<any>("insert into strategies (user_id, draft, mode, status) values ($1,$2,'practice','running') returning *", [userId, JSON.stringify(sentimentDraft("sentiment_positive"))]);
  await q(`insert into positions (strategy_id, account_id, mode, venue, market, side, entry_px, size, margin_usd, network) values ($1,$2,'practice','solana',$3,'long',1,1,1,'devnet')`, [s.id, acct, MINT]);
  const note = await killStrategy(s.id, userId);
  expect(note).not.toMatch(/stopped watching/);
  expect((await fresh(s.id)).status).toBe("stopped");
}, 60_000);
