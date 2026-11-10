// Imported trading keys (docs/KEYS.md N4) against tome_test, through the route handlers the way server.ts
// calls them, and through the executor for what a key's switch then allows. Every key here is made at
// run time and thrown away. No order is sent: the exchange client's postL1 is replaced for the live path.
// Run: TOME_DATABASE_URL=postgres:///tome_test pnpm --filter @tome/api test
import { test, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import crypto from "node:crypto";
import { Keypair } from "@solana/web3.js";
import { q, one, config, setConfig } from "@tome/db";
import { ExchangeClient, privateKeyToAddress } from "@tome/hl";
import { execute, hlAccount, practiceAccount, solPracticeAccount, solLiveAccount, requestTrade, unseal, KEY_OFF } from "@tome/executor";
import type { Action, Limits } from "@tome/core";
import { tradeKeyRoutes, readEvmKey, readSolKey, assertTestnet, type HlChecks } from "../src/trade-keys.ts";
import { hlStatus } from "../src/hl.ts";

const json = (res: any, code: number, body: unknown) => { res.code = code; res.body = body; };
const body = async (req: any) => { if (req.broken) throw new SyntaxError(`Unexpected token in JSON: ${req.broken}`); return req.payload ?? {}; };
// Hyperliquid's answers are stubbed: nothing listed, nothing approved (one test below swaps them)
let checks: HlChecks = { extraAgents: async () => [], maxBuilderFee: async () => 0 };
const routes = tradeKeyRoutes(json, body, { extraAgents: (u) => checks.extraAgents(u), maxBuilderFee: (u, b) => checks.maxBuilderFee(u, b) });

/** everything any route answered, and every secret in every form it could leak in */
const answers: string[] = [];
const secrets: string[] = [];

async function call(userId: string, method: string, path: string, payload?: unknown, opt: { tokenId?: string; broken?: string } = {}): Promise<{ code: number; body: any }> {
  for (const [m, re, h] of routes) {
    const match = path.match(re);
    if (m !== method || !match) continue;
    const res: any = {};
    await h({ url: path, method, payload, broken: opt.broken, headers: {} } as any, res, { userId, tokenId: opt.tokenId }, match);
    answers.push(JSON.stringify(res.body));
    return res;
  }
  throw new Error(`no route ${method} ${path}`);
}

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58(bytes: Uint8Array): string {
  let n = BigInt("0x" + Buffer.from(bytes).toString("hex")), s = "";
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; s = "1" + s; }
  return s;
}
function evmKey() {
  const hex = crypto.randomBytes(32).toString("hex");
  secrets.push(hex);
  return { hex, address: privateKeyToAddress(`0x${hex}`).toLowerCase() };
}
function solKey() {
  const kp = Keypair.generate();
  const b58 = base58(kp.secretKey), arr = JSON.stringify(Array.from(kp.secretKey));
  secrets.push(b58, arr, Buffer.from(kp.secretKey).toString("base64"), Buffer.from(kp.secretKey).toString("hex"), arr.slice(1, 60));
  return { kp, b58, arr, address: kp.publicKey.toBase58() };
}
const mainAddr = () => "0x" + crypto.randomBytes(20).toString("hex");
const stamp = Date.now().toString(36);
let n = 0;
const user = async () => (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`tk_${stamp}_${++n}`]))!.id;
const acctOf = (keyId: string) => one<any>("select * from accounts where trade_key_id = $1", [keyId]);
const keyRow = (id: string) => one<any>("select * from trade_keys where id = $1", [id]);

const HL = "hyperliquid:testnet";
const limits: Limits = { budgetUsd: 20, maxPerTradeUsd: 20, maxLeverage: 2, maxRuns: 1 };
const open: Action = { id: "t1", venue: "hyperliquid", kind: "open", market: "ETH", side: "long", size: { usd: 10 }, leverage: 2, stopPct: 10, targetPct: 20, label: "Long ETH 2x with $10" };
// the request already resolved price and market, so the live path reads nothing from the venue
const prepared = { px: 3000, assetIndex: 4, szDecimals: 4 };

