// Trade requests (docs/KEYS.md N5) against real Postgres (tome_test) and live Hyperliquid prices, practice
// mode: nothing trades without an approve, approve is atomic and fast, requests expire, drift refuses.
// Run: TOME_DATABASE_URL=postgres:///tome_test pnpm --filter @tome/executor test
import { test, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { q, one, config } from "@tome/db";
import type { Action, Limits } from "@tome/core";
import { requestTrade, requestClose, approveTrade as approveAny, rejectTrade, expireTrades, getTrade, listTrades, killAll, dayPnl, setAccountLimits, LimitError, type TradeView } from "../src/index.ts";

// practice requests never ask for a signature, so approve always answers with the request itself (sign.it.test.ts covers live)
const approveTrade = async (...a: Parameters<typeof approveAny>) => (await approveAny(...a)) as TradeView;

let userId = "";
let events: any[] = [];
const notify = (u: string, e: any) => { if (u === userId) events.push(e); };
const latencies: number[] = [];

const open = (over: Partial<Action> = {}): Action => ({ id: `t-${Math.random().toString(36).slice(2)}`, venue: "hyperliquid", kind: "open", market: "ETH", side: "long", size: { usd: 20 }, leverage: 2, stopPct: 10, targetPct: 20, label: "Long ETH 2x with $20", ...over });
const limits: Limits = { budgetUsd: 20, maxPerTradeUsd: 20, maxLeverage: 2, maxRuns: 1 };
const ask = (over: Partial<Action> = {}) => requestTrade({ userId, source: "chat", mode: "practice", action: open(over), limits, plan: "ETH held its range low twice today. Long with a 10% stop on the position and a 20% target." }, { notify });
const orders = async () => (await one<{ n: number }>("select count(*)::int as n from orders o join accounts a on a.id = o.account_id where a.user_id = $1", [userId]))!.n;
const positions = () => q<any>("select p.* from positions p join accounts a on a.id = p.account_id where a.user_id = $1 order by p.opened_at", [userId]);

beforeAll(() => {
  if (!process.env.TOME_DATABASE_URL?.endsWith("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
});
beforeEach(async () => {
  userId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`tr${Date.now()}${Math.floor(Math.random() * 1e6)}`]))!.id;
  events = [];
});
afterAll(() => {
  if (latencies.length) {
    const s = [...latencies].sort((a, b) => a - b);
    console.log(`[latency] practice approve to order sent, ${s.length} trades: min ${s[0]} ms, median ${s[Math.floor(s.length / 2)]} ms, max ${s[s.length - 1]} ms (all: ${latencies.join(", ")})`);
  }
});

test("a request resolves the whole order and nothing trades until it is approved", async () => {
  const r = await ask();
  expect(r.status).toBe("pending");
  expect(r.order).toMatchObject({ venue: "hyperliquid", mode: "practice", market: "ETH", side: "long", size_usd: 20, leverage: 2, notional_usd: 40, account_label: "Practice account" });
  expect(r.order.account_id).toMatch(/^[0-9a-f-]{36}$/);
  expect(r.order.max_slippage_bps).toBe(await config("hl.practice_slippage_bps"));
  expect((r.order as any).action).toBeUndefined(); // the executor's internals stay server side
  expect(r.quote.px).toBeGreaterThan(100);
  expect(r.exits.stop_px).toBeLessThan(r.quote.px);
  expect(r.exits.target_px).toBeGreaterThan(r.quote.px);
  const ttl = Number(await config("trade.approval_ttl_secs"));
  expect(Math.abs((new Date(r.expiresAt).getTime() - new Date(r.createdAt).getTime()) / 1000 - ttl)).toBeLessThan(2);
  expect(events.find((e) => e.type === "trade_request")).toMatchObject({ requestId: r.id, source: "chat", kind: "open" });
  expect(await orders()).toBe(0);
  expect((await positions()).length).toBe(0);
  expect((await listTrades(userId, { status: "pending" })).map((t) => t.id)).toEqual([r.id]);
}, 30_000);

