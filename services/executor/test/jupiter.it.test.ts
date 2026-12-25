// Solana MAINNET through Jupiter (lane 2b), against real Postgres (tome_test), the real Jupiter API (keyless) and
// the real mainnet RPC. NOTHING IS SENT TO MAINNET: no test calls submitTrade or sendRawTransaction, and no real
// key is used. A throwaway keypair made here plays the device: only its address is registered, as the server
// would store it.
//
// What this proves:
//   1. request -> approve -> prepare builds a real mainnet v0 swap for the registered key (the wallet balance read
//      is replaced, because the throwaway wallet is empty); the vault's own signer signs it; verify accepts it;
//      a tampered transaction and a signature by another key are refused. Simulating the signed transaction on
//      mainnet (sigVerify off) fails only because the throwaway fee payer has no SOL.
//   2. The same prepare for a wallet that does hold SOL (a recent TSLAx trader found on chain, address only: tome
//      has no key and needs none to build or simulate) simulates cleanly on mainnet (sigVerify off, blockhash
//      replaced), with Jupiter's program succeeding and at least the minimum out arriving in that wallet's token
//      account: the prepared transaction would execute as built.
//   3. The caps (per trade, per day) and the rug checks refuse at request time; practice fills from Jupiter quotes.
// Run: TOME_DATABASE_URL=postgres:///tome_test npx vitest run test/jupiter.it.test.ts
import { test, expect, beforeAll, beforeEach, afterEach, afterAll } from "vitest";
import { Keypair, PublicKey, VersionedTransaction } from "@solana/web3.js";
import { ed25519 } from "@noble/curves/ed25519";
import { q, one } from "@tome/db";
import type { Action, Limits } from "@tome/core";
import { ataOf, TOKEN_2022_PROGRAM } from "@tome/route/jupiter";
import { signSolanaTxBytes } from "../../../packages/vault/src/solana.ts";
import {
  requestTrade, approveTrade, requestClose, needsSignature, verifySubmission, closePosition, markFor, jupiterDeps, SubmitError,
  type SignRequest, type TradeView, type Prepared,
} from "../src/index.ts";

const TSLAX = "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB";
const FAKE_TSLAX = "VPaSTFs8qhdYM1vtYVQrmTtaMe4ZGMDuhzoxiKspump"; // "TSLAx Tesla xStock", unverified, flagged by Jupiter
/**
 * A wallet that holds SOL and TSLAx: among the owners of the largest TSLAx token accounts, the first plain system
 * account with at least 0.1 SOL (three RPC reads). Address only; used to show a prepared swap would execute. (An
 * exchange hot wallet was tried first and failed in simulation: one of its token accounts on the route is frozen.)
 */
async function fundedWallet(): Promise<string> {
  const c = jupiterDeps.rpc();
  const plain = (x: any) => x && x.owner.toBase58() === "11111111111111111111111111111111" && x.data.length === 0 && x.lamports >= 100_000_000;
  // a TSLAx trader found this way on 2026-11-29; used while it still qualifies (one read), else look again
  const known = new PublicKey("Hasda78TSaT9bjiPxDBvP4GpohFpP3TDTaJEcCYK5kyN");
  if (plain(await c.getAccountInfo(known, "confirmed"))) return known.toBase58();
  const largest = await c.getTokenLargestAccounts(new PublicKey(TSLAX), "confirmed");
  const accts = await c.getMultipleParsedAccounts(largest.value.map((a) => a.address), { commitment: "confirmed" });
  const owners = [...new Set(accts.value.map((a: any) => a?.data?.parsed?.info?.owner).filter(Boolean))].map((o) => new PublicKey(o as string));
  const infos = await c.getMultipleAccountsInfo(owners, "confirmed");
  const i = infos.findIndex((x) => x && x.owner.toBase58() === "11111111111111111111111111111111" && x.data.length === 0 && x.lamports >= 100_000_000);
  if (i < 0) throw new Error("no funded TSLAx holder found among the largest accounts");
  return owners[i]!.toBase58();
}
const limits: Limits = { budgetUsd: 20, maxPerTradeUsd: 10, maxLeverage: 1, maxRuns: 1 };
const realBalance = jupiterDeps.balance;

let userId = "", accountId = "";
let device: Keypair;

const buy = (over: Partial<Action> = {}): Action => ({
  id: `j-${Math.random().toString(36).slice(2)}`, venue: "solana", network: "mainnet", kind: "buy", market: TSLAX, size: { usd: 2 }, stopPct: 10, label: "Buy TSLAx with $2", ...over,
});
const ask = (mode: "live" | "practice", over: Partial<Action> = {}) =>
  requestTrade({ userId, source: "chat", mode, action: buy(over), limits, plan: "Small TSLAx buy on Solana mainnet." });
