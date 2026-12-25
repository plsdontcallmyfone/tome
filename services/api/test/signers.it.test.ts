// The signer registry (docs/VAULT.md V2) against tome_test, through the route handlers the way server.ts
// calls them. tome's server never takes a key: these tests make keys here (the "device"), and send only
// what a device sends: a public address and a signature over the server's challenge. Every answer any
// route gave is checked at the end for any part of any secret.
// Run: TOME_DATABASE_URL=postgres:///tome_test pnpm --filter @tome/api test
import { test, expect, beforeAll, afterAll } from "vitest";
import crypto from "node:crypto";
import { Keypair } from "@solana/web3.js";
import { q, one, config } from "@tome/db";
import { keccak, privateKeyToAddress, signDigest } from "@tome/hl";
import { hlAccount, liveAccount, KEY_OFF, NO_KEYS } from "@tome/executor";
import { tradeKeyRoutes, assertAllowedNetwork, proofHolds, type HlChecks } from "../src/trade-keys.ts";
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
    const res: any = { setHeader() {} };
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
/** An EVM key on the "device". `prove` is personal_sign (EIP-191) over the challenge text. */
function evmKey() {
  const hex = crypto.randomBytes(32).toString("hex");
  secrets.push(hex);
  const prove = (challenge: string) => {
    const msg = Buffer.from(challenge, "utf8");
    const sig = signDigest(keccak(Buffer.concat([Buffer.from(`\x19Ethereum Signed Message:\n${msg.length}`, "utf8"), msg])), `0x${hex}`);
    return "0x" + BigInt(sig.r).toString(16).padStart(64, "0") + BigInt(sig.s).toString(16).padStart(64, "0") + sig.v.toString(16);
  };
  return { hex, address: privateKeyToAddress(`0x${hex}`).toLowerCase(), prove };
}
/** A Solana key on the "device". `prove` is an ed25519 signature over the challenge's UTF-8 bytes, base64. */
function solKey() {
  const kp = Keypair.generate();
  const b58 = base58(kp.secretKey), arr = JSON.stringify(Array.from(kp.secretKey));
  secrets.push(b58, arr, Buffer.from(kp.secretKey).toString("base64"), Buffer.from(kp.secretKey).toString("hex"), arr.slice(1, 60));
  const priv = crypto.createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(kp.secretKey.slice(0, 32))]), format: "der", type: "pkcs8" });
  const prove = (challenge: string) => crypto.sign(null, Buffer.from(challenge, "utf8"), priv).toString("base64");
  return { kp, b58, arr, address: kp.publicKey.toBase58(), prove };
}
const mainAddr = () => "0x" + crypto.randomBytes(20).toString("hex");
const stamp = Date.now().toString(36);
let n = 0;
const user = async () => (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`sg_${stamp}_${++n}`]))!.id;
const acctOf = (keyId: string) => one<any>("select * from accounts where trade_key_id = $1", [keyId]);
const keyRow = (id: string) => one<any>("select * from trade_keys where id = $1", [id]);
const challengeFor = async (u: string) => (await call(u, "GET", "/api/keys/trading/challenge")).body.challenge as string;
/** What a device does: ask for a challenge, sign it, register the public half. */
async function register(u: string, k: { address: string; prove: (c: string) => string }, over: Record<string, unknown> = {}, opt: { tokenId?: string } = {}) {
  const challenge = await challengeFor(u);
  return call(u, "POST", "/api/keys/trading", { kind: "evm_pk", label: "Test key", network: "hyperliquid:mainnet", address: k.address, location: "extension", proof: k.prove(challenge), ...over }, opt);
}
const keysOf = async (u: string) => (await q("select 1 from trade_keys where user_id = $1", [u])).length;

beforeAll(() => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
});
afterAll(() => {
  // nothing any route answered contains any part of any key made here
  const all = answers.join("\n");
  for (const s of secrets) expect(all.includes(s), "a route answered with key material").toBe(false);
});

