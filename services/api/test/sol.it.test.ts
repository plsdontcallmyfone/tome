// Solana on REAL devnet (TOME_DATABASE_URL=postgres:///tome_test), the way docs/VAULT.md V2 has it: the
// server holds no key. A throwaway wallet made here is the "device": it is funded with 0.1 SOL by the
// devnet deployer, registers only its address (with a signed challenge), and signs the swap transactions
// the server prepares. The server checks each signed transaction is exactly the one it prepared, relays
// it and records the fill. Leftover SOL goes back to the deployer at the end (signed by the throwaway).
// The older vault flow, where tome held a trading key, is gone: opening a vault is no longer served.
// Since Live = mainnet (2026-12-25) new Solana trades go to Jupiter on mainnet and devnet keys are no longer taken;
// this file names "devnet" on purpose and stands in a key registered before then, to prove the devnet path older
// positions still use. sol.network is set to devnet for this file only (solStatus reads it) and put back after.
// Run: TOME_DATABASE_URL=postgres:///tome_test pnpm --filter @tome/api test
import { test, expect, beforeAll, afterAll } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { q, one } from "@tome/db";
import { execute, closeStrategyPositions, markFor, solClient, requestTrade, requestClose, approveTrade, submitTrade, killAll, getTrade, needsSignature, KEY_OFF, SOL_EXITS_NOTICE, SubmitError, type SignRequest, type SolSign, type TradeView } from "@tome/executor";
import { DEVNET } from "@tome/sol";
import { tradeKeyRoutes } from "../src/trade-keys.ts";
import { solRoutes } from "../src/sol-routes.ts";
import { solQuote, solStatus, solSubmit } from "../src/sol.ts";

const SOL = 1_000_000_000;
const conn = new Connection(process.env.TOME_SOL_RPC ?? "https://api.devnet.solana.com", "confirmed");
const deployer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(`${os.homedir()}/.config/tome/devnet-deployer.json`, "utf8"))));
const wallet = Keypair.generate();
const me = wallet.publicKey.toBase58();
const mint = new PublicKey(DEVNET.testMint);
const limits = { maxPerTradeUsd: 50, maxLeverage: 1, budgetUsd: 100, maxRuns: 5 } as any;
const buy = (usd: number) => ({ id: "a1", venue: "solana", network: "devnet", kind: "buy", market: DEVNET.testMint, size: { usd }, stopPct: 50, targetPct: 100, label: "buy test token" }) as any;
const json = (res: any, code: number, body: unknown) => { res.code = code; res.body = body; };
const routes = [...tradeKeyRoutes(json, async (req: any) => req.payload ?? {}), ...solRoutes(json, async (req: any) => req.payload ?? {})];
let userId = "", practiceId = "", keyId = "", positionId = "";
let solNetworkWas: unknown = "mainnet";
const events: any[] = [];
const notify = (_u: string, e: any) => events.push(e);

async function call(method: string, path: string, payload?: unknown): Promise<{ code: number; body: any } | null> {
  for (const [m, re, h] of routes) {
    const match = path.match(re);
    if (m !== method || !match) continue;
    const res: any = { setHeader() {} };
    await (h as any)({ url: path, method, payload, headers: {} }, res, { userId }, match);
    return res;
  }
  return null;
}
/** What the device's vault does with a prepared Solana payload: sign the transaction, hand it back whole. */
function deviceSign(s: SolSign): { signedTxBase64: string } {
  const tx = Transaction.from(Buffer.from(s.txBase64, "base64"));
  tx.partialSign(wallet);
  return { signedTxBase64: tx.serialize().toString("base64") };
}
const sign = async (id: string) => { const r = await approveTrade(id, userId, { notify }); if (!needsSignature(r)) throw new Error(`expected a payload to sign: ${JSON.stringify((r as TradeView).result)}`); return r as SignRequest; };

beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("run with TOME_DATABASE_URL=postgres:///tome_test");
  userId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`sol_${Date.now().toString(36)}`]))!.id;
  solNetworkWas = (await one<{ value: unknown }>("select value from config where key = 'sol.network'"))?.value ?? "mainnet";
  await q("update config set value = '\"devnet\"' where key = 'sol.network'");
  practiceId = (await one<{ id: string }>("insert into strategies (user_id, draft, mode, status) values ($1,$2,'practice','running') returning id", [userId, JSON.stringify({ name: "sol test", actions: [buy(2)], limits })]))!.id;
  await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: wallet.publicKey, lamports: 0.1 * SOL })), [deployer]);
}, 120_000);

afterAll(async () => {
  await q("update config set value = $1 where key = 'sol.network'", [JSON.stringify(solNetworkWas)]);
  const bal = await conn.getBalance(wallet.publicKey);
  if (bal > 10_000) await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: wallet.publicKey, toPubkey: deployer.publicKey, lamports: bal - 5_000 })), [wallet]).catch(() => {});
}, 120_000);

test("practice: buy at the pool quote, mark, close (no key involved)", async () => {
  const r = await execute({ strategyId: practiceId, userId, mode: "practice", action: buy(2), limits });
  expect(r.ok, r.detail).toBe(true);
  expect(r.status).toBe("practice");
  const p = await one<any>("select * from positions where id = $1", [r.positionId]);
  expect(p.venue).toBe("solana");
  expect(Number(p.entry_px) * Number(p.size)).toBeCloseTo(2, 1); // about $2 of tokens
  const mark = await markFor(p);
  expect(mark).toBeGreaterThan(0);
  expect(Math.abs(mark / Number(p.entry_px) - 1)).toBeLessThan(0.05);
  const c = await closeStrategyPositions({ strategyId: practiceId, userId }, "test");
  expect(c.detail).toMatch(/closed/);
  const closed = await one<any>("select closed_at, pnl_usd from positions where id = $1", [r.positionId]);
  expect(closed.closed_at).not.toBeNull();
  expect(Math.abs(Number(closed.pnl_usd))).toBeLessThan(0.2);
}, 60_000);

test("no signer: status says so, nothing live can be asked, and the server cannot sign by itself", async () => {
  expect(await solStatus(userId)).toMatchObject({ connected: false, ready: false, why: "Add a Solana key to your device vault and switch it on before trading live." });
  await expect(requestTrade({ userId, source: "chat", mode: "live", action: buy(2), limits, plan: "test" })).rejects.toThrow(/Add a Solana key to your device vault/);
  expect(await execute({ userId, mode: "live", action: buy(2), limits })).toMatchObject({ ok: false, status: "rejected" });
  // the old vault flow that sealed a trading key on the server is not served any more
  expect(await call("POST", "/api/sol/connect", {})).toBeNull();
  expect(await call("POST", "/api/sol/connect/finish", {})).toBeNull();
  expect((await call("POST", "/api/sol/tx", { kind: "pause", paused: true }))!.body.error).toBe("open a Solana vault first");
  expect((await solQuote(DEVNET.testMint, "buy", 10_000_000n)).out).toMatch(/^\d+$/);
}, 60_000);

test("the owner relay still refuses a transaction that calls another program", async () => {
  const memo = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
  const { blockhash } = await conn.getLatestBlockhash();
  const tx = new Transaction({ feePayer: wallet.publicKey, recentBlockhash: blockhash }).add({ programId: memo, keys: [], data: Buffer.from("x") });
  tx.sign(wallet);
  await expect(solSubmit(tx.serialize().toString("base64"))).rejects.toThrow(/does not relay/);
}, 60_000);

