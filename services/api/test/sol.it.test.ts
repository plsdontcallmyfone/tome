// Solana vault end to end on REAL devnet (TOME_DATABASE_URL=postgres:///tome_test). A throwaway user,
// funded with 0.25 SOL by the devnet deployer, opens a vault by signing the transaction the API builds,
// deposits, the executor buys and sells the test token through the vault, a pause stops trading, and
// the user withdraws. Leftover SOL goes back to the deployer. Spend per run: network fees and the
// vault's rent, well under 0.02 SOL.
import { test, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { q, one } from "@tome/db";
import { execute, closeStrategyPositions, markFor, solClient } from "@tome/executor";
import { DEVNET, VAULT_RENT } from "@tome/sol";
import { solBuildTx, solConnectFinish, solConnectStart, solQuote, solStatus, solSubmit } from "../src/sol.ts";

const SOL = 1_000_000_000;
const conn = new Connection(process.env.TOME_SOL_RPC ?? "https://api.devnet.solana.com", "confirmed");
const deployer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(`${os.homedir()}/.config/tome/devnet-deployer.json`, "utf8"))));
const user = Keypair.generate();
let userId = "", strategyId = "", practiceId = "";
const limits = { maxPerTradeUsd: 50, maxLeverage: 1, budgetUsd: 100, maxRuns: 5 } as any;
const buy = (usd: number) => ({ id: "a1", venue: "solana", kind: "buy", market: DEVNET.testMint, size: { usd }, label: "buy test token" }) as any;

/** What a wallet does: sign the unsigned transaction the API returned, then hand it back to be relayed. */
async function signAndSubmit(base64: string): Promise<string> {
  const tx = Transaction.from(Buffer.from(base64, "base64"));
  tx.partialSign(user);
  return (await solSubmit(tx.serialize().toString("base64"))).signature;
}

beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("run with TOME_DATABASE_URL=postgres:///tome_test");
  const u = await one<{ id: string }>("insert into users (username) values ($1) returning id", [`sol_${Date.now().toString(36)}`]);
  userId = u!.id;
  const draft = { name: "sol test", actions: [buy(2)], limits };
  strategyId = (await one<{ id: string }>("insert into strategies (user_id, draft, mode, status) values ($1,$2,'live','running') returning id", [userId, JSON.stringify(draft)]))!.id;
  practiceId = (await one<{ id: string }>("insert into strategies (user_id, draft, mode, status) values ($1,$2,'practice','running') returning id", [userId, JSON.stringify(draft)]))!.id;
  await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: user.publicKey, lamports: 0.25 * SOL })), [deployer]);
}, 120_000);

afterAll(async () => {
  // return what is left (user wallet and the trading key cannot be swept: tome never moves its balance) to the deployer
  const bal = await conn.getBalance(user.publicKey);
  if (bal > 10_000) await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: user.publicKey, toPubkey: deployer.publicKey, lamports: bal - 5_000 })), [user]).catch(() => {});
}, 120_000);