const approve = async (id: string) => {
  const r = await approveTrade(id, userId);
  if (!needsSignature(r)) throw new Error(`expected a payload to sign, got ${r.status}: ${JSON.stringify((r as TradeView).result)}`);
  return r as SignRequest;
};
/** The payload exactly as stored for submit (trade_requests.prepared), the way submitTrade reads it. */
const stored = async (id: string): Promise<Prepared> => {
  const st = (await one<any>("select prepared from trade_requests where id = $1", [id]))!.prepared;
  return { ...JSON.parse(st.payload), summary: st.summary } as Prepared;
};
async function register(address: string): Promise<string> {
  const keyId = (await one<{ id: string }>("insert into trade_keys (user_id, kind, label, network, address, location, enabled, proven_at) values ($1,'sol_pk','Throwaway','solana:mainnet',$2,'extension',true,now()) returning id", [userId, address]))!.id;
  return (await one<{ id: string }>("insert into accounts (user_id, venue, network, address, agent_address, trade_key_id) values ($1,'solana','mainnet',$2,$2,$3) returning id", [userId, address, keyId]))!.id;
}
async function simulate(b64: string, o: { sigVerify: boolean; replaceRecentBlockhash: boolean; accounts?: string[] }) {
  const tx = VersionedTransaction.deserialize(Buffer.from(b64, "base64"));
  return jupiterDeps.rpc().simulateTransaction(tx, {
    sigVerify: o.sigVerify, replaceRecentBlockhash: o.replaceRecentBlockhash, commitment: "confirmed",
    ...(o.accounts ? { accounts: { addresses: o.accounts, encoding: "base64" as const } } : {}),
  });
}

beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
  // the kill switch is on since migration 0036 (Live = mainnet); made sure here, and left on after
  await one("update config set value = 'true'::jsonb where key = 'sol.mainnet_enabled' returning key");
});
afterAll(async () => {
  await one("update config set value = 'true'::jsonb where key = 'sol.mainnet_enabled' returning key");
});
beforeEach(async () => {
  userId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`jp${Date.now()}${Math.floor(Math.random() * 1e6)}`]))!.id;
  device = Keypair.generate();
  accountId = await register(device.publicKey.toBase58());
  jupiterDeps.balance = realBalance;
});
afterEach(() => { jupiterDeps.balance = realBalance; });

test("live buy: request (rug checks in the quote, no tome caps) -> approve -> a real mainnet v0 swap the vault signs and verify accepts; tampered and wrong-key copies are refused", async () => {
  const r = await ask("live");
  expect(r.order).toMatchObject({ plugin: "jupiter", venue: "solana", network: "mainnet", mode: "live", account_id: accountId, key_address: device.publicKey.toBase58(), pay: "SOL" });
  expect(r.quote.safety).toMatchObject({ ok: true, stock: true, symbol: "TSLAx" });
  expect(r.quote.safety.checks.length).toBe(8);
  expect(r.quote.caps).toBeUndefined(); // tome adds no caps (owner 2026-12-25)
  expect(r.quote.px).toBeGreaterThan(0);
  expect(r.quote.route).toMatch(/^Jupiter: /);

  // the throwaway wallet is empty; pretend it holds SOL so prepare gets past its balance check (nothing else is replaced)
  jupiterDeps.balance = async () => 10n ** 12n;
  const a = await approve(r.id);
  const s = a.sign as any;
  expect(s).toMatchObject({ venue: "solana", network: "mainnet", keyAddress: device.publicKey.toBase58() });
  expect(typeof s.lastValidBlockHeight).toBe("number");
  expect(a.summary[0]).toMatch(/^Solana MAINNET, real money: buy about [\d.]+ TSLAx with [\d.]+ SOL \(\$2\)\.$/);
  expect(a.summary.join(" ")).not.toMatch(/Caps?:|capped/);

  const unsigned = Buffer.from(s.txBase64, "base64");
  const tx = VersionedTransaction.deserialize(unsigned);
  expect(tx.version).toBe(0);
  expect(tx.message.staticAccountKeys[0]!.toBase58()).toBe(device.publicKey.toBase58());
  expect(tx.message.header.numRequiredSignatures).toBe(1);
  expect(tx.message.staticAccountKeys.some((k) => k.toBase58() === "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4")).toBe(true);

  // the device: the vault's own signer, the same bytes back with the signature in the payer's slot
  const signed = Buffer.from(signSolanaTxBytes(unsigned, device.secretKey)!).toString("base64");
  const p = await stored(r.id);
  expect(() => verifySubmission(p, { signedTxBase64: signed })).not.toThrow();

  // a tampered copy (one byte of the message), signed by the right key: refused
  const t = Buffer.from(unsigned);
  t[t.length - 20] = t[t.length - 20]! ^ 1;
  const tampered = Buffer.from(signSolanaTxBytes(t, device.secretKey)!).toString("base64");
  expect(() => verifySubmission(p, { signedTxBase64: tampered })).toThrow(SubmitError);
  expect(() => verifySubmission(p, { signedTxBase64: tampered })).toThrow(/not the one tome prepared/);
  // the exact message signed by another key: refused
  const other = Keypair.generate();
  const forged = VersionedTransaction.deserialize(unsigned);
  forged.signatures[0] = ed25519.sign(forged.message.serialize(), other.secretKey.subarray(0, 32));
  expect(() => verifySubmission(p, { signedTxBase64: Buffer.from(forged.serialize()).toString("base64") })).toThrow(/does not verify/);
  // unsigned: refused
  expect(() => verifySubmission(p, { signedTxBase64: s.txBase64 })).toThrow(/does not verify/);

  // simulate the signed transaction on mainnet (sigVerify off). The throwaway fee payer has no SOL, so the
  // runtime stops at the fee: the transaction itself is well formed and its lookup tables resolve.
  const sim = await simulate(signed, { sigVerify: false, replaceRecentBlockhash: true });
  expect(sim.value.err).not.toBeNull();
  expect(JSON.stringify(sim.value.err)).toMatch(/AccountNotFound|InsufficientFundsForFee|InsufficientFunds|InvalidAccountForFee/);
  console.log(`[jupiter it] empty throwaway wallet, simulation: ${JSON.stringify(sim.value.err)}`);
  // nothing was sent: the request still waits for a signature, and no order was written
  const row = await one<any>("select status, submitted_at from trade_requests where id = $1", [r.id]);
  expect(row).toMatchObject({ status: "approved", submitted_at: null });
  expect(await q("select 1 from orders where account_id = $1", [accountId])).toEqual([]);
}, 180_000);