test("a devnet key is no longer registered; one registered before 2026-12-25 still works: off refuses, on is ready", async () => {
  const challenge = (await call("GET", "/api/keys/trading/challenge"))!.body.challenge as string;
  const priv = crypto.createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(wallet.secretKey.slice(0, 32))]), format: "der", type: "pkcs8" });
  const proof = crypto.sign(null, Buffer.from(challenge, "utf8"), priv).toString("base64");
  const made = (await call("POST", "/api/keys/trading", { kind: "sol_pk", label: "Devnet wallet", network: "solana:devnet", address: me, location: "extension", proof }))!;
  expect(made.code).toBe(400);
  expect(made.body.error).toMatch(/Test network keys are not accepted/);
  // what registration stored before 2026-12-25: public data only, switched off
  keyId = (await one<{ id: string }>("insert into trade_keys (user_id, kind, label, network, address, location, enabled, proven_at) values ($1,'sol_pk','Devnet wallet','solana:devnet',$2,'extension',false,now()) returning id", [userId, me]))!.id;
  await q("insert into accounts (user_id, venue, network, address, agent_address, trade_key_id) values ($1,'solana','devnet',$2,$2,$3)", [userId, me, keyId]);
  await expect(requestTrade({ userId, source: "chat", mode: "live", action: buy(2), limits, plan: "test" })).rejects.toThrow(KEY_OFF);
  expect(await solStatus(userId)).toMatchObject({ connected: true, ready: false, why: KEY_OFF });
  await call("POST", `/api/keys/trading/${keyId}/toggle`, { enabled: true });
  expect(await solStatus(userId)).toMatchObject({ connected: true, ready: true, owner: me, key: { id: keyId, address: me, location: "extension" } });
}, 60_000);