let allowed: unknown, maxKeys: unknown;
beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.endsWith("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
  allowed = await config("keys.allowed_networks");
  maxKeys = await config("keys.max_per_user");
});
afterEach(() => { vi.restoreAllMocks(); checks = { extraAgents: async () => [], maxBuilderFee: async () => 0 }; });
afterAll(async () => {
  await setConfig("keys.allowed_networks", allowed, null);
  await setConfig("keys.max_per_user", maxKeys, null);
});

/** Replace the one call that would reach Hyperliquid's exchange. Records who signed and what. */
function fakeExchange() {
  const sent: { signer: string; type: string }[] = [];
  vi.spyOn(ExchangeClient.prototype, "postL1").mockImplementation(async function (this: ExchangeClient, action: any) {
    sent.push({ signer: this.address.toLowerCase(), type: String(action.type) });
    if (action.type === "order") return { status: "ok", response: { type: "order", data: { statuses: [{ filled: { totalSz: action.orders[0].s, avgPx: "3000", oid: 1 } }] } } };
    return { status: "ok", response: { type: "default" } };
  });
  return sent;
}

test("address derivation: an EVM key and a Solana key in both pasted forms", async () => {
  // the first secp256k1 scalar, whose address is public knowledge; an independent check on the derivation
  expect(readEvmKey("0x" + "0".repeat(63) + "1").address).toBe("0x7e5f4552091a69125d5dfcb7b8c2659029395bdf");
  const e = evmKey();
  expect(readEvmKey(e.hex).address).toBe(e.address);
  expect(readEvmKey(`0x${e.hex.toUpperCase()}`).address).toBe(e.address);
  const s = solKey();
  expect(readSolKey(s.b58).address).toBe(s.address);
  expect(readSolKey(s.arr).address).toBe(s.address);
  expect(Buffer.from(readSolKey(s.b58).sealed, "base64").equals(Buffer.from(s.kp.secretKey))).toBe(true);
  for (const bad of ["", "0x1234", e.hex.slice(2), "0x" + "0".repeat(64), "f".repeat(64), s.b58.slice(4), "[1,2,3]", JSON.stringify(Array(64).fill(256)), JSON.stringify(Array(64).fill(7))]) {
    const kind = bad.startsWith("[") || bad === s.b58.slice(4) ? readSolKey : readEvmKey;
    let msg = "";
    try { kind(bad); } catch (err) { msg = (err as Error).message; }
    expect(msg, `accepted ${bad.length} chars`).toMatch(/^That is not/);
    if (bad.length > 8) expect(msg).not.toContain(bad.slice(0, 8));
  }
});

