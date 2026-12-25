// Hyperliquid prediction markets (venue plugin hl-outcomes) against real Postgres (tome_test) and the fake
// testnet exchange (packages/hl/test/fake-hl.ts on 12243). Since Live = mainnet (2026-12-25) the default network is
// mainnet; this file names "testnet" on purpose: it proves the machinery against the fake, which serves only the testnet URL.
// The "device" is the real vault code
// (packages/vault) holding a throwaway key made here; the server only ever sees its address.
// Run: TOME_DATABASE_URL=postgres:///tome_test pnpm --filter @tome/executor test
import { test, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { secp256k1 } from "@noble/curves/secp256k1";
import { q, one, config } from "@tome/db";
import type { Action, Limits } from "@tome/core";
import { startFakeHl, type FakeHl } from "@tome/hl/fake";
import { privateKeyToAddress, roundOutcomePrice, outcomeIocPrice, outcomeShares, type Signature } from "@tome/hl";
import { createVault, memoryStorage } from "../../../packages/vault/src/index.ts";
import {
  requestTrade, requestClose, approveTrade, submitTrade, needsSignature, closeOrAsk, markFor, findOutcomes, outcomeDetail, settleOutcomePositions,
  OUTCOME_EXITS_NOTICE, SubmitError, type SignRequest, type TradeView,
} from "../src/index.ts";
import { resetOutcomeCache } from "../src/venues/hl-outcomes.ts";

const PORT = 12243;
let fake: FakeHl;
let userId = "", accountId = "";
let device: { vault: ReturnType<typeof createVault>; keyId: string; address: string };

const YES = "outcome:9001:yes", NO = "outcome:9001:no";
const limits: Limits = { budgetUsd: 100, maxPerTradeUsd: 50, maxLeverage: 5, maxRuns: 1 };
const buy = (market: string, usd = 10, over: Partial<Action> = {}): Action => ({ id: `o-${Math.random().toString(36).slice(2)}`, venue: "hyperliquid", kind: "buy", market, size: { usd }, label: `Buy ${market}`, network: "testnet", ...over });
const ask = (mode: "practice" | "live", a: Action) => requestTrade({ userId, source: "chat", mode, action: a, limits, plan: "The market looks mispriced." });
const approveSign = async (id: string) => { const r = await approveTrade(id, userId); if (!needsSignature(r)) throw new Error(`expected a payload to sign, got ${r.status}: ${JSON.stringify((r as TradeView).result)}`); return r as SignRequest; };
/** The device: the real vault signs exactly what the server prepared. */
const deviceSign = async (r: SignRequest, v = device): Promise<{ signature: Signature }> => {
  const s = r.sign as any;
  return { signature: (await v.vault.signHlAction({ keyId: v.keyId, action: s.action, nonce: s.nonce, network: s.network })) as Signature };
};
const positions = () => q<any>("select p.* from positions p join accounts a on a.id = p.account_id where a.user_id = $1 order by p.opened_at, p.id", [userId]);
const mid = () => fake.state.outcomes.find((o) => o.outcome === 9001)!.yes;

async function newDevice() {
  const vault = createVault(memoryStorage());
  await vault.create("correct horse battery");
  const hex = Buffer.from(secp256k1.utils.randomPrivateKey()).toString("hex");
  const pub = await vault.importKey({ kind: "evm_pk", secret: hex, label: "test", network: "hyperliquid:testnet" });
  expect(pub.address.toLowerCase()).toBe(privateKeyToAddress(hex).toLowerCase());
  return { vault, keyId: pub.id, address: pub.address.toLowerCase() };
}

beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
  fake = await startFakeHl({ port: PORT });
  process.env.TOME_HL_API_URL = fake.url;
  fake.state.outcomes.push({ outcome: 9003, name: "Recurring", description: "class:priceBinary|underlying:ETH|expiry:20200101-0000|targetPrice:3000|period:1d", yes: 0.5 });
});
afterAll(async () => { delete process.env.TOME_HL_API_URL; await fake?.close(); });
beforeEach(async () => {
  resetOutcomeCache();
  fake.state.settled = {};
  fake.state.reject = null;
  userId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`ho${Date.now()}${Math.floor(Math.random() * 1e6)}`]))!.id;
  device = await newDevice();
  // what registration stores (services/api/src/trade-keys.ts): public data only
  const keyId = (await one<{ id: string }>("insert into trade_keys (user_id, kind, label, network, address, location, enabled, proven_at) values ($1,'evm_pk','Test key','hyperliquid:testnet',$2,'extension',true,now()) returning id", [userId, device.address]))!.id;
  accountId = (await one<{ id: string }>("insert into accounts (user_id, venue, network, address, agent_address, trade_key_id) values ($1,'hyperliquid','testnet',$2,$2,$3) returning id", [userId, device.address, keyId]))!.id;
});

