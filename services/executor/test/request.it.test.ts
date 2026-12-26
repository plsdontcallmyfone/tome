// Trade requests (docs/KEYS.md N5) against real Postgres (tome_test). Every trade is live (owner 2026-12-26): a key
// made here plays the device, only its address is registered, and the exchange is a mock (info reads and the relay),
// so nothing is sent to Hyperliquid. Nothing trades without an approve and a signature, approve is atomic and fast,
// requests expire, drift refuses, limits are checked twice, and a trade larger than the venue balance is refused.
// Run: TOME_DATABASE_URL=postgres:///tome_test pnpm --filter @tome/executor test
import { test, expect, beforeAll, beforeEach } from "vitest";
import { secp256k1 } from "@noble/curves/secp256k1";
import { q, one, config } from "@tome/db";
import type { Action, Limits } from "@tome/core";
import { privateKeyToAddress, signL1Action, type Signature } from "@tome/hl";
import {
  requestTrade, requestClose, approveTrade as approveAny, submitTrade, rejectTrade, expireTrades, getTrade, listTrades, killAll, dayPnl, setAccountLimits,
  needsSignature, LimitError, FundsError, type HlVenue, type HlSign, type SignRequest, type TradeView,
} from "../src/index.ts";

let PX = 2500;
let withdrawable: string | null = "1000";
let userId = "";
let device = { privateKey: "", address: "" };
let events: any[] = [];
const notify = (u: string, e: any) => { if (u === userId) events.push(e); };
let relayed: { action: any }[] = [];
const venue: HlVenue = {
  info: () => ({
    meta: async () => ({ universe: [{ name: "BTC", szDecimals: 5, maxLeverage: 40 }, { name: "ETH", szDecimals: 4, maxLeverage: 25 }] }),
    allMids: async () => ({ ETH: String(PX), BTC: "60000" }),
    post: async (b: any) => (b.type === "activeAssetData" ? { leverage: { type: "cross", value: 2 } } : null),
    frontendOpenOrders: async () => [],
    clearinghouseState: async () => { if (withdrawable === null) throw new Error("down"); return { withdrawable, marginSummary: { accountValue: withdrawable } }; },
  }) as any,
  relay: async (_net, action: any) => {
    relayed.push({ action });
    if (action.type !== "order") return { status: "ok", response: { type: "default" } };
    return { status: "ok", response: { type: "order", data: { statuses: [{ filled: { totalSz: action.orders[0].s, avgPx: String(PX), oid: 1000 + relayed.length } }, ...action.orders.slice(1).map(() => "waitingForFill")] } } };
  },
};
const deps = { notify, venue, price: async () => PX };
const signWith = (s: { action: any; nonce: number }): Signature => signL1Action(device.privateKey, s.action, null, s.nonce, null, false);

const open = (over: Partial<Action> = {}): Action => ({ id: `t-${Math.random().toString(36).slice(2)}`, venue: "hyperliquid", kind: "open", market: "ETH", side: "long", size: { usd: 20 }, leverage: 2, stopPct: 10, targetPct: 20, label: "Long ETH 2x with $20", network: "testnet", ...over });
const limits: Limits = { budgetUsd: 20, maxPerTradeUsd: 20, maxLeverage: 2, maxRuns: 1 };
const ask = (over: Partial<Action> = {}) => requestTrade({ userId, source: "chat", action: open(over), limits, plan: "ETH held its range low twice today. Long with a 10% stop on the position and a 20% target." }, deps);
const approveTrade = (id: string, u = userId, d: Record<string, unknown> = deps) => approveAny(id, u, d as any);
/** Approve, sign on the "device", submit: the whole live path. */
async function fill(id: string): Promise<TradeView> {
  const a = await approveTrade(id);
  if (!needsSignature(a)) return a as TradeView;
  const s = (a as SignRequest).sign as HlSign;
  return submitTrade(id, userId, { signature: signWith(s), pre: s.pre?.map(signWith), post: s.post?.map(signWith) }, deps);
}
const orders = async () => (await one<{ n: number }>("select count(*)::int as n from orders o join accounts a on a.id = o.account_id where a.user_id = $1", [userId]))!.n;
const positions = () => q<any>("select p.* from positions p join accounts a on a.id = p.account_id where a.user_id = $1 order by p.opened_at", [userId]);