test("no column in the database can hold a key", async () => {
  expect(await q("select table_name, column_name from information_schema.columns where table_schema = 'public' and column_name in ('key_enc', 'agent_key_enc')")).toEqual([]);
  expect(await q("select table_name, column_name from information_schema.columns where table_schema = 'public' and (column_name ~* '(secret|private)_?key' or (table_name in ('trade_keys','accounts','key_challenges') and data_type = 'bytea'))")).toEqual([]);
  const cols = (await q<{ column_name: string }>("select column_name from information_schema.columns where table_name = 'trade_keys' order by ordinal_position")).map((c) => c.column_name);
  expect(cols).toEqual(["id", "user_id", "kind", "label", "network", "address", "main_address", "enabled", "created_at", "last_used_at", "removed_at", "location", "proven_at"]);
});

test("the challenge is a one-time text with an expiry", async () => {
  const u = await user();
  const r = await call(u, "GET", "/api/keys/trading/challenge");
  expect(r.code).toBe(200);
  expect(Object.keys(r.body).sort()).toEqual(["challenge", "expiresAt"]);
  expect(r.body.challenge).toMatch(/^tome: register this key as a signer\n\nSigning this moves no funds and places no order\./);
  expect(r.body.challenge).toMatch(/Challenge: [0-9a-f]{32}\nExpires: /);
  const ttl = Number(await config("keys.challenge_ttl_secs"));
  expect(Math.abs((Date.parse(r.body.expiresAt) - Date.now()) / 1000 - ttl)).toBeLessThan(3);
  expect((await call(u, "GET", "/api/keys/trading/challenge")).body.challenge).not.toBe(r.body.challenge);
});

test("a body that carries a private key, in any field or under a telling name, is refused with one fixed sentence and nothing is stored", async () => {
  const u = await user();
  const k = evmKey(), s = solKey();
  const good = { kind: "evm_pk", label: "Test key", network: "hyperliquid:mainnet", address: k.address, location: "extension", proof: k.prove(await challengeFor(u)) };
  const bad: Record<string, unknown>[] = [
    { ...good, secret: "x" },                          // the old import field, whatever is in it
    { ...good, secret: k.hex },
    { ...good, privateKey: "anything" },
    { ...good, key: "anything" },
    { ...good, label: k.hex },                         // 64 hex characters hiding in a public field
    { ...good, label: `0x${k.hex}` },
    { ...good, address: `0x${k.hex}` },
    { ...good, note: s.b58 },                          // an 87 or 88 character base58 string
    { ...good, extra: { deep: [s.b58] } },
    { ...good, bytes: Array.from(s.kp.secretKey) },    // a key file's 64 numbers
    { ...good, proof: k.hex },
    { kind: "sol_pk", label: "Sol", network: "solana:mainnet", address: s.address, location: "web", proof: s.b58 },
  ];
  for (const b of bad) {
    const r = await call(u, "POST", "/api/keys/trading", b);
    expect(r.code, JSON.stringify(Object.keys(b))).toBe(400);
    expect(r.body).toEqual({ error: "tome never accepts private keys. Keep the key in your device vault." });
  }
  expect(NO_KEYS).toBe("tome never accepts private keys. Keep the key in your device vault.");
  // the other routes that take a body refuse it too
  const reg = await register(u, k);
  expect(reg.code).toBe(200);
  expect((await call(u, "POST", `/api/keys/trading/${reg.body.key.id}/toggle`, { enabled: true, secret: k.hex })).body.error).toBe(NO_KEYS);
  expect((await keyRow(reg.body.key.id)).enabled).toBe(false);
  // a body that cannot be parsed is answered without quoting it
  const broken = await call(u, "POST", "/api/keys/trading", undefined, { broken: k.hex });
  expect(broken).toMatchObject({ code: 400, body: { error: "The request could not be read." } });
  expect(await keysOf(u)).toBe(1);
  // nothing in the row could be a key: it is the public data that was sent
  const row = await keyRow(reg.body.key.id);
  expect(JSON.stringify(row)).not.toContain(k.hex);
  expect(row).toMatchObject({ kind: "evm_pk", address: k.address, location: "extension", enabled: false });
});

