// An imported Solana key trading from its own wallet on REAL devnet (docs/KEYS.md N4). A throwaway keypair
// made here is funded with 0.1 SOL by the devnet deployer, imported through the route, switched on, and the
// executor buys and sells the test token straight from that wallet (no vault). Leftover SOL goes back to
// the deployer at the end (by this test, with the throwaway's own signature: tome has no such path).
// Run: TOME_DATABASE_URL=postgres:///tome_test pnpm --filter @tome/api test
import { test, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { q, one } from "@tome/db";
import { execute, closeStrategyPositions, solClient, KEY_OFF } from "@tome/executor";
import { DEVNET } from "@tome/sol";
import { tradeKeyRoutes } from "../src/trade-keys.ts";
import { solStatus } from "../src/sol.ts";

const SOL = 1_000_000_000;
const conn = new Connection(process.env.TOME_SOL_RPC ?? "https://api.devnet.solana.com", "confirmed");
const deployer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(`${os.homedir()}/.config/tome/devnet-deployer.json`, "utf8"))));
const wallet = Keypair.generate();
const mint = new PublicKey(DEVNET.testMint);
const limits = { maxPerTradeUsd: 50, maxLeverage: 1, budgetUsd: 100, maxRuns: 5 } as any;
const buy = { id: "a1", venue: "solana", kind: "buy", market: DEVNET.testMint, size: { usd: 2 }, label: "buy test token" } as any;
const json = (res: any, code: number, body: unknown) => { res.code = code; res.body = body; };
const routes = tradeKeyRoutes(json, async (req: any) => req.payload ?? {});
let userId = "", strategyId = "", keyId = "", positionId = "";

async function call(method: string, path: string, payload?: unknown): Promise<{ code: number; body: any }> {
  for (const [m, re, h] of routes) {
    const match = path.match(re);
    if (m !== method || !match) continue;
    const res: any = {};
    await h({ url: path, method, payload, headers: {} } as any, res, { userId }, match);
    return res;
  }
  throw new Error(`no route ${method} ${path}`);
}

beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("run with TOME_DATABASE_URL=postgres:///tome_test");
  userId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`sold_${Date.now().toString(36)}`]))!.id;
  strategyId = (await one<{ id: string }>("insert into strategies (user_id, draft, mode, status) values ($1,$2,'live','running') returning id", [userId, JSON.stringify({ name: "sol direct", actions: [buy], limits })]))!.id;
  await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: wallet.publicKey, lamports: 0.1 * SOL })), [deployer]);
}, 120_000);

afterAll(async () => {
  const bal = await conn.getBalance(wallet.publicKey);
  if (bal > 10_000) await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: wallet.publicKey, toPubkey: deployer.publicKey, lamports: bal - 5_000 })), [wallet]).catch(() => {});
}, 120_000);

test("import, off refuses, on buys from the wallet itself", async () => {
  const made = await call("POST", "/api/keys/trading", { kind: "sol_pk", label: "Devnet wallet", network: "solana:devnet", secret: JSON.stringify(Array.from(wallet.secretKey)) });
  expect(made.code, JSON.stringify(made.body)).toBe(200);
  expect(made.body.key.address).toBe(wallet.publicKey.toBase58());
  keyId = made.body.key.id;
  await expect(execute({ strategyId, userId, mode: "live", action: buy, limits })).rejects.toThrow(KEY_OFF);
  expect(await solStatus(userId)).toMatchObject({ connected: true, ready: false, why: KEY_OFF });

  await call("POST", `/api/keys/trading/${keyId}/toggle`, { enabled: true });
  expect(await solStatus(userId)).toMatchObject({ connected: true, ready: true, owner: wallet.publicKey.toBase58(), key: { id: keyId } });
  const before = await conn.getBalance(wallet.publicKey);
  const r = await execute({ strategyId, userId, mode: "live", action: buy, limits });
  expect(r.ok, r.detail).toBe(true);
  expect(r.status).toBe("filled");
  positionId = r.positionId!;
  const p = await one<any>("select * from positions where id = $1", [positionId]);
  const o = await one<any>("select * from orders where id = $1", [r.orderId]);
  expect(p).toMatchObject({ venue: "solana", mode: "live", side: "long" });
  expect(o.request.wallet).toBe(wallet.publicKey.toBase58());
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
  expect((await one<any>("select last_used_at from trade_keys where id = $1", [keyId])).last_used_at).not.toBeNull();
}, 120_000);

test("off: the close is refused; on: it sells back to the same wallet", async () => {
  await call("POST", `/api/keys/trading/${keyId}/toggle`, { enabled: false });
  const no = await closeStrategyPositions({ strategyId, userId }, "test");
  expect(no.detail).toContain(`not possible: ${KEY_OFF}`);
  expect((await one<any>("select closed_at from positions where id = $1", [positionId])).closed_at).toBeNull();

  await call("POST", `/api/keys/trading/${keyId}/toggle`, { enabled: true });
  const before = await conn.getBalance(wallet.publicKey);
  const c = await closeStrategyPositions({ strategyId, userId }, "test");
  expect(c.detail).toMatch(/^closed .* at \$/);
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

  await call("POST", `/api/keys/trading/${keyId}/remove`);
  expect((await q("select 1 from trade_keys where id = $1 and key_enc is null and removed_at is not null", [keyId])).length).toBe(1);
}, 120_000);