beforeAll(() => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
});
beforeEach(async () => {
  userId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`tr${Date.now()}${Math.floor(Math.random() * 1e6)}`]))!.id;
  const pk = "0x" + Buffer.from(secp256k1.utils.randomPrivateKey()).toString("hex");
  device = { privateKey: pk, address: privateKeyToAddress(pk).toLowerCase() };
  const keyId = (await one<{ id: string }>("insert into trade_keys (user_id, kind, label, network, address, location, enabled, proven_at) values ($1,'evm_pk','Test key','hyperliquid:testnet',$2,'extension',true,now()) returning id", [userId, device.address]))!.id;
  await q("insert into accounts (user_id, venue, network, address, agent_address, trade_key_id) values ($1,'hyperliquid','testnet',$2,$2,$3)", [userId, device.address, keyId]);
  events = []; relayed = []; PX = 2500; withdrawable = "1000";
});

test("a request resolves the whole order and nothing trades until it is approved", async () => {
  const r = await ask();
  expect(r.status).toBe("pending");
  expect(r.order).toMatchObject({ venue: "hyperliquid", mode: "live", market: "ETH", side: "long", size_usd: 20, leverage: 2, notional_usd: 40, key_address: device.address });
  expect(r.order.account_label).toMatch(/^Test key \(Hyperliquid /);
  expect(r.order.max_slippage_bps).toBe(await config("hl.max_slippage_bps"));
  expect((r.order as any).action).toBeUndefined(); // the executor's internals stay server side
  expect(r.summary).toBe("Long ETH 2x with $20 margin");
  expect(r.quote.px).toBe(PX);
  expect(r.exits.stop_px).toBeLessThan(r.quote.px);
  expect(r.exits.target_px).toBeGreaterThan(r.quote.px);
  const ttl = Number(await config("trade.approval_ttl_secs"));
  expect(Math.abs((new Date(r.expiresAt).getTime() - new Date(r.createdAt).getTime()) / 1000 - ttl)).toBeLessThan(2);
  expect(events.find((e) => e.type === "trade_request")).toMatchObject({ requestId: r.id, source: "chat", kind: "open" });
  expect(await orders()).toBe(0);
  expect((await positions()).length).toBe(0);
  expect((await listTrades(userId, { status: "pending" })).map((t) => t.id)).toEqual([r.id]);
}, 30_000);

test("a trade bigger than what the account can spend on Hyperliquid is refused with the balance; an unreadable balance does not block", async () => {
  withdrawable = "12.5";
  const e = await ask().catch((x) => x);
  expect(e).toBeInstanceOf(FundsError);
  expect(e.message).toBe("You have $12.50 on Hyperliquid. Deposit or size down.");
  expect((await listTrades(userId, { status: "failed" })).length).toBe(1);
  withdrawable = null;
  expect((await ask()).status).toBe("pending");
  // the balance ran short between the ask and the approve: refused at approve, nothing prepared
  withdrawable = "1000";
  const r = await ask({ id: "later" });
  withdrawable = "3";
  const done = (await approveTrade(r.id)) as TradeView;
  expect(done.status).toBe("failed");
  expect(done.result.reason).toBe("You have $3.00 on Hyperliquid. Deposit or size down.");
  expect(relayed).toEqual([]);
}, 30_000);

test("approve prepares, the device signs, and a one-off trade needs no strategy", async () => {
  for (let i = 0; i < 3; i++) {
    const r = await ask({ size: { usd: 4 }, leverage: 1, id: `one-${i}` });
    const done = await fill(r.id);
    expect(done.status, JSON.stringify(done.result)).toBe("executed");
    expect(done.latencyMs).toBeGreaterThanOrEqual(0);
    expect(done.result.fill_px).toBe(PX);
    expect(done.result.fill_sz).toBeGreaterThan(0);
  }
  const pos = await positions();
  expect(pos.length).toBe(3);
  expect(pos[0].strategy_id).toBeNull();
  expect(pos[0].mode).toBe("live");
  // a one-off position counts toward the account's exposure like any other
  expect((await dayPnl({ userId })).open).toBe(3);
}, 60_000);

test("approving twice, even at the same moment, prepares one payload and trades once", async () => {
  const r = await ask();
  const [a, b] = await Promise.all([approveTrade(r.id), approveTrade(r.id)]);
  expect([a, b].some((x) => needsSignature(x))).toBe(true);
  const done = await fill(r.id);
  expect(done.status).toBe("executed");
  const again = (await approveTrade(r.id)) as TradeView;
  expect(again.status).toBe("executed");
  expect((await positions()).length).toBe(1);
  expect(relayed.filter((x) => x.action.type === "order").length).toBe(1);
}, 30_000);

test("an unanswered request expires and nothing trades, on approve and in the sweeper", async () => {
  const a = await ask(), b = await ask({ id: "b" });
  await q("update trade_requests set expires_at = now() - interval '1 second' where id = any($1::uuid[])", [[a.id, b.id]]);
  const late = (await approveTrade(a.id)) as TradeView;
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
  expect(((await approveTrade(r.id)) as TradeView).status).toBe("rejected");
  expect(await orders()).toBe(0);
  // somebody else's request cannot be answered
  const other = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`tx${Date.now()}`]))!.id;
  const mine = await ask({ id: "mine" });
  await expect(approveTrade(mine.id, other)).rejects.toThrow(/no such trade request/);
  await expect(rejectTrade(mine.id, other)).rejects.toThrow(/no such trade request/);
  expect(await getTrade(mine.id, other)).toBeNull();
}, 30_000);

