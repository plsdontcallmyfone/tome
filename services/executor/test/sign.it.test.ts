// Prepare, sign, send (docs/VAULT.md V2) against real Postgres (tome_test). The server holds no key: these
// tests make a key here (the "device"), register only its address, and check that the server prepares the
// exact Hyperliquid action, relays it only with that key's signature, and records the fill. The exchange is
// replaced by a mock (info reads and the relay), so nothing is sent to Hyperliquid.
// Run: TOME_DATABASE_URL=postgres:///tome_test pnpm --filter @tome/executor test
import { test, expect, beforeAll, beforeEach } from "vitest";
import { secp256k1 } from "@noble/curves/secp256k1";
import { Keypair, SystemProgram, Transaction } from "@solana/web3.js";
import { q, one, config } from "@tome/db";
import type { Action, Limits } from "@tome/core";
import { privateKeyToAddress, roundPerpPrice, signL1Action, type Signature } from "@tome/hl";
import {
  requestTrade, approveTrade, submitTrade, rejectTrade, getTrade, killAll, cancelRequests, expireTrades, reconcileHl, execute, exitPrices, iocPrice, needsSignature, verifySubmission,
  SubmitError, SOL_EXITS_NOTICE, type HlVenue, type SignRequest, type TradeView, type HlSign, type Prepared,
} from "../src/index.ts";

const PX = 2500;
const ETH = { name: "ETH", szDecimals: 4, maxLeverage: 25 };
let userId = "", accountId = "", keyId = "";
let device = { privateKey: "", address: "" };
let events: any[] = [];
const notify = (u: string, e: any) => { if (u === userId) events.push(e); };

/** The mocked exchange: what was relayed, and what it answers. */
let relayed: { action: any; nonce: number; signature: Signature }[] = [];
let leverageOnVenue = 1;
let resting: any[] = [];
let answer: (action: any) => any;
const venue: HlVenue = {
  info: () => ({
    meta: async () => ({ universe: [{ name: "BTC", szDecimals: 5, maxLeverage: 40 }, ETH] }),
    allMids: async () => ({ ETH: String(PX), BTC: "60000" }),
    post: async (b: any) => (b.type === "activeAssetData" ? { leverage: { type: "cross", value: leverageOnVenue } } : null),
    frontendOpenOrders: async () => resting,
  }) as any,
  relay: async (_net, action, nonce, signature) => { relayed.push({ action, nonce, signature }); return answer(action); },
};
const filledAt = (px: number, sz: string, extra: unknown[] = []) => ({ status: "ok", response: { type: "order", data: { statuses: [{ filled: { totalSz: sz, avgPx: String(px), oid: 1000 + relayed.length } }, ...extra] } } });

const newKey = () => { const privateKey = "0x" + Buffer.from(secp256k1.utils.randomPrivateKey()).toString("hex"); return { privateKey, address: privateKeyToAddress(privateKey).toLowerCase() }; };
const signWith = (k: { privateKey: string }, s: { action: any; nonce: number }) => signL1Action(k.privateKey, s.action, null, s.nonce, null, false);

const open = (over: Partial<Action> = {}): Action => ({ id: `t-${Math.random().toString(36).slice(2)}`, venue: "hyperliquid", kind: "open", market: "ETH", side: "long", size: { usd: 20 }, leverage: 2, stopPct: 10, targetPct: 20, label: "Long ETH 2x with $20", network: "testnet", ...over });
const limits: Limits = { budgetUsd: 100, maxPerTradeUsd: 50, maxLeverage: 5, maxRuns: 1 };
const deps = { notify, venue, price: async () => PX };
const ask = (over: Partial<Action> = {}) => requestTrade({ userId, source: "chat", mode: "live", action: open(over), limits, plan: "ETH held its range low twice today. Long with a stop and a target." }, deps);
const approve = async (id: string) => { const r = await approveTrade(id, userId, deps); if (!needsSignature(r)) throw new Error(`expected a payload to sign, got ${r.status}: ${JSON.stringify((r as TradeView).result)}`); return r as SignRequest; };
/** The exchange's fills for this test's account only (the database holds other tests' accounts too). */
const mine = (fills: unknown[]) => async (_n: unknown, address: string) => (address === device.address ? fills : []) as any;
const positions = () => q<any>("select p.* from positions p join accounts a on a.id = p.account_id where a.user_id = $1 order by p.opened_at, p.id", [userId]);