test("the same prepare for a wallet that holds SOL simulates cleanly on mainnet: Jupiter's swap runs and the token arrives", async () => {
  // address only: tome never has a key for it, and building and simulating need none
  const FUNDED = await fundedWallet();
  console.log(`[jupiter it] funded wallet used for simulation: ${FUNDED}`);
  accountId = await register(FUNDED);
  await q("update trade_keys set enabled = false where user_id = $1 and address = $2", [userId, device.publicKey.toBase58()]);
  const r = await ask("live", { stopPct: undefined });
  expect(r.order.key_address).toBe(FUNDED);
  const a = await approve(r.id); // real balance read
  const s = a.sign as any;
  expect(s.keyAddress).toBe(FUNDED);
  const dest = ataOf(FUNDED, TSLAX, TOKEN_2022_PROGRAM);
  const before = await jupiterDeps.rpc().getAccountInfo(new PublicKey(dest), "confirmed");
  const held = before ? Buffer.from(before.data).readBigUInt64LE(64) : 0n;
  const sim = await simulate(s.txBase64, { sigVerify: false, replaceRecentBlockhash: true, accounts: [dest] });
  console.log(`[jupiter it] funded wallet, simulation err ${JSON.stringify(sim.value.err)}, units ${sim.value.unitsConsumed}`);
  if (sim.value.err) console.log((sim.value.logs ?? []).join("\n"));
  expect(sim.value.err).toBeNull();
  expect((sim.value.logs ?? []).some((l) => l === "Program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 success")).toBe(true);
  // the destination token account after the swap: a Token-2022 account owned by the wallet holding at least the minimum out
  const acc = sim.value.accounts?.[0];
  expect(acc).toBeTruthy();
  const data = Buffer.from((acc!.data as string[])[0]!, "base64");
  expect(new PublicKey(data.subarray(0, 32)).toBase58()).toBe(TSLAX);
  expect(new PublicKey(data.subarray(32, 64)).toBase58()).toBe(FUNDED);
  const p = await stored(r.id);
  expect(data.readBigUInt64LE(64) - held).toBeGreaterThanOrEqual(BigInt(p.ctx.minOut));
  expect(p.ctx.simErr).toBeNull(); // prepare sized the compute limit from its own simulation
}, 180_000);

