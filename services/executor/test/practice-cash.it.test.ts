// The practice USDC balance (migration 0033, src/practice-cash.ts) against real Postgres and the fake Hyperliquid
// exchange on 12235 (packages/hl/test/fake-hl.ts): perps and prediction markets both read the fake, so nothing
// here touches a real venue. Spot venues' closes (Solana devnet, Jupiter, Uniswap) go through the same
// closePracticePosition; their own suites (jupiter.it, uniswap.it) exercise them against the real quote sources.
// Run: TOME_DATABASE_URL=postgres:///tome_test_p1 pnpm --filter @tome/executor test practice-cash
import { test, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { q, one, config } from "@tome/db";
import type { Action, Limits } from "@tome/core";
import { startFakeHl, type FakeHl } from "@tome/hl/fake";

const PORT = 12235;
let fake: FakeHl;
let ex: typeof import("../src/index.ts");
let mkt: any;
/** move the fake ETH mid and drop the price feed's 5 s snapshot so the next read sees it */
const setEth = (px: number) => { fake.state.mids.ETH = px; if (mkt) mkt.snap = null; };
let userId = "";

const limits: Limits = { budgetUsd: 100_000, maxPerTradeUsd: 50_000, maxLeverage: 20, maxRuns: 1 };
const perp = (usd: number, lev = 1, over: Partial<Action> = {}): Action => ({ id: `a-${Math.random().toString(36).slice(2)}`, venue: "hyperliquid", kind: "open", market: "ETH", side: "long", size: { usd }, leverage: lev, label: "Long ETH", ...over });
const outcome = (usd: number): Action => ({ id: `o-${Math.random().toString(36).slice(2)}`, venue: "hyperliquid", kind: "buy", market: "outcome:9001:yes", size: { usd }, label: "Buy yes", network: "testnet" });
const ask = (a: Action) => ex.requestTrade({ userId, source: "chat", mode: "practice", action: a, limits, plan: "Practice." });
const cash = async () => Number((await one<{ b: string }>("select balance_usd as b from practice_cash where user_id = $1", [userId]))?.b ?? NaN);
const ledger = () => q<any>("select kind, amount_usd::float8 as amt, balance_after::float8 as after, position_id, order_id, note from practice_ledger where user_id = $1 order by id", [userId]);
const positions = () => q<any>("select p.* from positions p join accounts a on a.id = p.account_id where a.user_id = $1 order by p.opened_at, p.id", [userId]);
let START = 0, TAKER = 0, SLIP = 0;

beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test_p1");
  fake = await startFakeHl({ port: PORT });
  // the price feed (@tome/signals market) reads the network named here when it is first imported
  process.env.TOME_HL_API_URL = fake.url;
  process.env.TOME_HL_DATA_NETWORK = "testnet";
  ex = await import("../src/index.ts");
  mkt = (await import("@tome/signals")).market;
  START = Number(await config("practice.starting_usd"));
  TAKER = Number(await config("fees.practice_hl_taker_bps"));
  SLIP = Number(await config("hl.practice_slippage_bps"));
});
afterAll(async () => { delete process.env.TOME_HL_API_URL; delete process.env.TOME_HL_DATA_NETWORK; await fake?.close(); });
beforeEach(async () => {
  setEth(3000);
  fake.state.settled = {};
  userId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`pc${Date.now()}${Math.floor(Math.random() * 1e6)}`]))!.id;
});

test("seed: the first read makes the balance at practice.starting_usd with one seed row, and only once", async () => {
  const [a, b] = await Promise.all([ex.cashOf(userId), ex.cashOf(userId)]);
  expect(a).toBe(START);
  expect(b).toBe(START);
  expect(await ex.cashOf(userId)).toBe(START);
  expect((await ledger()).map((r) => [r.kind, r.amt, r.after])).toEqual([["seed", START, START]]);
});

test("debit and credit: atomic, refused below zero with the balance named, nothing written on a refusal", async () => {
  await ex.inTx((c) => ex.debit(c, userId, 2500, { kind: "adjust" }));
  expect(await cash()).toBe(START - 2500);
  const err = await ex.inTx((c) => ex.debit(c, userId, START, { kind: "adjust" })).catch((e) => e);
  expect(err).toBeInstanceOf(ex.PracticeCashError);
  expect(err.message).toBe(`Not enough practice USDC: you have $${(START - 2500).toFixed(2)} and this needs $${START.toFixed(2)}.`);
  await ex.inTx((c) => ex.credit(c, userId, 100.5, { kind: "adjust" }));
  expect(await cash()).toBe(START - 2500 + 100.5);
  expect((await ledger()).map((r) => [r.kind, r.amt])).toEqual([["seed", START], ["adjust", -2500], ["adjust", 100.5]]);
  // two debits racing for the same dollars: exactly one passes
  const have = await cash();
  const r = await Promise.allSettled([1, 2].map(() => ex.inTx((c) => ex.debit(c, userId, have * 0.6, { kind: "adjust" }))));
  expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
  expect(await cash()).toBeCloseTo(have * 0.4, 6);
});