test("registration needs proof: no signature, another key's signature, a used, foreign or expired challenge are all refused", async () => {
  const u = await user(), other = await user();
  const k = evmKey(), thief = evmKey();
  const BAD = /The proof did not check out/;
  const base = { kind: "evm_pk", label: "Test key", network: "hyperliquid:mainnet", address: k.address, location: "extension" };
  // no proof at all
  expect((await call(u, "POST", "/api/keys/trading", base)).body.error).toBe("Sign the challenge with the key and send the signature as proof.");
  // a signature by a different key over the right challenge (claiming an address you do not hold)
  const c1 = await challengeFor(u);
  expect((await call(u, "POST", "/api/keys/trading", { ...base, proof: thief.prove(c1) })).body.error).toMatch(BAD);
  // the right key over a text tome never issued, and over a challenge issued to somebody else
  expect((await call(u, "POST", "/api/keys/trading", { ...base, proof: k.prove("tome: register this key as a signer") })).body.error).toMatch(BAD);
  const theirs = await challengeFor(other);
  expect((await call(u, "POST", "/api/keys/trading", { ...base, proof: k.prove(theirs), challenge: theirs })).body.error).toMatch(BAD);
  // an expired challenge
  await q("update key_challenges set expires_at = now() - interval '1 second' where challenge = $1", [c1]);
  expect((await call(u, "POST", "/api/keys/trading", { ...base, proof: k.prove(c1) })).body.error).toMatch(BAD);
  expect(await keysOf(u)).toBe(0);
  // a good one works once: the same signed challenge cannot register a second time
  const c2 = await challengeFor(u);
  const proof = k.prove(c2);
  expect((await call(u, "POST", "/api/keys/trading", { ...base, proof, challenge: c2 })).code).toBe(200);
  expect((await one<any>("select used_at from key_challenges where challenge = $1", [c2])).used_at).not.toBeNull();
  const again = await call(u, "POST", "/api/keys/trading", { ...base, network: "evm:base", proof, challenge: c2 });
  expect(again.code).toBe(400);
  expect(again.body.error).toMatch(BAD);
  // the check itself, for every kind
  const s = solKey();
  expect(proofHolds("evm_pk", k.address, c2, proof)).toBe(true);
  expect(proofHolds("hl_api", k.address, c2, proof)).toBe(true);
  expect(proofHolds("evm_pk", thief.address, c2, proof)).toBe(false);
  expect(proofHolds("sol_pk", s.address, c2, s.prove(c2))).toBe(true);
  expect(proofHolds("sol_pk", s.address, c2 + " ", s.prove(c2))).toBe(false);
  expect(proofHolds("sol_pk", solKey().address, c2, s.prove(c2))).toBe(false);
  expect(proofHolds("sol_pk", s.address, c2, "not base64 at all")).toBe(false);
});