beforeAll(() => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
});
beforeEach(async () => {
  userId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`sg${Date.now()}${Math.floor(Math.random() * 1e6)}`]))!.id;
  device = newKey();
  // what registration stores (services/api/src/trade-keys.ts): public data only
  keyId = (await one<{ id: string }>("insert into trade_keys (user_id, kind, label, network, address, location, enabled, proven_at) values ($1,'evm_pk','Test key','hyperliquid:testnet',$2,'extension',true,now()) returning id", [userId, device.address]))!.id;
  accountId = (await one<{ id: string }>("insert into accounts (user_id, venue, network, address, agent_address, trade_key_id) values ($1,'hyperliquid','testnet',$2,$2,$3) returning id", [userId, device.address, keyId]))!.id;
  events = []; relayed = []; resting = []; leverageOnVenue = 1;
  answer = (action) => (action.type === "order" ? filledAt(PX + 1, action.orders[0].s, action.orders.slice(1).map(() => "waitingForFill")) : { status: "ok", response: { type: "default" } });
});

test("no column in the database can hold a key", async () => {
  const named = await q("select table_name, column_name from information_schema.columns where table_schema = 'public' and column_name ~* '(key_enc|agent_key_enc|secret_key|private_key|privkey|ciphertext)'");
  expect(named).toEqual([]);
  // and the two tables that describe keys and accounts have no binary column at all
  const binary = await q("select table_name, column_name from information_schema.columns where table_schema = 'public' and table_name in ('trade_keys','accounts') and data_type = 'bytea'");
  expect(binary).toEqual([]);
});

test("approving a live request prepares the exact action: entry plus stop and target as trigger orders, nothing is sent", async () => {
  const r = await ask();
  expect(r.order).toMatchObject({ mode: "live", network: "testnet", key_address: device.address, account_id: accountId });
  expect(r.keyAddress).toBe(device.address);
  expect(r.exits.on_venue).toBe(true);
  const a = await approve(r.id);
  expect(a.status).toBe("sign");
  const s = a.sign as HlSign;
  expect(s).toMatchObject({ venue: "hyperliquid", network: "testnet", keyAddress: device.address, vaultAddress: null });
  const ttl = Number(await config("trade.sign_ttl_secs"));
  expect(Math.abs((Date.parse(s.expiresAt) - Date.now()) / 1000 - ttl)).toBeLessThan(3);

  // one grouped action: the entry (IOC within hl.max_slippage_bps), then the stop, then the target
  const slip = Number(await config("hl.max_slippage_bps"));
  const act = s.action as any;
  expect(Object.keys(act)).toEqual(["type", "orders", "grouping"]);
  expect(act.type).toBe("order");
  expect(act.grouping).toBe("normalTpsl");
  expect(act.orders.length).toBe(3);
  const [entry, stop, target] = act.orders;
  const size = (20 * 2) / PX; // $20 margin at 2x
  expect(entry).toEqual({ a: 1, b: true, p: String(iocPrice(PX, true, 4, slip)), s: String(size), r: false, t: { limit: { tif: "Ioc" } } });
  const ex = exitPrices(PX, "long", 2, 10, 20);
  const stopPx = roundPerpPrice(ex.stop!, 4), targetPx = roundPerpPrice(ex.target!, 4);
  expect(stopPx).toBe(2375); // 10% of the position at 2x = 5% of the price
  expect(targetPx).toBe(2750);
  expect(stop).toEqual({ a: 1, b: false, p: String(iocPrice(stopPx, false, 4, slip)), s: String(size), r: true, t: { trigger: { isMarket: true, triggerPx: "2375", tpsl: "sl" } } });
  expect(target).toEqual({ a: 1, b: false, p: String(iocPrice(targetPx, false, 4, slip)), s: String(size), r: true, t: { trigger: { isMarket: true, triggerPx: "2750", tpsl: "tp" } } });
  expect(Object.keys(stop.t.trigger)).toEqual(["isMarket", "triggerPx", "tpsl"]); // the order the hash depends on

  // the account is at 1x on the venue, so a leverage change is signed and sent first, with its own nonce
  expect(s.pre).toEqual([{ action: { type: "updateLeverage", asset: 1, isCross: true, leverage: 2 }, nonce: s.nonce - 1 }]);

  // plain words for what is being signed
  expect(a.summary.join("\n")).toMatch(/long 0\.016 ETH at 2x with \$20 margin/);
  expect(a.summary.join("\n")).toMatch(/Worst price: 2525/);
  expect(a.summary.join("\n")).toMatch(/Stop: sell at market if the price falls to 2375\. It rests on Hyperliquid/);
  expect(a.summary.join("\n")).toMatch(/Target: sell at market if the price rises to 2750/);
  expect(a.summary.join("\n")).toMatch(/First sets ETH leverage to 2x/);

  // nothing left the server, nothing was recorded, and the request waits for a signature
  expect(relayed).toEqual([]);
  expect((await positions()).length).toBe(0);
  expect(a.trade).toMatchObject({ status: "approved", awaitingSignature: true, signExpiresAt: s.expiresAt });
  expect(events.some((e) => e.type === "trade_update" && e.status === "sign")).toBe(true);
});