test("approve is refused when the price drifted past trade.max_drift_bps since the quote", async () => {
  const r = await ask();
  const max = Number(await config("trade.max_drift_bps"));
  const done = (await approveTrade(r.id, userId, { ...deps, price: async () => Number(r.quote.px) * (1 + (max + 20) / 10_000) })) as TradeView;
  expect(done.status).toBe("failed");
  expect(done.result.reason).toMatch(/The price moved .*% since you were asked/);
  expect(done.result.drift_bps).toBe(max + 20);
  expect(await orders()).toBe(0);
  expect(events.some((e) => e.type === "action" && e.ok === false && e.requestId === r.id)).toBe(true);
  // inside the allowance it goes on to the signature
  const ok = await ask({ id: "ok" });
  expect(needsSignature(await approveTrade(ok.id, userId, { ...deps, price: async () => Number(ok.quote.px) * (1 + (max - 10) / 10_000) }))).toBe(true);
}, 30_000);

test("stop everything cancels requests that are still waiting and asks the device to close what is open", async () => {
  const held = await ask({ size: { usd: 5 }, leverage: 1 });
  expect((await fill(held.id)).status).toBe("executed");
  const waiting = await ask({ id: "waiting" });
  const k = await killAll(userId);
  expect(k.requestsCancelled).toBe(1);
  expect(k.closed).toEqual([]);
  expect(k.needsSignature).toBe(1);
  const after = (await approveTrade(waiting.id)) as TradeView;
  expect(after.status).toBe("rejected");
  expect(after.result.reason).toMatch(/everything was stopped/);
  expect((await positions()).filter((p) => p.closed_at === null).length).toBe(1);
}, 30_000);

test("limits are checked when asking and again on approve", async () => {
  await setAccountLimits(userId, { maxExposureUsd: 50 });
  const a = await ask(), b = await ask({ id: "second" });
  expect((await fill(a.id)).status).toBe("executed");
  // the second was fine when asked; with the first one open it now breaks the exposure limit
  const done = (await approveTrade(b.id)) as TradeView;
  expect(done.status).toBe("failed");
  expect(done.result.reason).toMatch(/above your limit of \$50\.00/);
  expect(events.some((e) => e.type === "limit" && e.scope === "account")).toBe(true);
  // and asking for a third is refused outright, kept as a failed row
  await expect(ask({ id: "third" })).rejects.toBeInstanceOf(LimitError);
  expect((await listTrades(userId, { status: "failed" })).length).toBe(2);
  expect((await positions()).length).toBe(1);
}, 30_000);

test("an early close asks too: the position stays open until the device signs the close", async () => {
  const r = await ask();
  const done = await fill(r.id);
  const c = await requestClose({ userId, source: "chat", positionIds: [done.result.positionId], reason: "closed early", plan: "The reason for the trade is gone, so close it before the stop." }, { notify });
  expect(c!.kind).toBe("close");
  expect(c!.summary).toBe("Close ETH long");
  expect(c!.quote.entry_px).toBeCloseTo(done.result.fill_px, 6);
  expect((await positions())[0].closed_at).toBeNull();
  const closed = await fill(c!.id);
  expect(closed.status, JSON.stringify(closed.result)).toBe("executed");
  expect((await positions())[0].closed_at).not.toBeNull();
  expect(events.some((e) => e.type === "exit" && e.requestId === c!.id)).toBe(true);
  // nothing left to close: no request is made
  expect(await requestClose({ userId, source: "chat", positionIds: [done.result.positionId], reason: "closed early", plan: "again" })).toBeNull();
}, 30_000);