test("approve executes at once, records the latency, and a one-off trade needs no strategy", async () => {
  for (let i = 0; i < 5; i++) {
    const r = await ask({ size: { usd: 4 }, leverage: 1 });
    const done = await approveTrade(r.id, userId, { notify });
    expect(done.status, JSON.stringify(done.result)).toBe("executed");
    expect(done.latencyMs).toBeGreaterThanOrEqual(0);
    expect(done.latencyMs).toBeLessThan(2000);
    latencies.push(done.latencyMs!);
    expect(done.result.fill_px).toBeGreaterThan(100);
    expect(done.result.fill_sz).toBeGreaterThan(0);
  }
  const pos = await positions();
  expect(pos.length).toBe(5);
  expect(pos[0].strategy_id).toBeNull();
  expect(pos[0].stop_px).not.toBeNull();
  expect(await orders()).toBe(5);
  expect(events.filter((e) => e.type === "action" && e.status === "practice").length).toBe(5);
  // a one-off position counts toward the account's exposure like any other
  expect((await dayPnl({ userId, mode: "practice" })).open).toBe(5);
}, 60_000);

test("the practice fill uses the fresh price and the configured practice slippage", async () => {
  const r = await ask();
  const px = Number(r.quote.px);
  const done = await approveTrade(r.id, userId, { notify, price: async () => px });
  const slip = Number(await config("hl.practice_slippage_bps"));
  expect(done.result.fill_px).toBeCloseTo(px * (1 + slip / 10_000), 6);
  latencies.push(done.latencyMs!);
}, 30_000);

test("approving twice, even at the same moment, trades once", async () => {
  const r = await ask();
  const [a, b] = await Promise.all([approveTrade(r.id, userId, { notify }), approveTrade(r.id, userId, { notify })]);
  expect([a.status, b.status].filter((s) => s === "executed").length).toBeGreaterThanOrEqual(1);
  const again = await approveTrade(r.id, userId, { notify });
  expect(again.status).toBe("executed");
  expect((await positions()).length).toBe(1);
  expect(await orders()).toBe(1);
}, 30_000);

test("an unanswered request expires and nothing trades, on approve and in the sweeper", async () => {
  const a = await ask(), b = await ask();
  await q("update trade_requests set expires_at = now() - interval '1 second' where id = any($1::uuid[])", [[a.id, b.id]]);
  const late = await approveTrade(a.id, userId, { notify });
  expect(late.status).toBe("expired");
  expect(await expireTrades(notify, userId)).toBe(1);
  expect((await getTrade(b.id, userId))!.status).toBe("expired");
  expect(events.filter((e) => e.type === "trade_expired").map((e) => e.requestId).sort()).toEqual([a.id, b.id].sort());
  expect(await orders()).toBe(0);
  expect((await listTrades(userId, { status: "pending" })).length).toBe(0);
}, 30_000);

test("reject: nothing trades, and a later approve changes nothing", async () => {
  const r = await ask();
  expect((await rejectTrade(r.id, userId, { notify })).status).toBe("rejected");
  expect((await approveTrade(r.id, userId, { notify })).status).toBe("rejected");
  expect(await orders()).toBe(0);
  // somebody else's request cannot be answered
  const other = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`tx${Date.now()}`]))!.id;
  const mine = await ask();
  await expect(approveTrade(mine.id, other)).rejects.toThrow(/no such trade request/);
  await expect(rejectTrade(mine.id, other)).rejects.toThrow(/no such trade request/);
  expect(await getTrade(mine.id, other)).toBeNull();
}, 30_000);

test("approve is refused when the price drifted past trade.max_drift_bps since the quote", async () => {
  const r = await ask();
  const max = Number(await config("trade.max_drift_bps"));
  const done = await approveTrade(r.id, userId, { notify, price: async () => Number(r.quote.px) * (1 + (max + 20) / 10_000) });
  expect(done.status).toBe("failed");
  expect(done.result.reason).toMatch(/The price moved .*% since you were asked/);
  expect(done.result.drift_bps).toBe(max + 20);
  expect(await orders()).toBe(0);
  expect(events.some((e) => e.type === "action" && e.ok === false && e.requestId === r.id)).toBe(true);
  // inside the allowance it goes through
  const ok = await ask();
  expect((await approveTrade(ok.id, userId, { notify, price: async () => Number(ok.quote.px) * (1 + (max - 10) / 10_000) })).status).toBe("executed");
}, 30_000);

