// Hyperliquid prediction markets on MAINNET (Live = mainnet, owner 2026-12-25; no tome caps), against real
// Postgres (tome_test) and two fake exchanges: one stands in for the testnet (TOME_HL_API_URL, 12248) and one for
// mainnet (12249), reached only through the plugin's outcomeVenue seam, so nothing here can reach the real
// exchange. No real order, no real key: the "device" is the real vault code holding a throwaway key made here.
// Run: TOME_DATABASE_URL=postgres:///tome_test npx vitest run test/hl-outcomes-mainnet.it.test.ts
import { test, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { secp256k1 } from "@noble/curves/secp256k1";
import { q, one, config } from "@tome/db";
import type { Action, Limits } from "@tome/core";
import { startFakeHl, type FakeHl } from "@tome/hl/fake";
import { ExchangeClient, InfoClient, privateKeyToAddress, recoverL1Signer, signL1Action, outcomeIocPrice, outcomeShares, type Network, type Signature } from "@tome/hl";
import { createVault, memoryStorage } from "../../../packages/vault/src/index.ts";
import { requestTrade, requestClose, approveTrade, submitTrade, needsSignature, settleOutcomePositions, SubmitError, type SignRequest, type TradeView } from "../src/index.ts";
import { outcomeVenue, resetOutcomeCache } from "../src/venues/hl-outcomes.ts";

let testnet: FakeHl, mainnet: FakeHl;
let userId = "", accountId = "";
let device: { vault: ReturnType<typeof createVault>; keyId: string; address: string; hex: string };
const relayed: Network[] = [];
const orig = { ...outcomeVenue };
/** what the mainnet fake reports as the account's spot USDC (null: the fake's own 1000) */
let spotUsdcOverride: number | null = null;

const YES = "outcome:9001:yes";
const limits: Limits = { budgetUsd: 100, maxPerTradeUsd: 50, maxLeverage: 5, maxRuns: 1 };
const buy = (market: string, usd = 10, over: Partial<Action> = {}): Action => ({ id: `m-${Math.random().toString(36).slice(2)}`, venue: "hyperliquid", network: "mainnet", kind: "buy", market, size: { usd }, label: `Buy ${market}`, ...over });
const ask = (mode: "practice" | "live", a: Action) => requestTrade({ userId, source: "chat", mode, action: a, limits, plan: "The market looks mispriced." });
const approveSign = async (id: string) => { const r = await approveTrade(id, userId); if (!needsSignature(r)) throw new Error(`expected a payload to sign, got ${r.status}: ${JSON.stringify((r as TradeView).result)}`); return r as SignRequest; };
const deviceSign = async (r: SignRequest): Promise<{ signature: Signature }> => {
  const s = r.sign as any;
  return { signature: (await device.vault.signHlAction({ keyId: device.keyId, action: s.action, nonce: s.nonce, network: s.network })) as Signature };
};
const positions = () => q<any>("select p.* from positions p join accounts a on a.id = p.account_id where a.user_id = $1 order by p.opened_at, p.id", [userId]);
const setMainnet = (on: boolean) => q("update config set value = $1 where key = 'hl.mainnet_enabled'", [JSON.stringify(on)]);

async function newDevice() {
  const vault = createVault(memoryStorage());
  await vault.create("correct horse battery");
  const hex = Buffer.from(secp256k1.utils.randomPrivateKey()).toString("hex");
  const pub = await vault.importKey({ kind: "evm_pk", secret: hex, label: "test", network: "hyperliquid:mainnet" });
  expect(pub.address.toLowerCase()).toBe(privateKeyToAddress(hex).toLowerCase());
  return { vault, keyId: pub.id, address: pub.address.toLowerCase(), hex };
}

class LowSpot extends InfoClient {
  override async spotClearinghouseState(user: string) {
    const r = await super.spotClearinghouseState(user);
    if (spotUsdcOverride === null) return r;
    return { ...r, balances: r.balances.map((b: any) => (b.coin === "USDC" ? { ...b, total: String(spotUsdcOverride), hold: "0" } : b)) };
  }
}

beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
  // the kill switch is on since migration 0036 (Live = mainnet); made sure here, turned off and on by a test, left on
  await setMainnet(true);
  testnet = await startFakeHl({ port: 12248 });
  mainnet = await startFakeHl({ port: 12249 });
  process.env.TOME_HL_API_URL = testnet.url;
  outcomeVenue.info = (net) => (net === "mainnet" ? new LowSpot(mainnet.url) : orig.info(net));
  // the mainnet relay goes to the mainnet fake, so HL_ALLOW_MAINNET never comes into it here
  outcomeVenue.relay = (net, action, nonce, signature) => { relayed.push(net); return net === "mainnet" ? ExchangeClient.relayL1(mainnet.url, action, nonce, signature, null) : orig.relay(net, action, nonce, signature); };
});
beforeEach(async () => {
  resetOutcomeCache();
  spotUsdcOverride = null;
  relayed.length = 0;
  for (const f of [testnet, mainnet]) { f.state.settled = {}; f.state.reject = null; }
  userId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`hm${Date.now()}${Math.floor(Math.random() * 1e6)}`]))!.id;
  device = await newDevice();
  const keyId = (await one<{ id: string }>("insert into trade_keys (user_id, kind, label, network, address, location, enabled, proven_at) values ($1,'evm_pk','Main key','hyperliquid:mainnet',$2,'extension',true,now()) returning id", [userId, device.address]))!.id;
  accountId = (await one<{ id: string }>("insert into accounts (user_id, venue, network, address, agent_address, trade_key_id) values ($1,'hyperliquid','mainnet',$2,$2,$3) returning id", [userId, device.address, keyId]))!.id;
});