test("no leverage change is asked for when the venue already has it, and no trigger orders when hl.tpsl_on_exchange is off", async () => {
  leverageOnVenue = 2;
  const a = await approve((await ask()).id);
  expect((a.sign as HlSign).pre).toBeUndefined();
  await rejectTrade(a.trade.id, userId, deps);
  await q("update config set value = 'false' where key = 'hl.tpsl_on_exchange'");
  try {
    const r = await ask();
    expect(r.exits.on_venue).toBe(false);
    const b = await approve(r.id);
    const act = (b.sign as HlSign).action as any;
    expect(act.grouping).toBe("na");
    expect(act.orders.length).toBe(1);
    expect(b.summary.join("\n")).toMatch(/only fires while a device holding this key is open/);
    const done = await submitTrade(r.id, userId, { signature: signWith(device, b.sign as HlSign) }, deps);
    expect(done.status, JSON.stringify(done.result)).toBe("executed");
    expect(done.result.exits_on_venue).toBe(false);
  } finally {
    await q("update config set value = 'true' where key = 'hl.tpsl_on_exchange'");
  }
});

test("submit with the registered key's signature relays exactly what was prepared and records the fill", async () => {
  const r = await ask();
  const a = await approve(r.id);
  const s = a.sign as HlSign;
  // the device: the action travelled as JSON, the key signs it
  const wire = JSON.parse(JSON.stringify(s)) as HlSign;
  const done = await submitTrade(r.id, userId, { signature: signWith(device, wire), pre: [signWith(device, wire.pre![0]!)] }, deps);
  expect(done.status, JSON.stringify(done.result)).toBe("executed");

  // the leverage change went first, then the order, each exactly as prepared, with the device's signatures
  expect(relayed.map((x) => x.action.type)).toEqual(["updateLeverage", "order"]);
  expect(JSON.stringify(relayed[1]!.action)).toBe(JSON.stringify(s.action));
  expect(relayed[1]!.nonce).toBe(s.nonce);
  expect(relayed[0]!.nonce).toBe(s.pre![0]!.nonce);

  const [p] = await positions();
  expect(p).toMatchObject({ mode: "live", venue: "hyperliquid", market: "ETH", side: "long", exits_on_venue: true, closed_at: null, account_id: accountId });
  expect(Number(p.entry_px)).toBe(PX + 1);
  expect(Number(p.size)).toBe(0.016);
  expect(Number(p.stop_px)).toBe(2375); // the prices resting on the exchange, as signed
  expect(Number(p.target_px)).toBe(2750);
  expect(done.result).toMatchObject({ ok: true, status: "filled", fill_px: PX + 1, fill_sz: 0.016, stop_px: 2375, target_px: 2750, exits_on_venue: true, positionId: p.id });
  expect(done.result.detail).toMatch(/stop and target rest on Hyperliquid/);
  expect(done.latencyMs).toBeGreaterThanOrEqual(0);
  expect(done.latencyMs).toBeLessThan(5000);
  expect(done.awaitingSignature).toBe(false);
  const order = await one<any>("select * from orders where id = $1", [done.result.orderId]);
  expect(order).toMatchObject({ mode: "live", status: "filled", account_id: accountId });
  expect(order.request.signer).toBe(device.address);
  expect(events.some((e) => e.type === "action" && e.status === "filled" && e.requestId === r.id)).toBe(true);
  expect((await one<any>("select last_used_at from trade_keys where id = $1", [keyId])).last_used_at).not.toBeNull();
  // the private key is nowhere in what the server stored about this trade
  const stored = JSON.stringify([await one("select * from trade_requests where id = $1", [r.id]), order, await one("select * from trade_keys where id = $1", [keyId]), await one("select * from accounts where id = $1", [accountId])]);
  expect(stored).not.toContain(device.privateKey.slice(2));

  // sending the same thing again changes nothing
  const again = await submitTrade(r.id, userId, { signature: signWith(device, wire), pre: [signWith(device, wire.pre![0]!)] }, deps);
  expect(again.status).toBe("executed");
  expect(relayed.length).toBe(2);
  expect((await positions()).length).toBe(1);
});