test("a proven EVM key registers as public data, starts off, and switching it on makes it the account live orders use", async () => {
  const u = await user();
  const k = evmKey();
  const r = await register(u, k, { label: "Main account", location: "web" });
  expect(r.code).toBe(200);
  expect(Object.keys(r.body.key).sort()).toEqual(["address", "created_at", "enabled", "id", "kind", "label", "last_used_at", "location", "main_address", "network", "open_positions", "proven_at", "trades"]);
  expect(r.body.key).toMatchObject({ kind: "evm_pk", label: "Main account", network: "hyperliquid:mainnet", address: k.address, main_address: null, location: "web", enabled: false, trades: true, open_positions: 0 });
  expect(r.body.key.proven_at).not.toBeNull();
  const acct = await acctOf(r.body.key.id);
  expect(acct).toMatchObject({ venue: "hyperliquid", network: "mainnet", address: k.address, agent_address: k.address });
  // off: nothing to trade with, and the status says why
  await expect(hlAccount(u)).rejects.toThrow(KEY_OFF);
  expect(await hlStatus(u)).toMatchObject({ connected: true, ready: false, why: KEY_OFF });
  const on = await call(u, "POST", `/api/keys/trading/${r.body.key.id}/toggle`, { enabled: true });
  expect(on.body.key.enabled).toBe(true);
  expect((await hlAccount(u)).acct).toMatchObject({ id: acct.id, key_address: k.address, key_location: "web", key_enabled: true });
  expect(await hlStatus(u)).toMatchObject({ connected: true, ready: true, address: k.address, key: { id: r.body.key.id, address: k.address, location: "web", kind: "evm_pk" } });
  // the same key twice, and a second key for the same account
  expect((await register(u, k)).code).toBe(409);
  // list
  const list = await call(u, "GET", "/api/keys/trading");
  expect(list.body.keys.map((x: any) => x.id)).toEqual([r.body.key.id]);
  expect(list.body.max).toBe(await config("keys.max_per_user"));
  expect(list.body.networks.evm_pk.map((x: any) => x.id)).toContain("hyperliquid:mainnet");
  // remove: the registry row is retired and the account detached; there is no key to delete
  expect((await call(u, "POST", `/api/keys/trading/${r.body.key.id}/remove`)).body).toEqual({ ok: true });
  expect((await keyRow(r.body.key.id))).toMatchObject({ enabled: false });
  expect((await keyRow(r.body.key.id)).removed_at).not.toBeNull();
  expect(await acctOf(r.body.key.id)).toBeNull();
  expect((await hlAccount(u)).acct).toBeNull();
  expect((await call(u, "GET", "/api/keys/trading")).body.keys).toEqual([]);
  expect((await call(u, "POST", `/api/keys/trading/${r.body.key.id}/toggle`, { enabled: true })).code).toBe(404);
  // it can be registered again afterwards
  expect((await register(u, k)).code).toBe(200);
});

test("a Hyperliquid API key registers with the account it trades for, and a proven key marks the linked address as proven for the coach", async () => {
  const u = await user();
  const api = evmKey(), main = mainAddr();
  // linked for coaching, not proven yet
  await q("insert into linked_addresses (user_id, network, address, proven) values ($1,'testnet',$2,false), ($1,'mainnet',$2,false)", [u, main]);
  // Hyperliquid does not list the API wallet: registered, but the account is not shown to be the user's
  checks = { extraAgents: async () => [], maxBuilderFee: async () => 0 };
  expect((await register(u, api, { kind: "hl_api" })).body.error).toBe("Enter the Hyperliquid account address this API key trades for.");
  const first = await register(u, api, { kind: "hl_api", mainAddress: main });
  expect(first.code).toBe(200);
  expect(first.body.verification).toEqual({ status: "not_listed" });
  expect(first.body.key).toMatchObject({ kind: "hl_api", address: api.address, main_address: main });
  expect((await q<any>("select proven from linked_addresses where user_id = $1", [u])).every((r) => r.proven === false)).toBe(true);
  await call(u, "POST", `/api/keys/trading/${first.body.key.id}/remove`);
  // Hyperliquid lists it (only the account's own key can approve an API wallet): the account is proven
  const until = Date.now() + 86400e3;
  checks = { extraAgents: async (user) => (user === main ? [{ address: api.address.toUpperCase().replace("0X", "0x"), name: "tome", validUntil: until }] : []), maxBuilderFee: async () => 0 };
  const r = await register(u, api, { kind: "hl_api", mainAddress: main });
  expect(r.body.verification).toEqual({ status: "verified", validUntil: new Date(until).toISOString() });
  const acct = await acctOf(r.body.key.id);
  expect(acct).toMatchObject({ address: main, agent_address: api.address });
  const linked = await q<any>("select network, proven, proven_at from linked_addresses where user_id = $1 order by network", [u]);
  expect(linked.map((l) => l.proven)).toEqual([true, true]);
  expect(linked[0].proven_at).not.toBeNull();
  // an EVM key proves its own address; an address that is not linked is not linked by registering
  const u2 = await user(), own = evmKey();
  await q("insert into linked_addresses (user_id, network, address, proven) values ($1,'testnet',$2,false)", [u2, own.address]);
  expect((await register(u2, own)).code).toBe(200);
  expect((await one<any>("select proven from linked_addresses where user_id = $1", [u2])).proven).toBe(true);
  const u3 = await user();
  expect((await register(u3, evmKey())).code).toBe(200);
  expect(await one("select 1 from linked_addresses where user_id = $1", [u3])).toBeNull();
  checks = { extraAgents: async () => [], maxBuilderFee: async () => 0 };
});