test("mainnet switched off: a live buy is refused at request, and at prepare when it went off in between", async () => {
  const r = await ask("live", buy(YES, 10)); // asked while the switch is on
  await setMainnet(false);
  try {
    await expect(ask("live", buy(YES, 10))).rejects.toThrow(/Hyperliquid is switched off/);
    const v = (await approveTrade(r.id, userId)) as TradeView;
    expect(needsSignature(v as any)).toBe(false);
    expect(v.status).toBe("failed");
    expect(JSON.stringify(v.result)).toMatch(/Hyperliquid is switched off/);
  } finally {
    await setMainnet(true);
  }
  expect(mainnet.posts.length).toBe(0);
});

test("no tome cap: a large buy is asked and prepared (the user's own limits still apply); without enough spot USDC it is refused", async () => {
  const big: Limits = { budgetUsd: 5000, maxPerTradeUsd: 5000, maxLeverage: 1, maxRuns: 1 };
  const r = await requestTrade({ userId, source: "chat", mode: "live", action: buy(YES, 500), limits: big, plan: "A large buy." });
  expect(r.order).toMatchObject({ network: "mainnet", size_usd: 500 });
  const v = await approveSign(r.id);
  expect(v.sign).toMatchObject({ network: "mainnet" });
  expect(mainnet.posts.length).toBe(0); // prepared only; nothing sent
  spotUsdcOverride = 3;
  await expect(ask("live", buy(YES, 10))).rejects.toThrow(/Move USDC from perps to spot/);
});

test("a buy that leaves the network out goes to mainnet", async () => {
  const { network: _n, ...noNet } = buy(YES, 10);
  const r = await ask("live", noNet as Action);
  expect(r.order).toMatchObject({ plugin: "hl-outcomes", network: "mainnet", account_id: accountId });
  const p = await ask("practice", { ...(noNet as Action), id: "m-practice" });
  expect(p.order).toMatchObject({ network: "mainnet", mode: "practice" });
});