test("a signature from another key is refused and nothing is sent; the right key can still sign", async () => {
  const r = await ask();
  const a = await approve(r.id);
  const s = a.sign as HlSign;
  const thief = newKey();
  await expect(submitTrade(r.id, userId, { signature: signWith(thief, s), pre: [signWith(thief, s.pre![0]!)] }, deps)).rejects.toThrow(/was not signed by .*the key registered for this account/);
  // the right key on the order but the wrong one on the leverage change
  await expect(submitTrade(r.id, userId, { signature: signWith(device, s), pre: [signWith(thief, s.pre![0]!)] }, deps)).rejects.toBeInstanceOf(SubmitError);
  // the right key over a different action (one more unit of size)
  const bigger = JSON.parse(JSON.stringify(s.action)); bigger.orders[0].s = "1";
  await expect(submitTrade(r.id, userId, { signature: signWith(device, { action: bigger, nonce: s.nonce }), pre: [signWith(device, s.pre![0]!)] }, deps)).rejects.toThrow(/was not signed by/);
  // a signature for another nonce, a missing leverage signature, and junk
  await expect(submitTrade(r.id, userId, { signature: signWith(device, { action: s.action, nonce: s.nonce + 5 }), pre: [signWith(device, s.pre![0]!)] }, deps)).rejects.toThrow(/was not signed by/);
  await expect(submitTrade(r.id, userId, { signature: signWith(device, s) }, deps)).rejects.toThrow(/1 more signature in pre/);
  await expect(submitTrade(r.id, userId, { signature: { r: "0x1", s: "nope", v: 27 } as any, pre: [] }, deps)).rejects.toThrow(/Send the signature/);
  await expect(submitTrade(r.id, userId, {} as any, deps)).rejects.toBeInstanceOf(SubmitError);
  expect(relayed).toEqual([]);
  expect((await positions()).length).toBe(0);
  expect((await getTrade(r.id, userId))!).toMatchObject({ status: "approved", awaitingSignature: true });
  // somebody else cannot submit for this user at all
  const other = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`sx${Date.now()}`]))!.id;
  await expect(submitTrade(r.id, other, { signature: signWith(device, s), pre: [signWith(device, s.pre![0]!)] }, deps)).rejects.toThrow(/no such trade request/);
  const done = await submitTrade(r.id, userId, { signature: signWith(device, s), pre: [signWith(device, s.pre![0]!)] }, deps);
  expect(done.status).toBe("executed");
});