test("perp open debits the margin plus the taker fee on the position value; close credits margin + P&L less the fee", async () => {
  const r = await ask(perp(100, 5));
  const feeQuoted = (100 * 5 * TAKER) / 10_000;
  expect(r.quote.est_fee_usd).toBeCloseTo(feeQuoted, 9);
  expect(r.order.max_leverage).toBe(fake.state.universe.find((u) => u.name === "ETH")!.maxLeverage);
  const done = (await ex.approveTrade(r.id, userId)) as any;
  expect(done.status).toBe("executed");
  const [p] = await positions();
  expect(p).toMatchObject({ mode: "practice", venue: "hyperliquid", network: "testnet" });
  expect(Number(p.cost_usd)).toBe(100);
  const entry = Number(p.entry_px), size = Number(p.size);
  const openFee = (entry * size * TAKER) / 10_000;
  expect(await cash()).toBeCloseTo(START - 100 - openFee, 5);
  const l = await ledger();
  expect(l.map((x) => x.kind)).toEqual(["seed", "open", "fee"]);
  expect(l[1]).toMatchObject({ amt: -100, position_id: p.id, order_id: done.result.orderId });
  expect(l[2].amt).toBeCloseTo(-openFee, 5);
  expect(Number(p.liq_px)).toBeLessThan(entry);

  setEth(3100);
  const note = await ex.closePosition(p, "closed early");
  expect(note).toMatch(/closed ETH/);
  const [c] = await positions();
  const exit = 3100 * (1 - SLIP / 10_000);
  const pnl = (exit - entry) * size;
  expect(Number(c.pnl_usd)).toBeCloseTo(pnl, 6);
  const closeFee = (exit * size * TAKER) / 10_000;
  expect(await cash()).toBeCloseTo(START - 100 - openFee + 100 + pnl - closeFee, 4);
  expect((await ledger()).map((x) => x.kind)).toEqual(["seed", "open", "fee", "close", "fee"]);
  // closing again changes nothing
  expect(await ex.closePracticePosition(c, exit, pnl)).toBe(false);
  expect((await ledger()).length).toBe(5);
});

test("insufficient: the request is refused before any card, and a fill that no longer fits rolls back whole", async () => {
  await ex.cashOf(userId);
  await q("update practice_cash set balance_usd = 50 where user_id = $1", [userId]);
  await expect(ask(perp(100, 2))).rejects.toThrow("Not enough practice USDC: you have $50.00 and this needs $");
  expect((await q("select status from trade_requests where user_id = $1", [userId])).map((r) => r.status)).toEqual(["failed"]);
  // enough at request time, not at approve: the approve fails and nothing is written
  await q("update practice_cash set balance_usd = 1000 where user_id = $1", [userId]);
  const r = await ask(perp(100, 2));
  await q("update practice_cash set balance_usd = 100 where user_id = $1", [userId]); // the margin, not the fee
  const out = (await ex.approveTrade(r.id, userId)) as any;
  expect(out.status).toBe("failed");
  expect(out.result.reason).toMatch(/^Not enough practice USDC: you have \$100\.00/);
  expect(await positions()).toHaveLength(0);
  expect(Number((await one<{ n: number }>("select count(*)::int as n from orders o join accounts a on a.id = o.account_id where a.user_id = $1", [userId]))!.n)).toBe(0);
  expect(await cash()).toBe(100);
});

test("approving the same request twice at the same moment debits once", async () => {
  const r = await ask(perp(200, 1));
  await Promise.all([ex.approveTrade(r.id, userId), ex.approveTrade(r.id, userId), ex.approveTrade(r.id, userId)]);
  expect(await positions()).toHaveLength(1);
  expect((await ledger()).filter((x) => x.kind === "open")).toHaveLength(1);
  const [p] = await positions();
  expect(await cash()).toBeCloseTo(START - 200 - (Number(p.entry_px) * Number(p.size) * TAKER) / 10_000, 5);
});