test("practice: buy at the pool quote, mark, close", async () => {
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

test("no vault: status says so and a live order is refused", async () => {
  const s = await solStatus(userId);
  expect(s.connected).toBe(false);
  expect(s.ready).toBe(false);
  await expect(execute({ strategyId, userId, mode: "live", action: buy(2), limits })).rejects.toThrow(/Import a Solana key/);
});

test("connect: the user signs the open transaction, finish confirms it on chain", async () => {
  const input = {
    owner: user.publicKey.toBase58(), depositLamports: BigInt(0.1 * SOL),
    limits: { mints: [DEVNET.testMint], anyMint: false, maxInPerTradeLamports: BigInt(0.05 * SOL), windowCapLamports: BigInt(0.2 * SOL), windowSecs: 3600, maxTradesPerWindow: 10, expiryTs: 0 },
  };
  await expect(solConnectStart(userId, { ...input, depositLamports: 1000n })).rejects.toThrow(/at least/);
  const start = await solConnectStart(userId, input);
  expect(start.summary.join(" ")).toMatch(/Only you can withdraw/);
  // before the user signs, nothing is connected and finish refuses
  expect((await solStatus(userId)).connected).toBe(false);
  await expect(solConnectFinish(userId, input.owner)).rejects.toThrow(/not on chain yet/);
  await signAndSubmit(start.tx);
  const s: any = await solConnectFinish(userId, input.owner);
  expect(s.connected).toBe(true);
  expect(s.ready, s.why).toBe(true);
  expect(s.owner).toBe(user.publicKey.toBase58());
  expect(s.agent).toBe(start.agent);
  expect(s.equityLamports).toBe(String(0.1 * SOL));
  expect(s.agentLamports).toBe(start.agentFeeLamports);
  expect(s.limits.mints).toEqual([DEVNET.testMint]);
  await expect(solConnectStart(userId, input)).rejects.toThrow(/already has a tome vault/);
}, 120_000);

test("deposit through a built transaction", async () => {
  const t = await solBuildTx(userId, { kind: "deposit", lamports: BigInt(0.05 * SOL) });
  expect(t.summary).toMatch(/Deposits 0.05 SOL/);
  await signAndSubmit(t.tx);
  expect((await solStatus(userId) as any).equityLamports).toBe(String(0.15 * SOL));
}, 120_000);

test("the relay refuses a transaction that calls another program", async () => {
  const memo = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
  const { blockhash } = await conn.getLatestBlockhash();
  const tx = new Transaction({ feePayer: user.publicKey, recentBlockhash: blockhash }).add({ programId: memo, keys: [], data: Buffer.from("x") });
  tx.sign(user);
  await expect(solSubmit(tx.serialize().toString("base64"))).rejects.toThrow(/does not relay/);
});

test("live: the executor buys through the vault, then sells; limits hold", async () => {
  // above the vault's on-chain per-trade limit (0.05 SOL): refused before anything is sent
  await expect(execute({ strategyId, userId, mode: "live", action: buy(40), limits })).rejects.toThrow(/per-trade limit/);

  const quote = await solQuote(DEVNET.testMint, "buy", 10_000_000n);
  expect(BigInt(quote.out)).toBeGreaterThan(0n);
  const before: any = await solStatus(userId);
  const r = await execute({ strategyId, userId, mode: "live", action: buy(2), limits });
  expect(r.ok, r.detail).toBe(true);
  expect(r.status).toBe("filled");
  const p = await one<any>("select * from positions where id = $1", [r.positionId]);
  const o = await one<any>("select * from orders where id = $1", [r.orderId]);
  expect(o.response.signature).toMatch(/^[1-9A-HJ-NP-Za-km-z]{80,90}$/);
  const mid: any = await solStatus(userId);
  const spent = BigInt(before.equityLamports) - BigInt(mid.equityLamports);
  expect(spent.toString()).toBe(o.response.spentLamports);
  expect(spent).toBe(BigInt(o.request.lamportsIn));
  // the vault now holds exactly the tokens the position records
  const held = mid.tokens.find((t: any) => t.mint === DEVNET.testMint);
  expect(held.amountRaw).toBe(o.response.gotRaw);
  expect(Number(p.size)).toBeCloseTo(held.amount, 6);
  expect(Number(p.entry_px) * Number(p.size)).toBeCloseTo(2, 1);
  expect(mid.windowTrades).toBe(1);

  const c = await closeStrategyPositions({ strategyId, userId }, "test");
  expect(c.detail, c.detail).toMatch(/closed/);
  const closed = await one<any>("select * from positions where id = $1", [r.positionId]);
  expect(closed.closed_at).not.toBeNull();
  expect(closed.exit_px).not.toBeNull();
  const after: any = await solStatus(userId);
  expect(after.tokens.find((t: any) => t.mint === DEVNET.testMint).amountRaw).toBe("0");
  // SOL came back, less only what the pool's price impact took (no fee in the test pool)
  const lost = BigInt(before.equityLamports) - BigInt(after.equityLamports);
  expect(lost >= 0n && lost < spent / 100n, `lost ${lost}`).toBe(true);
  expect(Number(closed.pnl_usd)).toBeLessThanOrEqual(0.01);
}, 180_000);

test("pause stops trading; the user withdraws everything", async () => {
  await signAndSubmit((await solBuildTx(userId, { kind: "pause", paused: true })).tx);
  const s: any = await solStatus(userId);
  expect(s.paused).toBe(true);
  expect(s.ready).toBe(false);
  await expect(execute({ strategyId, userId, mode: "live", action: buy(2), limits })).rejects.toThrow(/paused/);

  const w = await solBuildTx(userId, { kind: "withdraw", all: true });
  await signAndSubmit(w.tx);
  const end: any = await solStatus(userId);
  expect(end.equityLamports).toBe("0");
  expect(await conn.getBalance(new PublicKey(end.vault))).toBe(VAULT_RENT);
  await expect(solBuildTx(userId, { kind: "withdraw", all: true })).rejects.toThrow(/nothing to withdraw/);
  expect(solClient()).toBeTruthy();
  await q("update strategies set status = 'stopped' where user_id = $1", [userId]);
}, 180_000);