test("an expired payload is refused; approving again prepares a fresh one", async () => {
  const r = await ask();
  const a = await approve(r.id);
  const s = a.sign as HlSign;
  const body = { signature: signWith(device, s), pre: [signWith(device, s.pre![0]!)] };
  await q("update trade_requests set prepared = jsonb_set(prepared, '{expiresAt}', to_jsonb((now() - interval '1 second')::text)) where id = $1", [r.id]);
  await expect(submitTrade(r.id, userId, body, deps)).rejects.toThrow(/expired\. Approve again/);
  expect(relayed).toEqual([]);
  await new Promise((res) => setTimeout(res, 5));
  const b = await approve(r.id);
  const s2 = b.sign as HlSign;
  expect(s2.nonce).toBeGreaterThan(s.nonce);
  // the old signatures do not fit the new payload
  await expect(submitTrade(r.id, userId, body, deps)).rejects.toThrow(/was not signed by/);
  const done = await submitTrade(r.id, userId, { signature: signWith(device, s2), pre: [signWith(device, s2.pre![0]!)] }, deps);
  expect(done.status).toBe("executed");
  // a request that never got its signature expires with nothing traded
  const c = await ask({ id: "never-signed" });
  await approve(c.id);
  await q("update trade_requests set expires_at = now() - interval '1 second', prepared = jsonb_set(prepared, '{expiresAt}', to_jsonb((now() - interval '1 second')::text)) where id = $1", [c.id]);
  await expireTrades(notify, userId);
  expect((await getTrade(c.id, userId))!).toMatchObject({ status: "expired", result: { reason: "approved, but no device signed it in time" } });
  expect((await positions()).length).toBe(1);
});

test("a request that is not waiting for a signature cannot be submitted, and a cancelled or switched-off one does not trade", async () => {
  const pending = await ask();
  const junk = { signature: { r: "0x1", s: "0x1", v: 27 } };
  await expect(submitTrade(pending.id, userId, junk, deps)).rejects.toThrow(/not waiting for a signature/);
  // stop everything (and any other cancel) reaches a payload nobody signed yet
  const a = await approve(pending.id);
  expect(await cancelRequests({ userId }, "everything was stopped")).toBe(1);
  const s = a.sign as HlSign;
  await expect(submitTrade(pending.id, userId, { signature: signWith(device, s), pre: [signWith(device, s.pre![0]!)] }, deps)).rejects.toThrow(/not waiting for a signature/);
  // the key is switched off after the payload was prepared: the signature is good, the order is still not sent
  const r2 = await ask({ id: "second" });
  const b = await approve(r2.id);
  await q("update trade_keys set enabled = false where id = $1", [keyId]);
  const s2 = b.sign as HlSign;
  const done = await submitTrade(r2.id, userId, { signature: signWith(device, s2), pre: [signWith(device, s2.pre![0]!)] }, deps);
  expect(done.status).toBe("failed");
  expect(done.result.reason).toMatch(/switched off/);
  expect(relayed).toEqual([]);
  // and with the key off nothing new can even be asked
  await expect(ask({ id: "third" })).rejects.toThrow(/switched off/);
  // the old server-side path is gone: the executor itself refuses a live order
  expect(await execute({ userId, mode: "live", action: open(), limits })).toMatchObject({ ok: false, status: "rejected" });
});