test("a Solana key proves itself with an ed25519 signature and becomes the mainnet account", async () => {
  const u = await user();
  const s = solKey();
  const wrong = await register(u, { address: s.address, prove: solKey().prove }, { kind: "sol_pk", network: "solana:mainnet" });
  expect(wrong.body.error).toMatch(/The proof did not check out/);
  // an EVM style signature does not prove a Solana key
  expect((await register(u, { address: s.address, prove: evmKey().prove }, { kind: "sol_pk", network: "solana:mainnet" })).code).toBe(400);
  const r = await register(u, s, { kind: "sol_pk", network: "solana:mainnet", label: "Solana wallet" });
  expect(r.code).toBe(200);
  expect(r.body.key).toMatchObject({ kind: "sol_pk", network: "solana:mainnet", address: s.address, enabled: false, location: "extension" });
  expect(await acctOf(r.body.key.id)).toMatchObject({ venue: "solana", network: "mainnet", address: s.address });
  await expect(liveAccount(u, "solana", "mainnet")).rejects.toThrow(KEY_OFF);
  await call(u, "POST", `/api/keys/trading/${r.body.key.id}/toggle`, { enabled: true });
  expect(await liveAccount(u, "solana", "mainnet")).toMatchObject({ key_address: s.address, key_kind: "sol_pk" });
  expect((await call(u, "POST", "/api/keys/trading", { kind: "sol_pk", label: "x", network: "solana:mainnet", address: "not-an-address-not-an-address-not-an", location: "extension", proof: s.prove(await challengeFor(u)) })).body.error).toBe("That is not a Solana address.");
});

test("mainnets only for new keys: testnets are refused, a kind must fit its network, and the location must be named", async () => {
  const u = await user();
  const k = evmKey();
  for (const network of ["hyperliquid:testnet", "evm:sepolia", "evm:base-sepolia", "solana:devnet"]) {
    const r = await register(u, k, { network });
    expect(r.code, network).toBe(400);
    expect(r.body.error, network).toBe("Test network keys are not accepted any more. tome trades live on Hyperliquid, Solana, Arbitrum, Base and Ethereum.");
  }
  expect(() => assertAllowedNetwork("evm:sepolia")).toThrow(/Test network keys are not accepted/);
  for (const n of ["hyperliquid:mainnet", "solana:mainnet", "evm:arbitrum", "evm:base", "evm:ethereum"]) expect(() => assertAllowedNetwork(n), n).not.toThrow();
  expect((await register(u, k, { network: "evm:unknown" })).body.error).toBe("That network is not one tome accepts keys for.");
  expect((await register(u, k, { network: "solana:mainnet-beta" })).body.error).toBe("That network is not one tome accepts keys for.");
  expect((await register(u, k, { network: "solana:mainnet" })).body.error).toBe("A EVM private key cannot be used on Solana.");
  expect((await register(u, k, { location: "server" })).body.error).toBe("Say where the key is kept: extension or web.");
  expect((await register(u, k, { location: undefined })).body.error).toBe("Say where the key is kept: extension or web.");
  expect((await register(u, k, { address: "0x1234" })).code).toBe(400);
  expect(await keysOf(u)).toBe(0);
});