test("liquidation: the engine's check closes at the liquidation price, the loss stays inside the margin, and the credit never goes below zero", async () => {
  const r = await ask(perp(100, 10));
  await ex.approveTrade(r.id, userId);
  const [p] = await positions();
  const entry = Number(p.entry_px), size = Number(p.size), liq = Number(p.liq_px);
  const maxLev = fake.state.universe.find((u) => u.name === "ETH")!.maxLeverage;
  expect(liq).toBeCloseTo(ex.liquidationPrice("long", entry, size, 100, Number(await config("practice.maintenance_margin_frac")) / maxLev)!, 9);
  expect(await ex.liquidatePractice(p, liq * 1.01)).toBeNull(); // not there yet
  const before = await cash();
  const note = await ex.liquidatePractice(p, liq * 0.5); // the price gapped far through it
  expect(note).toMatch(/^liquidated ETH/);
  const [c] = await positions();
  expect(Number(c.exit_px)).toBeCloseTo(liq, 9);
  const pnl = (liq - entry) * size;
  expect(-pnl).toBeLessThan(100);
  const back = Math.max(0, 100 + pnl - (liq * size * TAKER) / 10_000);
  expect(await cash()).toBeCloseTo(before + back, 5);
  expect((await ledger()).map((x) => x.kind).slice(-2)).toEqual(["liquidation", "fee"]);

  // a loss beyond the cost (a spot gap): the close pays back zero, never a negative amount
  const r2 = await ask(perp(50, 1));
  await ex.approveTrade(r2.id, userId);
  const p2 = (await positions()).find((x) => x.closed_at === null)!;
  const b2 = await cash();
  expect(await ex.closePracticePosition(p2, 1, -80, { feeUsd: 3 })).toBe(true);
  expect(await cash()).toBe(b2);
  const last = (await ledger()).at(-1)!;
  expect(last).toMatchObject({ kind: "close", amt: 0 });
});

test("prediction markets: the open costs whole shares at the fill price (no open fee), a close and a settlement pay back", async () => {
  const r = await ask(outcome(10));
  expect((await ex.approveTrade(r.id, userId) as any).status).toBe("executed");
  const [p] = await positions();
  const cost = Number(p.entry_px) * Number(p.size);
  expect(Number(p.cost_usd)).toBeCloseTo(cost, 9);
  expect(await cash()).toBeCloseTo(START - cost, 6);
  expect((await ledger()).map((x) => x.kind)).toEqual(["seed", "open"]);

  // close at the mid less practice slippage
  const yes = fake.state.outcomes.find((o) => o.outcome === 9001)!;
  const was = yes.yes;
  yes.yes = 0.7;
  try {
    await ex.closePosition({ ...p, network: "testnet" }, "closed early");
  } finally { yes.yes = was; }
  const [c] = await positions();
  expect(await cash()).toBeCloseTo(START - cost + cost + Number(c.pnl_usd), 6);

  // settlement: Yes won, the shares pay $1 each into practice USDC
  const r2 = await ask(outcome(10));
  await ex.approveTrade(r2.id, userId);
  const p2 = (await positions()).find((x) => x.closed_at === null)!;
  const b2 = await cash();
  fake.state.settled[9001] = 1;
  const s = (await ex.settleOutcomePositions()).filter((x) => x.userId === userId);
  expect(s).toHaveLength(1);
  expect(await cash()).toBeCloseTo(b2 + Number(p2.size) * 1, 6);
  expect((await ledger()).at(-1)).toMatchObject({ kind: "settle", position_id: p2.id });
});

test("reset: open practice positions close with no cash effect and the balance goes back to the start; history stays", async () => {
  const r = await ask(perp(300, 2));
  await ex.approveTrade(r.id, userId);
  await q("update practice_cash set balance_usd = 42 where user_id = $1", [userId]);
  setEth(3300); // a gain that must NOT be credited
  const out = await ex.resetPractice(userId, (p) => ex.closePosition(p, "practice reset"), "reset");
  expect(out.balanceUsd).toBe(START);
  expect(out.closed).toHaveLength(1);
  expect(await cash()).toBe(START);
  const [p] = await positions();
  expect(p.closed_at).not.toBeNull();
  expect(Number(p.pnl_usd)).toBeGreaterThan(0);
  const l = await ledger();
  expect(l.map((x) => x.kind)).toEqual(["seed", "open", "fee", "reset"]);
  expect(l.at(-1)).toMatchObject({ amt: START - 42, after: START, note: "reset" });
});