test("an order the exchange does not fill fails with its reason, and exits it did not take are not claimed", async () => {
  const r = await ask();
  const a = await approve(r.id);
  const s = a.sign as HlSign;
  answer = (action) => (action.type === "order" ? { status: "ok", response: { type: "order", data: { statuses: [{ error: "Insufficient margin to place order." }] } } } : { status: "ok" });
  const done = await submitTrade(r.id, userId, { signature: signWith(device, s), pre: [signWith(device, s.pre![0]!)] }, deps);
  expect(done.status).toBe("failed");
  expect(done.result.reason).toMatch(/Insufficient margin/);
  expect((await positions()).length).toBe(0);
  // filled, but the exchange refused the children: the position is recorded without on-exchange exits
  const r2 = await ask({ id: "children" });
  const b = await approve(r2.id);
  const s2 = b.sign as HlSign;
  answer = (action) => (action.type === "order" ? filledAt(PX, action.orders[0].s, [{ error: "Invalid TP/SL price." }, "waitingForFill"]) : { status: "ok" });
  const ok = await submitTrade(r2.id, userId, { signature: signWith(device, s2), pre: [signWith(device, s2.pre![0]!)] }, deps);
  expect(ok.status).toBe("executed");
  expect(ok.result.exits_on_venue).toBe(false);
  expect(ok.result.detail).toMatch(/did not take the stop and target \(Invalid TP\/SL price\.\)/);
  // a refused leverage change stops before the order
  relayed = [];
  const r3 = await ask({ id: "lev" });
  const c = await approve(r3.id);
  const s3 = c.sign as HlSign;
  answer = () => ({ status: "err", response: "Cannot change leverage right now." });
  const no = await submitTrade(r3.id, userId, { signature: signWith(device, s3), pre: [signWith(device, s3.pre![0]!)] }, deps);
  expect(no.status).toBe("failed");
  expect(no.result.reason).toMatch(/refused the leverage change/);
  expect(relayed.map((x) => x.action.type)).toEqual(["updateLeverage"]);
});

test("stop everything closes practice at once and returns how many live positions still need a device signature; signing closes them", async () => {
  // one live position (signed), one practice position
  const r = await ask();
  const a = await approve(r.id);
  const s = a.sign as HlSign;
  await submitTrade(r.id, userId, { signature: signWith(device, s), pre: [signWith(device, s.pre![0]!)] }, deps);
  const pr = await requestTrade({ userId, source: "chat", mode: "practice", action: open({ id: "practice", size: { usd: 5 }, leverage: 1 }), limits, plan: "practice" }, { notify });
  expect((await approveTrade(pr.id, userId, { notify })).status).toBe("executed");
  const waiting = await ask({ id: "waiting" });
  events = []; relayed = [];

  const k = await killAll(userId, { notify });
  expect(k.requestsCancelled).toBe(1);
  expect(k.closed.length).toBe(1);        // the practice position
  expect(k.failed).toEqual([]);
  expect(k.needsSignature).toBe(1);       // the live one: only its key can close it
  expect(k.signRequests.length).toBe(1);
  expect(relayed).toEqual([]);            // nothing was sent to the exchange
  expect((await getTrade(waiting.id, userId))!.status).toBe("rejected");
  const live = (await positions()).find((p) => p.mode === "live");
  expect(live.closed_at).toBeNull();
  const req = (await getTrade(k.signRequests[0]!, userId))!;
  expect(req).toMatchObject({ kind: "close", source: "system", urgent: true, status: "pending", keyAddress: device.address });
  expect(req.order.position_ids).toEqual([live.id]);
  expect(events.find((e) => e.type === "trade_request" && e.urgent)).toMatchObject({ requestId: req.id, kind: "close" });
  const ttl = Number(await config("trade.urgent_ttl_secs"));
  expect(Math.abs((new Date(req.expiresAt).getTime() - new Date(req.createdAt).getTime()) / 1000 - ttl)).toBeLessThan(2);
  // stopping again neither stacks a second request nor cancels the one a device may be signing
  const again = await killAll(userId, { notify });
  expect(again).toMatchObject({ needsSignature: 1, requestsCancelled: 0, signRequests: k.signRequests });
  const reqs = await q<any>("select id, status from trade_requests where user_id = $1 and kind = 'close' and status in ('pending','approved')", [userId]);
  expect(reqs.length).toBe(1);

  // the device approves: a reduce-only close, plus the cancel of the stop and target left resting
  resting = [
    { coin: "ETH", oid: 71, isTrigger: true, reduceOnly: true, triggerPx: "2375.0", side: "A" },
    { coin: "ETH", oid: 72, isTrigger: true, reduceOnly: true, triggerPx: "2750.0", side: "A" },
    { coin: "ETH", oid: 73, isTrigger: true, reduceOnly: true, triggerPx: "1999.0", side: "A" }, // not tome's: left alone
    { coin: "BTC", oid: 74, isTrigger: true, reduceOnly: true, triggerPx: "2375.0", side: "A" },
  ];
  const c = await approve(reqs[0].id);
  const cs = c.sign as HlSign;
  const slip = Number(await config("hl.max_slippage_bps"));
  expect(cs.action).toEqual({ type: "order", orders: [{ a: 1, b: false, p: String(iocPrice(PX, false, 4, slip)), s: "0.016", r: true, t: { limit: { tif: "Ioc" } } }], grouping: "na" });
  expect(cs.pre).toBeUndefined();
  expect(cs.post).toEqual([{ action: { type: "cancel", cancels: [{ a: 1, o: 71 }, { a: 1, o: 72 }] }, nonce: cs.nonce + 1 }]);
  expect(c.summary.join("\n")).toMatch(/close 0\.016 ETH long \(sell, reduce only\)/);
  expect(c.summary.join("\n")).toMatch(/Then cancels the stop and target orders/);
  answer = (action) => (action.type === "order" ? filledAt(PX - 10, "0.016") : { status: "ok", response: { type: "cancel" } });
  const done = await submitTrade(c.trade.id, userId, { signature: signWith(device, cs), post: [signWith(device, cs.post![0]!)] }, deps);
  expect(done.status, JSON.stringify(done.result)).toBe("executed");
  expect(relayed.map((x) => x.action.type)).toEqual(["order", "cancel"]); // the close first, the cancel only after it filled
  const after = (await positions()).find((p) => p.id === live.id);
  expect(after.closed_at).not.toBeNull();
  expect(Number(after.exit_px)).toBe(PX - 10);
  expect(Number(after.pnl_usd)).toBeCloseTo((PX - 10 - (PX + 1)) * 0.016, 6);
  expect(events.some((e) => e.type === "exit" && e.positionId === live.id)).toBe(true);
  // the fills tome relayed itself are not counted a second time by the reconciler
  const fills = [{ coin: "ETH", px: String(PX - 10), sz: "0.016", side: "A", time: Date.now(), startPosition: "0.016", oid: 1001, tid: 5 }];
  expect((await reconcileHl({ fills: mine(fills) })).length).toBe(0);
  expect((await killAll(userId, { notify })).needsSignature).toBe(0);
});