test("stop everything cancels requests that are still waiting", async () => {
  const held = await ask({ size: { usd: 5 }, leverage: 1 });
  await approveTrade(held.id, userId, { notify });
  const waiting = await ask();
  const k = await killAll(userId);
  expect(k.requestsCancelled).toBe(1);
  expect(k.closed.length).toBe(1);
  const after = await approveTrade(waiting.id, userId, { notify });
  expect(after.status).toBe("rejected");
  expect(after.result.reason).toMatch(/everything was stopped/);
  expect((await positions()).filter((p) => p.closed_at === null).length).toBe(0);
  expect(await orders()).toBe(1);
}, 30_000);

test("limits are checked when asking and again on approve", async () => {
  await setAccountLimits(userId, { maxExposureUsd: 50 });
  const a = await ask(), b = await ask({ id: "second" });
  expect((await approveTrade(a.id, userId, { notify })).status).toBe("executed");
  // the second was fine when asked; with the first one open it now breaks the exposure limit
  const done = await approveTrade(b.id, userId, { notify });
  expect(done.status).toBe("failed");
  expect(done.result.reason).toMatch(/above your limit of \$50\.00/);
  expect(events.some((e) => e.type === "limit" && e.scope === "account")).toBe(true);
  // and asking for a third is refused outright, kept as a failed row
  await expect(ask({ id: "third" })).rejects.toBeInstanceOf(LimitError);
  expect((await listTrades(userId, { status: "failed" })).length).toBe(2);
  expect((await positions()).length).toBe(1);
}, 30_000);

test("an early close asks too: the position stays open until it is approved", async () => {
  const r = await ask();
  const done = await approveTrade(r.id, userId, { notify });
  const c = await requestClose({ userId, source: "chat", positionIds: [done.result.positionId], reason: "closed early", plan: "The reason for the trade is gone, so close it before the stop." }, { notify });
  expect(c!.kind).toBe("close");
  expect(c!.quote.entry_px).toBeCloseTo(done.result.fill_px, 6);
  expect((await positions())[0].closed_at).toBeNull();
  const closed = await approveTrade(c!.id, userId, { notify });
  expect(closed.status, JSON.stringify(closed.result)).toBe("executed");
  expect((await positions())[0].closed_at).not.toBeNull();
  expect(events.some((e) => e.type === "exit" && e.requestId === c!.id)).toBe(true);
  // nothing left to close: no request is made
  expect(await requestClose({ userId, source: "chat", positionIds: [done.result.positionId], reason: "closed early", plan: "again" })).toBeNull();
}, 30_000);

test("with the live feed on, approve does not wait on the network even when the last snapshot is old", async () => {
  const { market } = await import("@tome/signals");
  market.startLive();
  try {
    const t0 = Date.now();
    while (!market.live && Date.now() - t0 < 15_000) await new Promise((r) => setTimeout(r, 200));
    expect(market.live).toBe(true);
    const asked = [];
    for (let i = 0; i < 5; i++) asked.push(await ask({ size: { usd: 4 }, leverage: 1 }));
    // longer than the REST snapshot is reused for (5 s): a REST read now would cost a round trip per approve
    await new Promise((r) => setTimeout(r, 5600));
    const live: number[] = [];
    for (const r of asked) {
      const done = await approveTrade(r.id, userId, { notify });
      expect(done.status, JSON.stringify(done.result)).toBe("executed");
      live.push(done.latencyMs!);
    }
    console.log(`[latency] live feed, stale snapshot, 5 trades: ${live.join(", ")} ms`);
    expect(Math.max(...live)).toBeLessThan(250);
  } finally {
    market.stopLive();
  }
}, 60_000);