test("import each kind: the server derives the address, the key starts off, and the account row is linked", async () => {
  const u = await user();
  const api = evmKey(), main = mainAddr();
  const a = await call(u, "POST", "/api/keys/trading", { kind: "hl_api", label: "HL api", network: HL, secret: `0x${api.hex}`, mainAddress: main });
  expect(a.code, JSON.stringify(a.body)).toBe(200);
  expect(a.body.key).toMatchObject({ kind: "hl_api", label: "HL api", network: HL, address: api.address, main_address: main.toLowerCase(), enabled: false, trades: true, last_used_at: null });
  expect(a.body.verification).toEqual({ status: "not_listed" });
  expect(Object.keys(a.body.key).sort()).toEqual(["address", "created_at", "enabled", "id", "kind", "label", "last_used_at", "main_address", "network", "open_positions", "trades"]);
  const aa = await acctOf(a.body.key.id);
  expect(aa).toMatchObject({ venue: "hyperliquid", network: "testnet", address: main.toLowerCase(), agent_address: api.address, agent_valid_until: null });
  expect(unseal(aa.agent_key_enc)).toBe(`0x${api.hex}`);
  expect(unseal((await keyRow(a.body.key.id)).key_enc)).toBe(`0x${api.hex}`);

  // an EVM key on Sepolia is stored and switched only: no account row, no trade path yet
  const e = evmKey();
  const b = await call(u, "POST", "/api/keys/trading", { kind: "evm_pk", label: "Sepolia", network: "evm:sepolia", secret: e.hex });
  expect(b.code, JSON.stringify(b.body)).toBe(200);
  expect(b.body.key).toMatchObject({ kind: "evm_pk", address: e.address, main_address: null, enabled: false, trades: false });
  expect(b.body.verification).toBeUndefined();
  expect(await acctOf(b.body.key.id)).toBeNull();
  expect((await call(u, "POST", `/api/keys/trading/${b.body.key.id}/toggle`, { enabled: true })).body.key.enabled).toBe(true);

  const s = solKey();
  const c = await call(u, "POST", "/api/keys/trading", { kind: "sol_pk", label: "Sol", network: "solana:devnet", secret: s.b58 });
  expect(c.code, JSON.stringify(c.body)).toBe(200);
  expect(c.body.key).toMatchObject({ kind: "sol_pk", address: s.address, enabled: false, trades: true });
  expect(await acctOf(c.body.key.id)).toMatchObject({ venue: "solana", network: "devnet", address: s.address, mandate: null });

  const list = await call(u, "GET", "/api/keys/trading");
  expect(list.body.keys.map((k: any) => k.kind)).toEqual(["sol_pk", "evm_pk", "hl_api"]);
  expect(list.body.max).toBe(await config("keys.max_per_user"));
  expect(list.body.networks.evm_pk.map((x: any) => x.id).sort()).toEqual(["evm:base-sepolia", "evm:sepolia", HL].sort());
  expect(list.body.networks.hl_api.map((x: any) => x.id)).toEqual([HL]);
  expect(list.body.networks.sol_pk.map((x: any) => x.id)).toEqual(["solana:devnet"]);

  // someone else sees none of it and cannot switch or remove it
  const other = await user();
  expect((await call(other, "GET", "/api/keys/trading")).body.keys).toEqual([]);
  expect((await call(other, "POST", `/api/keys/trading/${a.body.key.id}/toggle`, { enabled: true })).code).toBe(404);
  expect((await call(other, "POST", `/api/keys/trading/${a.body.key.id}/remove`)).code).toBe(404);
  expect((await keyRow(a.body.key.id)).enabled).toBe(false);
});

test("an EVM key on Hyperliquid signs for its own address; a Solana key file (JSON bytes) imports too", async () => {
  const u = await user(), e = evmKey(), s = solKey();
  const r = await call(u, "POST", "/api/keys/trading", { kind: "evm_pk", label: "Main", network: HL, secret: e.hex });
  expect(r.code, JSON.stringify(r.body)).toBe(200);
  expect(await acctOf(r.body.key.id)).toMatchObject({ venue: "hyperliquid", network: "testnet", address: e.address, agent_address: e.address });
  const j = await call(u, "POST", "/api/keys/trading", { kind: "sol_pk", label: "File", network: "solana:devnet", secret: s.arr });
  expect(j.body.key.address).toBe(s.address);
});