test("the reconciler records a stop the exchange fired, once, at the real fill price", async () => {
  const r = await ask();
  const a = await approve(r.id);
  const s = a.sign as HlSign;
  const done = await submitTrade(r.id, userId, { signature: signWith(device, s), pre: [signWith(device, s.pre![0]!)] }, deps);
  const pid = done.result.positionId;
  const t = Date.now() + 1000;
  const fills = [
    { coin: "ETH", px: "2501", sz: "0.016", side: "B", time: t - 500, startPosition: "0", oid: 1002, tid: 1 },  // tome's own entry: already known by its order id
    { coin: "BTC", px: "60000", sz: "0.001", side: "A", time: t, startPosition: "0.001", oid: 9, tid: 2 },     // another market
    { coin: "ETH", px: "2371.5", sz: "0.016", side: "A", time: t, startPosition: "0.016", oid: 71, tid: 3 },    // the stop, filled a little under its trigger
  ];
  const out = await reconcileHl({ fills: mine(fills) });
  expect(out.length).toBe(1);
  expect(out[0]).toMatchObject({ positionId: pid, userId, reason: "stop" });
  const [p] = await positions();
  expect(p.closed_at).not.toBeNull();
  expect(Number(p.exit_px)).toBe(2371.5);
  expect(Number(p.pnl_usd)).toBeCloseTo((2371.5 - (PX + 1)) * 0.016, 6);
  // the same fills again change nothing
  expect((await reconcileHl({ fills: mine(fills) })).length).toBe(0);
});