test("finding markets on the fake: question text, both sides with prices, ended markets left out", async () => {
  const all = await findOutcomes("", { network: "testnet" });
  expect(all.map((c) => c.id).sort()).toEqual([9001, 9002]); // 9003 expired in 2020
  const btc = await findOutcomes("btc above", { network: "testnet" });
  expect(btc).toHaveLength(1);
  expect(btc[0]).toMatchObject({ id: 9001, kind: "recurring", network: "testnet", question: "Will BTC be above 60000 at 2099-12-31 06:00 UTC? (1d market)" });
  expect(btc[0]!.sides.map((s) => [s.side, s.market, s.coin, s.assetId, s.mid])).toEqual([
    ["yes", YES, "#90010", 100_090_010, 0.62],
    ["no", NO, "#90011", 100_090_011, 0.38],
  ]);
  await expect(findOutcomes("btc", { network: "devnet" })).rejects.toThrow(/testnet or mainnet/);
  const d = await outcomeDetail(9002, { network: "testnet" });
  expect(d).toMatchObject({ id: 9002, open: true, settled: null, question: "Will the test ceasefire hold through March?" });
  expect(d.books.yes.coin).toBe("#90020");
  expect(d.books.yes.bids[0]!.px).toBeLessThan(0.35);
  expect(d.books.no.asks[0]!.px).toBeGreaterThan(0.65);
});

test("practice buy and sell: fills at the mid with practice slippage, whole shares, nothing sent to the exchange", async () => {
  const before = fake.posts.length;
  const r = await ask("practice", buy(YES, 10));
  expect(r.order).toMatchObject({ venue: "hyperliquid", network: "testnet", mode: "practice", market: YES, side: "long", leverage: 1, asset_index: 100_090_010, sz_decimals: 0, side_name: "Yes", key_address: null });
  expect(r.order.plugin).toBe("hl-outcomes");
  expect(r.quote.px).toBe(0.62);
  expect(r.exits.on_venue).toBe(false);
  const done = (await approveTrade(r.id, userId)) as TradeView;
  expect(done.status).toBe("executed");
  const slip = Number(await config("hl.practice_slippage_bps"));
  const entry = roundOutcomePrice(0.62 * (1 + slip / 10_000));
  const shares = outcomeShares(10, entry);
  expect(shares).toBe(16);
  const [p] = await positions();
  expect(p).toMatchObject({ mode: "practice", venue: "hyperliquid", market: YES, side: "long", network: "testnet", closed_at: null });
  expect(Number(p.entry_px)).toBeCloseTo(entry, 9);
  expect(Number(p.size)).toBe(16);
  expect(await markFor(p)).toBe(0.62);

  // sell = close the position: a practice close happens on approve
  fake.state.outcomes.find((o) => o.outcome === 9001)!.yes = 0.7;
  const c = await requestClose({ userId, source: "chat", positionIds: [p.id], reason: "closed early", plan: "Take the gain." });
  expect(c!.order).toMatchObject({ plugin: "hl-outcomes", network: "testnet", market: YES });
  const closed = (await approveTrade(c!.id, userId)) as TradeView;
  expect(closed.status).toBe("executed");
  const exit = roundOutcomePrice(0.7 * (1 - slip / 10_000));
  const [after] = await positions();
  expect(Number(after.exit_px)).toBeCloseTo(exit, 9);
  expect(Number(after.pnl_usd)).toBeCloseTo((exit - entry) * 16, 6);
  expect(fake.posts.length).toBe(before);
  fake.state.outcomes.find((o) => o.outcome === 9001)!.yes = 0.62;
});

test("refusals: no shorts, no other network, no leverage, ended markets, below the minimum", async () => {
  await expect(ask("practice", buy(YES, 10, { side: "short" }))).rejects.toThrow(/no shorts/);
  await expect(ask("practice", buy(YES, 10, { network: "devnet" }))).rejects.toThrow(/testnet or mainnet/);
  await expect(ask("practice", buy(YES, 10, { leverage: 3 }))).rejects.toThrow(/no leverage/);
  await expect(ask("practice", buy("outcome:9003:yes", 10))).rejects.toThrow(/has ended/);
  await expect(ask("practice", buy("outcome:424242:yes", 10))).rejects.toThrow(/no outcome market 424242/);
  const least = Number(await config("hl.outcome_min_usd"));
  await expect(ask("practice", buy(YES, least / 2))).rejects.toThrow(/at least/);
  await expect(ask("practice", buy(YES, 10, { kind: "sell" }))).rejects.toThrow(/close it instead/);
});