test("mainnet and unknown networks are refused, in code, even when config lists them", async () => {
  const u = await user(), e = evmKey(), s = solKey();
  await setConfig("keys.allowed_networks", [...(allowed as string[]), "hyperliquid:mainnet", "solana:mainnet-beta", "evm:ethereum", "evm:base", "evm:holesky"], null);
  for (const [kind, network, secret] of [["hl_api", "hyperliquid:mainnet", e.hex], ["evm_pk", "hyperliquid:mainnet", e.hex], ["sol_pk", "solana:mainnet-beta", s.b58], ["evm_pk", "evm:ethereum", e.hex], ["evm_pk", "evm:base", e.hex], ["evm_pk", "evm:mainnet", e.hex]] as const) {
    const r = await call(u, "POST", "/api/keys/trading", { kind, label: "x", network, secret, mainAddress: mainAddr() });
    expect(r.code, network).toBe(400);
    expect(r.body.error, network).toMatch(/Mainnet keys are not accepted/);
  }
  for (const network of ["evm:holesky", "solana:testnet", "bitcoin:testnet", "nonsense"]) {
    const r = await call(u, "POST", "/api/keys/trading", { kind: "evm_pk", label: "x", network, secret: e.hex });
    expect(r.code, network).toBe(400);
    expect(r.body.error, network).toMatch(/not one tome accepts/);
  }
  expect(() => assertTestnet("hyperliquid:mainnet")).toThrow(/Mainnet/);
  // a testnet taken off the list is refused as well, and so is a kind on the wrong network
  await setConfig("keys.allowed_networks", ["solana:devnet"], null);
  expect((await call(u, "POST", "/api/keys/trading", { kind: "evm_pk", label: "x", network: "evm:sepolia", secret: e.hex })).body.error).toMatch(/switched off for key imports/);
  await setConfig("keys.allowed_networks", allowed, null);
  expect((await call(u, "POST", "/api/keys/trading", { kind: "sol_pk", label: "x", network: HL, secret: s.b58 })).body.error).toMatch(/cannot be used on Hyperliquid testnet/);
  expect((await call(u, "POST", "/api/keys/trading", { kind: "hl_api", label: "x", network: "evm:sepolia", secret: e.hex, mainAddress: mainAddr() })).code).toBe(400);
  expect((await call(u, "GET", "/api/keys/trading")).body.keys).toEqual([]);
});

test("bad input is refused with a plain sentence that never repeats what was sent", async () => {
  const u = await user(), e = evmKey(), s = solKey();
  const tries: [any, RegExp][] = [
    [{ kind: "evm_pk", label: "x", network: HL, secret: e.hex.slice(1) }, /not an EVM private key/],
    [{ kind: "evm_pk", label: "x", network: HL, secret: s.b58 }, /not an EVM private key/],
    [{ kind: "sol_pk", label: "x", network: "solana:devnet", secret: e.hex }, /not a Solana private key/],
    [{ kind: "sol_pk", label: "x", network: "solana:devnet", secret: s.arr.replace("[", "[999,") }, /not a Solana private key/],
    [{ kind: "hl_api", label: "x", network: HL, secret: e.hex }, /account address/],
    [{ kind: "hl_api", label: "x", network: HL, secret: e.hex, mainAddress: "0x1234" }, /account address/],
    [{ kind: "wallet", label: "x", network: HL, secret: e.hex }, /kind of key/],
    [{ kind: "evm_pk", label: "", network: HL, secret: e.hex }, /label/],
    [{ kind: "evm_pk", label: "x", network: HL, secret: 12345 }, /Paste the key/],
    [{ kind: "evm_pk", label: "x", network: HL, secret: e.hex.repeat(20) }, /Paste the key/],
    [{ kind: "evm_pk", label: e.hex.repeat(2), network: HL, secret: e.hex }, /label/],
  ];
  for (const [payload, re] of tries) {
    const r = await call(u, "POST", "/api/keys/trading", payload);
    expect(r.code).toBe(400);
    expect(r.body.error).toMatch(re);
  }
  // a body that does not parse: the parser's own message quotes the text, the route's answer does not
  const broken = await call(u, "POST", "/api/keys/trading", undefined, { broken: e.hex });
  expect(broken).toEqual({ code: 400, body: { error: "The request could not be read." } });
  expect((await call(u, "POST", `/api/keys/trading/${crypto.randomUUID()}/toggle`, { enabled: "yes" })).code).toBe(400);
  expect((await call(u, "POST", `/api/keys/trading/${crypto.randomUUID()}/toggle`, { enabled: true })).code).toBe(404);
  expect((await q("select 1 from trade_keys where user_id = $1", [u])).length).toBe(0);
});