test("live buy: the server prepares the swap, refuses a tampered or foreign signature, and relays the one the wallet signed", async () => {
  const r = await requestTrade({ userId, source: "chat", mode: "live", action: buy(2), limits, plan: "Buy a little of the test token." }, { notify });
  expect(r.order).toMatchObject({ venue: "solana", mode: "live", key_address: me });
  expect(r.exits.on_venue).toBe(false);
  const a = await sign(r.id);
  const s = a.sign as SolSign;
  expect(s).toMatchObject({ venue: "solana", network: "devnet", keyAddress: me });
  expect(Object.keys(s).sort()).toEqual(["expiresAt", "keyAddress", "network", "txBase64", "venue"]);
  // unsigned, paid by the wallet, and calling nothing but the swap's own programs
  const tx = Transaction.from(Buffer.from(s.txBase64, "base64"));
  expect(tx.feePayer!.toBase58()).toBe(me);
  expect(tx.signatures.every((x) => x.signature === null)).toBe(true);
  expect(tx.instructions.some((ix) => ix.programId.toBase58() === DEVNET.testamm)).toBe(true);
  expect(a.summary).toContain(SOL_EXITS_NOTICE);
  expect(a.summary.join("\n")).toMatch(/Solana devnet: buy about .* tokens of .* with 0\.\d+ SOL \(\$2\)/);
  expect(a.summary.join("\n")).toMatch(/Worst price: at least .* tokens/);
  expect(a.summary.join("\n")).toMatch(/Stop: sell if the price falls to about \$/);

  const before = await conn.getBalance(wallet.publicKey);
  // tampered: the same wallet signs a transaction that also sends SOL somewhere else
  const evil = Transaction.from(Buffer.from(s.txBase64, "base64"));
  evil.add(SystemProgram.transfer({ fromPubkey: wallet.publicKey, toPubkey: deployer.publicKey, lamports: 1000 }));
  await expect(submitTrade(r.id, userId, deviceSign({ ...s, txBase64: evil.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64") }), { notify })).rejects.toThrow(/not the one tome prepared/);
  // signed by a key that is not the registered one, and not signed at all
  const forged = Transaction.from(Buffer.from(s.txBase64, "base64"));
  const stranger = crypto.generateKeyPairSync("ed25519").privateKey;
  forged.addSignature(wallet.publicKey, crypto.sign(null, forged.serializeMessage(), stranger));
  await expect(submitTrade(r.id, userId, { signedTxBase64: forged.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64") }, { notify })).rejects.toBeInstanceOf(SubmitError);
  await expect(submitTrade(r.id, userId, { signedTxBase64: s.txBase64 }, { notify })).rejects.toThrow(/does not verify/);
  expect(await conn.getBalance(wallet.publicKey)).toBe(before);
  expect((await getTrade(r.id, userId))!).toMatchObject({ status: "approved", awaitingSignature: true });

  const done = await submitTrade(r.id, userId, deviceSign(s), { notify });
  expect(done.status, JSON.stringify(done.result)).toBe("executed");
  positionId = done.result.positionId;
  const p = await one<any>("select * from positions where id = $1", [positionId]);
  const o = await one<any>("select * from orders where id = $1", [done.result.orderId]);
  expect(p).toMatchObject({ venue: "solana", mode: "live", side: "long", exits_on_venue: false });
  expect(o.request.wallet).toBe(me);
  expect(o.response.signature).toMatch(/^[1-9A-HJ-NP-Za-km-z]{80,90}$/);
  // the tokens are in the wallet's own token account, and the position records exactly that amount
  const held = await solClient().walletTokens(wallet.publicKey, mint);
  expect(held).toBe(BigInt(o.response.gotRaw));
  expect(held).toBeGreaterThan(0n);
  expect(Number(p.size)).toBeCloseTo(Number(held) / 10 ** o.response.decimals, 6);
  expect(Number(p.entry_px) * Number(p.size)).toBeCloseTo(2, 1);
  // the wallet paid the swap amount plus fees and its token account's rent, and nothing else left it
  const spent = before - (await conn.getBalance(wallet.publicKey));
  expect(spent).toBeGreaterThanOrEqual(Number(o.response.spentLamports));
  expect(spent - Number(o.response.spentLamports)).toBeLessThan(0.005 * SOL);
  expect(done.latencyMs).toBeGreaterThanOrEqual(0);
  expect((await one<any>("select last_used_at from trade_keys where id = $1", [keyId])).last_used_at).not.toBeNull();
}, 180_000);

test("stop everything cannot sell for the user: it asks, and the wallet's signature sells back to the same wallet", async () => {
  // with the key off nobody may be asked to sign, so the close is reported as not possible
  await call("POST", `/api/keys/trading/${keyId}/toggle`, { enabled: false });
  const off = await killAll(userId, { notify });
  expect(off.needsSignature).toBe(0);
  expect(off.failed.join(" ")).toContain(KEY_OFF);
  await expect(requestClose({ userId, source: "chat", positionIds: [positionId], reason: "test", plan: "test" })).rejects.toThrow(KEY_OFF);
  await call("POST", `/api/keys/trading/${keyId}/toggle`, { enabled: true });

  const k = await killAll(userId, { notify });
  expect(k).toMatchObject({ needsSignature: 1, closed: [], failed: [] });
  expect((await one<any>("select closed_at from positions where id = $1", [positionId])).closed_at).toBeNull();
  const req = (await getTrade(k.signRequests[0]!, userId))!;
  expect(req).toMatchObject({ kind: "close", urgent: true, source: "system", keyAddress: me });

  const before = await conn.getBalance(wallet.publicKey);
  const a = await sign(req.id);
  const s = a.sign as SolSign;
  expect(a.summary.join("\n")).toMatch(/Solana devnet: sell .* tokens of .* for about 0\.\d+ SOL/);
  const done = await submitTrade(req.id, userId, deviceSign(s), { notify });
  expect(done.status, JSON.stringify(done.result)).toBe("executed");
  const p = await one<any>("select * from positions where id = $1", [positionId]);
  expect(p.closed_at).not.toBeNull();
  expect(Math.abs(Number(p.pnl_usd))).toBeLessThan(0.2);
  expect(await solClient().walletTokens(wallet.publicKey, mint)).toBe(0n);
  const sell = await one<any>("select * from orders where account_id = $1 and side = 'sell'", [p.account_id]);
  expect(sell.response.receivedSource).toBe("transaction");
  // the SOL the pool paid out came back to this wallet (less the network fee)
  const gained = (await conn.getBalance(wallet.publicKey)) - before;
  expect(Number(sell.response.receivedLamports) - gained).toBeGreaterThanOrEqual(0);
  expect(Number(sell.response.receivedLamports) - gained).toBeLessThan(0.0001 * SOL);
  expect(events.some((e) => e.type === "exit" && e.positionId === positionId)).toBe(true);

  await call("POST", `/api/keys/trading/${keyId}/remove`);
  expect((await q("select 1 from trade_keys where id = $1 and removed_at is not null", [keyId])).length).toBe(1);
}, 180_000);