test("a Solana payload: the notice is fixed, and only the prepared transaction signed by the registered key passes", () => {
  expect(SOL_EXITS_NOTICE).toBe("Stops and targets on Solana only fire while a device holding this key is open.");
  const key = Keypair.generate(), other = Keypair.generate();
  const blockhash = Keypair.generate().publicKey.toBase58();
  const build = (lamports: number, payer = key.publicKey) => new Transaction({ feePayer: payer, blockhash, lastValidBlockHeight: 1 }).add(SystemProgram.transfer({ fromPubkey: payer, toPubkey: payer, lamports }));
  const b64 = (t: Transaction) => t.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
  const txBase64 = b64(build(1000));
  const p: Prepared = { sign: { venue: "solana", network: "devnet", keyAddress: key.publicKey.toBase58(), txBase64, expiresAt: new Date(Date.now() + 20_000).toISOString() }, summary: [], ctx: {} };
  const signed = (t: Transaction, k: Keypair) => { t.sign(k); return b64(t); };
  expect(() => verifySubmission(p, { signedTxBase64: signed(Transaction.from(Buffer.from(txBase64, "base64")), key) })).not.toThrow();
  // tampered: a different amount, signed by the right key
  expect(() => verifySubmission(p, { signedTxBase64: signed(build(999_999), key) })).toThrow(/not the one tome prepared/);
  // signed by another key
  expect(() => verifySubmission(p, { signedTxBase64: signed(build(1000, other.publicKey), other) })).toThrow(SubmitError);
  // not signed at all, and a Hyperliquid style body
  expect(() => verifySubmission(p, { signedTxBase64: txBase64 })).toThrow(/does not verify/);
  expect(() => verifySubmission(p, { signature: { r: "0x1", s: "0x1", v: 27 } })).toThrow(/signedTxBase64/);
});

test("Live = mainnet: a perp that leaves the network out is prepared for Hyperliquid mainnet, with no tome cap; the kill switch stops it", async () => {
  // a mainnet key (what sign-up registers since 2026-12-25); the exchange is the mock, nothing is sent anywhere real
  const mk = newKey();
  const mkId = (await one<{ id: string }>("insert into trade_keys (user_id, kind, label, network, address, location, enabled, proven_at) values ($1,'evm_pk','Main key','hyperliquid:mainnet',$2,'extension',true,now()) returning id", [userId, mk.address]))!.id;
  const mainAcct = (await one<{ id: string }>("insert into accounts (user_id, venue, network, address, agent_address, trade_key_id) values ($1,'hyperliquid','mainnet',$2,$2,$3) returning id", [userId, mk.address, mkId]))!.id;
  const { network: _n, ...noNet } = open({ size: { usd: 900 }, leverage: 1, stopPct: undefined, targetPct: undefined });
  const big: Limits = { budgetUsd: 1000, maxPerTradeUsd: 1000, maxLeverage: 5, maxRuns: 1 };
  const r = await requestTrade({ userId, source: "chat", mode: "live", action: noNet as Action, limits: big, plan: "A large live long with no tome cap." }, deps);
  expect(r.order).toMatchObject({ network: "mainnet", account_id: mainAcct, key_address: mk.address, size_usd: 900 });
  const a = await approve(r.id);
  expect(a.sign).toMatchObject({ venue: "hyperliquid", network: "mainnet", keyAddress: mk.address });
  // a testnet-hash signature does not recover to the key; the mainnet one does and is relayed as prepared
  const s = a.sign as HlSign;
  const sigTest = signL1Action(mk.privateKey, s.action, null, s.nonce, null, false);
  await expect(submitTrade(r.id, userId, { signature: sigTest }, deps)).rejects.toThrow(SubmitError);
  const sig = signL1Action(mk.privateKey, s.action, null, s.nonce, null, true);
  const done = await submitTrade(r.id, userId, { signature: sig }, deps);
  expect(done.status).toBe("executed");
  expect(relayed.length).toBe(1);
  const pos = await one<any>("select network from positions where account_id = $1", [mainAcct]);
  expect(pos.network).toBe("mainnet");
  // the kill switch (config hl.mainnet_enabled) refuses new live mainnet requests
  await q("update config set value = 'false' where key = 'hl.mainnet_enabled'");
  try {
    await expect(requestTrade({ userId, source: "chat", mode: "live", action: { ...(noNet as Action), id: "t-off" }, limits: big, plan: "Asked while the switch is off." }, deps)).rejects.toThrow(/Hyperliquid is switched off/);
  } finally {
    await q("update config set value = 'true' where key = 'hl.mainnet_enabled'");
  }
});