test("live buy: request, approve, prepare, the vault signs, verify, submit; the exchange got exactly the prepared action", async () => {
  const r = await ask("live", buy(YES, 10, { stopPct: 20 }));
  expect(r.order).toMatchObject({ mode: "live", key_address: device.address, account_id: accountId, max_slippage_bps: Number(await config("hl.outcome_max_slippage_bps")) });
  const a = await approveSign(r.id);
  const s = a.sign as any;
  expect(s).toMatchObject({ venue: "hyperliquid", network: "testnet", keyAddress: device.address, vaultAddress: null });
  const slip = Number(await config("hl.outcome_max_slippage_bps"));
  const worst = outcomeIocPrice(0.62, true, slip);
  const shares = outcomeShares(10, worst);
  // a normal order action: one IOC limit on asset 100_000_000 + enc, grouping na, no builder, no priority fee
  expect(s.action).toEqual({ type: "order", orders: [{ a: 100_090_010, b: true, p: String(worst), s: String(shares), r: false, t: { limit: { tif: "Ioc" } } }], grouping: "na" });
  expect(Object.keys(s.action)).toEqual(["type", "orders", "grouping"]);
  expect(s.pre).toBeUndefined();
  expect(a.summary.join("\n")).toMatch(new RegExp(`buy ${shares} shares of Yes on "Will BTC be above 60000`));
  expect(a.summary.join("\n")).toContain(OUTCOME_EXITS_NOTICE);
  const before = fake.posts.length;

  // a different key's signature is refused and nothing is sent
  const other = await newDevice();
  await expect(submitTrade(r.id, userId, await deviceSign(a, other))).rejects.toThrow(SubmitError);
  expect(fake.posts.length).toBe(before);

  const body = await deviceSign(a);
  const done = await submitTrade(r.id, userId, body);
  expect(done.status).toBe("executed");
  expect(fake.posts.length).toBe(before + 1);
  const sent = fake.posts.at(-1);
  expect(JSON.stringify(sent.action)).toBe(JSON.stringify(s.action)); // byte for byte, key order included
  expect(sent).toMatchObject({ nonce: s.nonce, signature: body.signature, vaultAddress: null, expiresAfter: null });
  expect(sent.action.orders[0].a).toBe(100_000_000 + 10 * 9001 + 0);

  const [p] = await positions();
  expect(p).toMatchObject({ mode: "live", market: YES, side: "long", network: "testnet", exits_on_venue: false, account_id: accountId });
  expect(Number(p.entry_px)).toBe(worst); // the fake fills at the limit
  expect(Number(p.size)).toBe(shares);
  expect(Number(p.stop_px)).toBeCloseTo(worst * 0.8, 9);
  // the shares sit in the signer's spot balance on the exchange
  expect(fake.state.spot[device.address]?.["+90010"]?.total).toBe(shares);
  const order = await one<any>("select * from orders where account_id = $1 and mode = 'live' order by created_at desc limit 1", [accountId]);
  expect(order).toMatchObject({ status: "filled", market: YES });
});

async function liveBuy(market = YES, usd = 10) {
  const r = await ask("live", buy(market, usd));
  const a = await approveSign(r.id);
  await submitTrade(r.id, userId, await deviceSign(a));
  return (await positions()).find((p) => p.market === market && !p.closed_at)!;
}

test("live sell: closing sells the held shares (IOC below the mid) and records P&L", async () => {
  const p = await liveBuy();
  const entry = Number(p.entry_px), size = Number(p.size);
  fake.state.outcomes.find((o) => o.outcome === 9001)!.yes = 0.8;
  const c = await requestClose({ userId, source: "chat", positionIds: [p.id], reason: "closed early", plan: "Take the gain." });
  expect(c!.order).toMatchObject({ plugin: "hl-outcomes", key_address: device.address, account_label: expect.stringContaining("Hyperliquid prediction market") });
  const a = await approveSign(c!.id);
  const s = a.sign as any;
  const worst = outcomeIocPrice(0.8, false, Number(await config("hl.outcome_max_slippage_bps")));
  expect(s.action).toEqual({ type: "order", orders: [{ a: 100_090_010, b: false, p: String(worst), s: String(size), r: false, t: { limit: { tif: "Ioc" } } }], grouping: "na" });
  const done = await submitTrade(c!.id, userId, await deviceSign(a));
  expect(done.status).toBe("executed");
  expect(JSON.stringify(fake.posts.at(-1).action)).toBe(JSON.stringify(s.action));
  const [after] = await positions();
  expect(after.closed_at).not.toBeNull();
  expect(Number(after.exit_px)).toBe(worst);
  expect(Number(after.pnl_usd)).toBeCloseTo((worst - entry) * size, 6);
  expect(fake.state.spot[device.address]?.["+90010"]?.total ?? 0).toBe(0);
  fake.state.outcomes.find((o) => o.outcome === 9001)!.yes = 0.62;
});