test("no tome caps: a large buy and a busy day are asked (the user's own limits still apply); rug checks and the kill switch refuse", async () => {
  const big: Limits = { budgetUsd: 5000, maxPerTradeUsd: 5000, maxLeverage: 1, maxRuns: 1 };
  // $3000 already bought on mainnet today does not matter to tome
  await q(`insert into orders (account_id, mode, venue, market, side, size_usd, leverage, request, status) values ($1,'live','solana',$2,'long',3000,1,'{}','filled')`, [accountId, TSLAX]);
  const r = await requestTrade({ userId, source: "chat", mode: "live", action: buy({ size: { usd: 1000 } }), limits: big, plan: "A large TSLAx buy." });
  expect(r.order).toMatchObject({ network: "mainnet", size_usd: 1000 });
  // the user's own per-trade limit (the strategy or one-off limits) still refuses
  await expect(ask("live", { size: { usd: 11 } })).rejects.toThrow(/per-trade limit/);
  await expect(ask("practice", { market: FAKE_TSLAX })).rejects.toThrow(/^tome will not buy TSLAx \(VPaS\.\.\.pump\): .*Jupiter flags it as suspicious/);
  await one("update config set value = 'false'::jsonb where key = 'sol.mainnet_enabled' returning key");
  try {
    await expect(ask("live")).rejects.toThrow(/Solana is switched off/);
  } finally {
    await one("update config set value = 'true'::jsonb where key = 'sol.mainnet_enabled' returning key");
  }
  const failed = await q<any>("select result from trade_requests where user_id = $1 and status = 'failed' order by created_at", [userId]);
  expect(failed.length).toBe(3);
}, 120_000);

test("a Solana buy that leaves the network out goes to mainnet through Jupiter", async () => {
  const { network: _n, ...noNet } = buy();
  const r = await requestTrade({ userId, source: "chat", mode: "live", action: noNet as Action, limits, plan: "No network named." });
  expect(r.order).toMatchObject({ plugin: "jupiter", venue: "solana", network: "mainnet", account_id: accountId });
}, 120_000);

test("practice: fills at the Jupiter quote with no network writes, marks from Price v3, closes at a Jupiter sell quote", async () => {
  const r = await ask("practice");
  const done = (await approveTrade(r.id, userId)) as TradeView;
  expect(done.result?.reason ?? null).toBeNull();
  expect(done.status).toBe("executed");
  const pos = await one<any>("select * from positions where id = $1", [done.result.positionId]);
  expect(pos).toMatchObject({ mode: "practice", venue: "solana", network: "mainnet", market: TSLAX });
  expect(Number(pos.size)).toBeGreaterThan(0);
  expect(Number(pos.stop_px)).toBeCloseTo(Number(pos.entry_px) * 0.9, 6);
  const m = await markFor(pos);
  expect(m / Number(pos.entry_px)).toBeGreaterThan(0.9);
  expect(m / Number(pos.entry_px)).toBeLessThan(1.1);
  const note = await closePosition(pos, "test close");
  expect(note).toMatch(/^closed XsDo\.\.\.HzoB \(test close\) at \$[\d.]+, [+-]\$\d+\.\d\d$/);
  const closed = await one<any>("select closed_at, exit_px, pnl_usd from positions where id = $1", [pos.id]);
  expect(closed.closed_at).not.toBeNull();
  // practice USDC: the spend went out on the open and cost + P&L came back on the close (no platform fee unless an account collects it)
  const l = await q<any>("select kind, amount_usd::float8 as amt from practice_ledger where user_id = $1 and position_id = $2 order by id", [userId, pos.id]);
  expect(l.map((x) => x.kind)).toEqual(["open", "close"]);
  expect(l[0].amt).toBe(-Number(pos.cost_usd));
  expect(l[1].amt).toBeCloseTo(Math.max(0, Number(pos.cost_usd) + Number(closed.pnl_usd)), 5);
}, 120_000);

test("live close: a held position becomes a sell to SOL the device signs; verify accepts the signed copy", async () => {
  const pos = await one<any>(
    `insert into positions (account_id, mode, venue, network, market, side, entry_px, size, margin_usd) values ($1,'live','solana','mainnet',$2,'long',400,0.004,1.6) returning *`,
    [accountId, TSLAX],
  );
  const r = await requestClose({ userId, source: "chat", positionIds: [pos.id], reason: "closed early", plan: "Take it off." });
  expect(r!.order).toMatchObject({ plugin: "jupiter", network: "mainnet", key_address: device.publicKey.toBase58() });
  // the wallet holds the position's tokens (400000 raw at 8 decimals = 0.004)
  jupiterDeps.balance = async () => 400_000n;
  const a = await approve(r!.id);
  expect(a.summary[0]).toMatch(/^Solana MAINNET, real money: sell 0\.004 of XsDo\.\.\.HzoB for about [\d.]+ SOL/);
  const signed = Buffer.from(signSolanaTxBytes(Buffer.from((a.sign as any).txBase64, "base64"), device.secretKey)!).toString("base64");
  const p = await stored(r!.id);
  expect(() => verifySubmission(p, { signedTxBase64: signed })).not.toThrow();
}, 120_000);

// leave nothing open in tome_test: the engine's watcher prices every open position, and these need a network each
afterAll(async () => {
  await q(
    `update positions p set closed_at = now(), exit_px = entry_px, pnl_usd = 0 from accounts a join users u on u.id = a.user_id
      where a.id = p.account_id and p.closed_at is null and u.username like 'jp%'`,
  );
});