test("a duplicate import is refused; so is a second key for the same account; the count is capped", async () => {
  const u = await user(), e = evmKey(), main = mainAddr();
  const first = await call(u, "POST", "/api/keys/trading", { kind: "hl_api", label: "one", network: HL, secret: e.hex, mainAddress: main });
  expect(first.code).toBe(200);
  const again = await call(u, "POST", "/api/keys/trading", { kind: "hl_api", label: "two", network: HL, secret: `0x${e.hex}`, mainAddress: main });
  expect(again.code).toBe(409);
  expect(again.body.error).toMatch(/already imported/);
  // a different API wallet for the same Hyperliquid account would fight over one account row
  const e2 = evmKey();
  const clash = await call(u, "POST", "/api/keys/trading", { kind: "hl_api", label: "three", network: HL, secret: e2.hex, mainAddress: main });
  expect(clash.code).toBe(409);
  expect(clash.body.error).toMatch(/Another key is already imported for this account/);
  // the same key on another network is its own key
  expect((await call(u, "POST", "/api/keys/trading", { kind: "evm_pk", label: "sep", network: "evm:sepolia", secret: e.hex })).code).toBe(200);
  // after a remove the same key can come back
  await call(u, "POST", `/api/keys/trading/${first.body.key.id}/remove`);
  expect((await call(u, "POST", "/api/keys/trading", { kind: "hl_api", label: "back", network: HL, secret: e.hex, mainAddress: main })).code).toBe(200);
  await setConfig("keys.max_per_user", 2, null);
  const full = await call(u, "POST", "/api/keys/trading", { kind: "evm_pk", label: "over", network: "evm:base-sepolia", secret: e2.hex });
  await setConfig("keys.max_per_user", maxKeys, null);
  expect(full.code).toBe(400);
  expect(full.body.error).toMatch(/already have 2 trading keys/);
});

test("an access key or connected browser cannot reach any trading key route", async () => {
  const u = await user(), e = evmKey();
  const made = await call(u, "POST", "/api/keys/trading", { kind: "evm_pk", label: "mine", network: HL, secret: e.hex });
  const id = made.body.key.id, tokenId = crypto.randomUUID();
  for (const [method, path, payload] of [
    ["GET", "/api/keys/trading", undefined],
    ["POST", "/api/keys/trading", { kind: "evm_pk", label: "theirs", network: "evm:sepolia", secret: evmKey().hex }],
    ["POST", `/api/keys/trading/${id}/toggle`, { enabled: true }],
    ["POST", `/api/keys/trading/${id}/remove`, undefined],
  ] as const) {
    const r = await call(u, method, path, payload, { tokenId });
    expect(r.code, `${method} ${path}`).toBe(403);
    expect(r.body.error).toMatch(/Sign in on the tome website/);
  }
  const rows = await q<any>("select enabled, removed_at from trade_keys where user_id = $1", [u]);
  expect(rows).toEqual([{ enabled: false, removed_at: null }]);
});

test("Hyperliquid's own list decides verified, and an approved builder fee is recorded", async () => {
  const u = await user(), e = evmKey(), main = mainAddr();
  const until = Date.now() + 90 * 86400e3;
  checks = { extraAgents: async (who) => (who === main.toLowerCase() ? [{ address: e.address.toUpperCase().replace("0X", "0x"), name: "tome", validUntil: until }] : []), maxBuilderFee: async () => 100 };
  const r = await call(u, "POST", "/api/keys/trading", { kind: "hl_api", label: "ok", network: HL, secret: e.hex, mainAddress: main });
  expect(r.body.verification).toEqual({ status: "verified", validUntil: new Date(until).toISOString() });
  const a = await acctOf(r.body.key.id);
  expect(new Date(a.agent_valid_until).getTime()).toBe(until);
  expect(a.builder_fee_approved).toBe(`${Number(await config("fees.hl_perp_builder_tenths_bp")) / 1000}%`);
  // when Hyperliquid cannot be asked, the key is stored and the answer says so
  checks = { extraAgents: async () => { throw new Error("HTTP 429"); }, maxBuilderFee: async () => { throw new Error("HTTP 429"); } };
  const u2 = await user(), e2 = evmKey();
  const r2 = await call(u2, "POST", "/api/keys/trading", { kind: "hl_api", label: "later", network: HL, secret: e2.hex, mainAddress: mainAddr() });
  expect(r2.code).toBe(200);
  expect(r2.body.verification).toEqual({ status: "not_verified" });
  expect((await acctOf(r2.body.key.id)).builder_fee_approved).toBeNull();
});