test("live mainnet buy: prepared for mainnet, a testnet-hash signature is refused, the mainnet one fills, the position records mainnet", async () => {
  const r = await ask("live", buy(YES, 10));
  expect(r.order).toMatchObject({ plugin: "hl-outcomes", network: "mainnet", mode: "live", account_id: accountId, key_address: device.address });
  expect(r.quote.source).toBe("Hyperliquid mainnet outcome mid");
  const a = await approveSign(r.id);
  const s = a.sign as any;
  expect(s).toMatchObject({ venue: "hyperliquid", network: "mainnet", keyAddress: device.address, vaultAddress: null });
  const worst = outcomeIocPrice(0.62, true, Number(await config("hl.outcome_max_slippage_bps")));
  const shares = outcomeShares(10, worst);
  expect(s.action).toEqual({ type: "order", orders: [{ a: 100_090_010, b: true, p: String(worst), s: String(shares), r: false, t: { limit: { tif: "Ioc" } } }], grouping: "na" });
  expect(a.summary[0]).toMatch(/^Hyperliquid mainnet prediction market: buy/);

  // the same key signing the TESTNET hash of the same action is refused, and nothing is sent
  const wrong = signL1Action(device.hex, s.action, null, s.nonce, null, false);
  await expect(submitTrade(r.id, userId, { signature: wrong })).rejects.toThrow(SubmitError);
  expect(relayed).toEqual([]);

  const body = await deviceSign(a);
  expect(recoverL1Signer(s.action, null, s.nonce, null, true, body.signature)).toBe(device.address);
  const done = await submitTrade(r.id, userId, body);
  expect(done.status).toBe("executed");
  expect(relayed).toEqual(["mainnet"]);
  expect(testnet.posts.length).toBe(0);
  const sent = mainnet.posts.at(-1);
  expect(JSON.stringify(sent.action)).toBe(JSON.stringify(s.action));
  expect(sent).toMatchObject({ nonce: s.nonce, signature: body.signature });
  const [p] = await positions();
  expect(p).toMatchObject({ mode: "live", market: YES, network: "mainnet", account_id: accountId, closed_at: null });
  expect(Number(p.size)).toBe(shares);

  // the close reads and sells on mainnet too (the mainnet fake credits shares to the testnet-hash signer, so set them)
  mainnet.state.spot[device.address] = { "+90010": { total: shares, entryNtl: shares * worst } };
  const c = await requestClose({ userId, source: "chat", positionIds: [p.id], reason: "closed early", plan: "Out." });
  expect(c!.order).toMatchObject({ plugin: "hl-outcomes", network: "mainnet" });
  expect(c!.quote.source).toBe("Hyperliquid mainnet outcome mid");
  const ca = await approveSign(c!.id);
  expect((ca.sign as any).network).toBe("mainnet");
  expect((ca.sign as any).action.orders[0]).toMatchObject({ a: 100_090_010, b: false, s: String(shares) });
  await submitTrade(c!.id, userId, await deviceSign(ca));
  expect(relayed).toEqual(["mainnet", "mainnet"]);
  const rows = await positions();
  expect(rows.map((x) => [x.network, x.closed_at !== null])).toEqual([["mainnet", true]]);
}, 30_000);

test("settlement checks each position on its own network", async () => {
  // a testnet practice position and a mainnet one on the same outcome id: two different markets
  const t = (await approveTrade((await ask("practice", buy("outcome:9002:yes", 10, { network: "testnet" }))).id, userId)) as TradeView;
  const m = (await approveTrade((await ask("practice", buy("outcome:9002:yes", 10))).id, userId)) as TradeView;
  expect([t.status, m.status]).toEqual(["executed", "executed"]);
  expect((await positions()).map((x) => x.network).sort()).toEqual(["mainnet", "testnet"]);
  mainnet.state.settled[9002] = 1;
  const settled = (await settleOutcomePositions()).filter((s) => s.userId === userId);
  expect(settled).toHaveLength(1);
  const rows = await positions();
  expect(rows.find((x) => x.network === "mainnet")!.closed_at).not.toBeNull();
  expect(Number(rows.find((x) => x.network === "mainnet")!.exit_px)).toBe(1);
  expect(rows.find((x) => x.network === "testnet")!.closed_at).toBeNull();
});

afterAll(async () => {
  await setMainnet(true).catch(() => {}); // on by default since migration 0036 (Live = mainnet)
  Object.assign(outcomeVenue, orig);
  delete process.env.TOME_HL_API_URL;
  // leave nothing open in tome_test: the engine's watcher prices every open position
  await q(
    `update positions p set closed_at = now(), exit_px = entry_px, pnl_usd = 0 from accounts a join users u on u.id = a.user_id
      where a.id = p.account_id and p.closed_at is null and u.username like 'hm%'`,
  );
  await testnet?.close();
  await mainnet?.close();
});