test("the list offers exactly the five mainnets; one EVM key registers on each EVM mainnet; the kill switch does not stop registering", async () => {
  const u = await user(); // a fresh user: the registry is rate limited per user
  const k = evmKey();
  const nets = (await call(u, "GET", "/api/keys/trading")).body.networks;
  expect(nets.evm_pk.map((x: any) => x.id).sort()).toEqual(["evm:arbitrum", "evm:base", "evm:ethereum", "hyperliquid:mainnet"]);
  expect(nets.sol_pk.map((x: any) => x.id)).toEqual(["solana:mainnet"]);
  expect(JSON.stringify(nets)).not.toMatch(/capped|testnet|devnet|sepolia/i);
  // one EVM key registers for each EVM mainnet: each gets its own account row on the evm venue
  for (const [network, acct] of [["evm:arbitrum", "arbitrum"], ["evm:base", "base"], ["evm:ethereum", "ethereum"]] as const) {
    const r = await register(u, k, { network });
    expect(r.body.key, network).toMatchObject({ network, trades: true });
    expect(await acctOf(r.body.key.id)).toMatchObject({ venue: "evm", network: acct });
  }
  // the kill switch stops trading, not registering: a key moves nothing by being registered
  await q("update config set value = 'false' where key = 'hl.mainnet_enabled'");
  try {
    expect((await register(u, k, { network: "hyperliquid:mainnet" })).code).toBe(200);
  } finally {
    await q("update config set value = 'true' where key = 'hl.mainnet_enabled'");
  }
});

test("a connected browser or an access key may list, register, switch and remove: nothing here is secret", async () => {
  const u = await user();
  const k = evmKey();
  const tok = { tokenId: crypto.randomUUID() };
  expect((await call(u, "GET", "/api/keys/trading", undefined, tok)).code).toBe(200);
  const challenge = (await call(u, "GET", "/api/keys/trading/challenge", undefined, tok)).body.challenge;
  const r = await call(u, "POST", "/api/keys/trading", { kind: "evm_pk", label: "From the panel", network: "hyperliquid:mainnet", address: k.address, location: "extension", proof: k.prove(challenge) }, tok);
  expect(r.code).toBe(200);
  expect((await call(u, "POST", `/api/keys/trading/${r.body.key.id}/toggle`, { enabled: true }, tok)).body.key.enabled).toBe(true);
  expect((await call(u, "POST", `/api/keys/trading/${r.body.key.id}/toggle`, { enabled: "yes" }, tok)).body.error).toBe("Say whether the key should be on or off.");
  expect((await call(u, "POST", `/api/keys/trading/${r.body.key.id}/remove`, undefined, tok)).code).toBe(200);
  // somebody else's key is not there to switch or remove
  const mine = await register(u, evmKey());
  const other = await user();
  expect((await call(other, "POST", `/api/keys/trading/${mine.body.key.id}/toggle`, { enabled: true })).code).toBe(404);
  expect((await call(other, "POST", `/api/keys/trading/${mine.body.key.id}/remove`)).code).toBe(404);
});

test("registry calls are rate limited per user", async () => {
  const u = await user(), calm = await user();
  const per = Number(await config("limits.keys_per_min"));
  const codes: number[] = [];
  for (let i = 0; i < per + 5; i++) codes.push((await call(u, "GET", "/api/keys/trading/challenge")).code);
  expect(codes.slice(0, per).every((c) => c === 200)).toBe(true);
  expect(codes.filter((c) => c === 429).length).toBeGreaterThanOrEqual(4);
  // the list itself is not limited here (it is public data read on every panel open), and another user is unaffected
  expect((await call(u, "GET", "/api/keys/trading")).code).toBe(200);
  expect((await call(calm, "GET", "/api/keys/trading/challenge")).code).toBe(200);
});