test("the practice row is never the live account, even when it is the newest row", async () => {
  const u = await user();
  await practiceAccount(u);
  expect((await hlAccount(u)).acct).toBeNull();
  await expect(execute({ userId: u, mode: "live", action: open, limits, prepared })).rejects.toThrow(/Import a Hyperliquid key in Keys/);
  await solPracticeAccount(u);
  await expect(solLiveAccount(u)).rejects.toThrow(/Import a Solana key in Keys/);

  const e = evmKey(), main = mainAddr();
  const k = await call(u, "POST", "/api/keys/trading", { kind: "hl_api", label: "live one", network: HL, secret: e.hex, mainAddress: main });
  await call(u, "POST", `/api/keys/trading/${k.body.key.id}/toggle`, { enabled: true });
  // a practice row written after the key (the old code took the newest row, whatever it was)
  await q("update accounts set created_at = now() + interval '1 hour' where user_id = $1 and address = 'practice'", [u]);
  const { acct } = await hlAccount(u);
  expect(acct.address).toBe(main.toLowerCase());
  expect(acct.trade_key_id).toBe(k.body.key.id);
});

test("the switch gates the executor: off refuses, on signs with that key, remove wipes it", async () => {
  const u = await user(), e = evmKey(), main = mainAddr();
  const sent = fakeExchange();
  const k = await call(u, "POST", "/api/keys/trading", { kind: "hl_api", label: "Desk", network: HL, secret: e.hex, mainAddress: main });
  const id = k.body.key.id;
  const live = () => execute({ userId: u, mode: "live", action: open, limits, prepared });

  // off (as imported): the executor refuses, a request cannot even be made, and going live is not offered
  await expect(live()).rejects.toThrow(KEY_OFF);
  await expect(requestTrade({ userId: u, source: "chat", mode: "live", action: open, limits, plan: "test" })).rejects.toThrow(KEY_OFF);
  expect(await hlStatus(u)).toMatchObject({ connected: true, ready: false, why: KEY_OFF });
  expect(sent).toEqual([]);
  expect((await keyRow(id)).last_used_at).toBeNull();

  // on: the live path picks this account and signs with the imported key, with the practice row present
  await practiceAccount(u);
  expect((await call(u, "POST", `/api/keys/trading/${id}/toggle`, { enabled: true })).body.key.enabled).toBe(true);
  expect(await hlStatus(u)).toMatchObject({ connected: true, ready: true, address: main.toLowerCase(), key: { id, label: "Desk", kind: "hl_api" } });
  const r = await live();
  expect(r.ok, r.detail).toBe(true);
  expect(r.status).toBe("filled");
  expect(sent.map((s) => s.type)).toEqual(["updateLeverage", "order"]);
  expect(new Set(sent.map((s) => s.signer))).toEqual(new Set([e.address]));
  const acct = await acctOf(id);
  const order = await one<any>("select * from orders where id = $1", [r.orderId]);
  expect(order).toMatchObject({ account_id: acct.id, mode: "live", status: "filled" });
  // no builder fee rides on an order when Hyperliquid has no approval on record for the account
  expect(order.request.builder).toBeUndefined();
  expect((await keyRow(id)).last_used_at).not.toBeNull();
  const listed = (await call(u, "GET", "/api/keys/trading")).body.keys[0];
  expect(listed).toMatchObject({ id, enabled: true, open_positions: 1 });
  expect(listed.last_used_at).not.toBeNull();

  // off again: nothing is signed, and the open position's close is refused rather than signed
  await call(u, "POST", `/api/keys/trading/${id}/toggle`, { enabled: false });
  sent.length = 0;
  await expect(live()).rejects.toThrow(KEY_OFF);
  const { closePosition } = await import("@tome/executor");
  const pos = await one<any>("select * from positions where id = $1", [r.positionId]);
  expect(await closePosition({ ...pos, agent_key_enc: acct.agent_key_enc }, "test")).toBe(`close ETH not possible: ${KEY_OFF}`);
  expect(sent).toEqual([]);

  // remove: the ciphertext is gone from both places and the account is detached
  const sealedBefore = (await keyRow(id)).key_enc as Buffer;
  expect((await call(u, "POST", `/api/keys/trading/${id}/remove`)).body).toEqual({ ok: true });
  const gone = await keyRow(id);
  expect(gone.key_enc).toBeNull();
  expect(gone.removed_at).not.toBeNull();
  expect(gone.enabled).toBe(false);
  const after = await one<any>("select * from accounts where id = $1", [acct.id]);
  expect(after).toMatchObject({ trade_key_id: null, agent_key_enc: null, agent_address: null });
  expect((await call(u, "GET", "/api/keys/trading")).body.keys).toEqual([]);
  await expect(live()).rejects.toThrow(/Import a Hyperliquid key in Keys/);
  expect(await closePosition({ ...pos, agent_key_enc: acct.agent_key_enc }, "test")).toMatch(/not possible: The key for this account was removed/);
  expect((await call(u, "POST", `/api/keys/trading/${id}/toggle`, { enabled: true })).code).toBe(404);
  expect(sent).toEqual([]);
  secrets.push(sealedBefore.toString("hex"), sealedBefore.toString("base64"));
}, 30_000);