test("live sell when the account holds fewer shares: sells what is there, the rest stays open", async () => {
  const p = await liveBuy();
  const size = Number(p.size);
  fake.state.spot[device.address]!["+90010"]!.total = 5;
  const c = await requestClose({ userId, source: "chat", positionIds: [p.id], reason: "closed early", plan: "Out." });
  const a = await approveSign(c!.id);
  expect((a.sign as any).action.orders[0].s).toBe("5");
  expect(a.summary.join("\n")).toMatch(/fewer shares/);
  await submitTrade(c!.id, userId, await deviceSign(a));
  const rows = await positions();
  const open = rows.filter((r) => !r.closed_at), shut = rows.filter((r) => r.closed_at);
  expect(open.map((r) => Number(r.size))).toEqual([size - 5]);
  expect(shut.map((r) => [Number(r.size), r.network])).toEqual([[5, "testnet"]]);
});

test("a live stop or target cannot close by itself: it becomes an urgent close request for the device", async () => {
  const p = await liveBuy();
  const r = await closeOrAsk([p], "stop", { plan: "The stop was reached." });
  expect(r.asked).toHaveLength(1);
  expect(r.asked[0]).toMatchObject({ urgent: true, kind: "close", keyAddress: device.address });
  expect((await positions())[0].closed_at).toBeNull();
});

test("settlement closes Yes at settleFraction and No at 1 - settleFraction, practice and live, with P&L", async () => {
  const yes = (await approveTrade((await ask("practice", buy("outcome:9002:yes", 10))).id, userId)) as TradeView;
  const no = (await approveTrade((await ask("practice", buy("outcome:9002:no", 10))).id, userId)) as TradeView;
  expect([yes.status, no.status]).toEqual(["executed", "executed"]);
  const live = await liveBuy("outcome:9002:no", 10);
  // a close request still waiting when the market settles is cancelled: the shares were paid out
  const waiting = await requestClose({ userId, source: "chat", positionIds: [live.id], reason: "closed early", plan: "Out." });
  expect(await settleOutcomePositions()).toEqual(expect.not.arrayContaining([expect.objectContaining({ market: "outcome:9002:yes" })]));
  expect((await positions()).every((r) => r.closed_at === null)).toBe(true); // not settled yet: nothing closes

  fake.state.settled[9002] = 1; // Yes won
  const settled = (await settleOutcomePositions()).filter((s) => s.userId === userId);
  expect(settled).toHaveLength(3);
  const rows = await positions();
  for (const r of rows) {
    expect(r.closed_at).not.toBeNull();
    const pays = r.market === "outcome:9002:yes" ? 1 : 0;
    expect(Number(r.exit_px)).toBe(pays);
    expect(Number(r.pnl_usd)).toBeCloseTo((pays - Number(r.entry_px)) * Number(r.size), 6);
  }
  expect(Number(rows.find((r) => r.market === "outcome:9002:yes")!.pnl_usd)).toBeGreaterThan(0);
  expect(Number(rows.find((r) => r.mode === "live")!.pnl_usd)).toBeLessThan(0);
  expect((await one<any>("select status from trade_requests where id = $1", [waiting!.id])).status).toBe("rejected");

  // a split settlement: No pays 1 - f
  fake.state.settled[9002] = 0.25;
  const p = (await approveTrade((await ask("practice", buy("outcome:9001:no", 10))).id, userId)) as TradeView;
  expect(p.status).toBe("executed");
  fake.state.settled[9001] = 0.25;
  await settleOutcomePositions();
  const n = (await positions()).find((r) => r.market === "outcome:9001:no")!;
  expect(Number(n.exit_px)).toBe(0.75);
  expect(mid()).toBe(0.62);
});

// leave nothing open in tome_test: the engine's watcher prices every open position, and these need a network each
afterAll(async () => {
  await q(
    `update positions p set closed_at = now(), exit_px = entry_px, pnl_usd = 0 from accounts a join users u on u.id = a.user_id
      where a.id = p.account_id and p.closed_at is null and u.username like 'ho%'`,
  );
});