test("with two keys on, the newest is used; a Solana key follows the same switch", async () => {
  const u = await user(), a = evmKey(), b = evmKey(), s = solKey();
  const ka = await call(u, "POST", "/api/keys/trading", { kind: "evm_pk", label: "older", network: HL, secret: a.hex });
  const kb = await call(u, "POST", "/api/keys/trading", { kind: "evm_pk", label: "newer", network: HL, secret: b.hex });
  await call(u, "POST", `/api/keys/trading/${ka.body.key.id}/toggle`, { enabled: true });
  expect((await hlAccount(u)).acct.address).toBe(a.address);
  await call(u, "POST", `/api/keys/trading/${kb.body.key.id}/toggle`, { enabled: true });
  expect((await hlAccount(u)).acct.address).toBe(b.address);
  await call(u, "POST", `/api/keys/trading/${kb.body.key.id}/toggle`, { enabled: false });
  expect((await hlAccount(u)).acct.address).toBe(a.address);

  const ks = await call(u, "POST", "/api/keys/trading", { kind: "sol_pk", label: "sol", network: "solana:devnet", secret: s.b58 });
  await expect(solLiveAccount(u)).rejects.toThrow(KEY_OFF);
  await call(u, "POST", `/api/keys/trading/${ks.body.key.id}/toggle`, { enabled: true });
  const acct = await solLiveAccount(u);
  expect(acct).toMatchObject({ address: s.address, key_kind: "sol_pk", trade_key_id: ks.body.key.id });
});

test("no key, and no sealed key, is in anything a route answered", async () => {
  // every sealed blob this run stored, in the two forms JSON could carry it
  const stored = await q<{ key_enc: Buffer | null }>("select k.key_enc from trade_keys k join users u on u.id = k.user_id where u.username like $1", [`tk_${stamp}_%`]);
  const accts = await q<{ agent_key_enc: Buffer | null }>("select a.agent_key_enc from accounts a join users u on u.id = a.user_id where u.username like $1", [`tk_${stamp}_%`]);
  for (const b of [...stored.map((r) => r.key_enc), ...accts.map((r) => r.agent_key_enc)]) if (b) secrets.push(b.toString("hex"), b.toString("base64"));
  expect(secrets.length).toBeGreaterThan(40);
  expect(answers.length).toBeGreaterThan(60);
  const all = answers.join("\n").toLowerCase();
  for (const s of secrets) expect(all.includes(s.toLowerCase()), "a secret appeared in a response").toBe(false);
  expect(all).not.toMatch(/key_enc|"secret"|"data":\[\d/);
});
