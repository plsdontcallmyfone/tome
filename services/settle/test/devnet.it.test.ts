// Royalties end to end on real devnet (run alone; costs only fees and rent, everything else returns to the
// deployer): user B's vault trades to a profit on the test pool, the attestor settles with the share
// credited to author A's idea, an epoch is posted, and after the challenge window A claims real lamports.
//   TOME_DEVNET_E2E=1 TOME_DATABASE_URL=postgres:///tome_test npx vitest run test/devnet.it.test.ts
// Skipped unless TOME_DEVNET_E2E=1, so the ordinary test run never touches the chain's config.
// The challenge window is 600 s on devnet; this test lowers it to 5 s with the admin key just for its own
// epoch post and restores it right after.
import { test as vtest, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { Keypair, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction, LAMPORTS_PER_SOL as SOL } from "@solana/web3.js";
import { q, one, db } from "@tome/db";
import { MandateClient, DEVNET, keypairFromFile, mandatePda, vaultPda, configPda, type Limits } from "@tome/sol";
import { accrueOnce, createBill, postEpochOnce, claimTx, reconcileClaims, royaltySummary, attestor, chain } from "../src/index.ts";

const RUN = process.env.TOME_DEVNET_E2E === "1";
const test = RUN ? vtest : vtest.skip;
const key = (f: string) => keypairFromFile(fs.readFileSync(path.join(os.homedir(), ".config/tome", f), "utf8"));
const deployer = key("devnet-deployer.json");
const c: MandateClient = chain();
const MINT = new PublicKey(DEVNET.testMint);
const tag = crypto.randomBytes(4).toString("hex");
const userB = Keypair.generate(), agentB = Keypair.generate(), whale = Keypair.generate(), whaleAgent = Keypair.generate(), authorA = Keypair.generate();
// kept on disk (mode 600, never printed) until the final sweep succeeds, so a failed cleanup is recoverable
const KEYFILE = path.join(os.homedir(), `.config/tome/devnet/e2e-royalty-${tag}.json`);
const idB = BigInt(Date.now()), idW = idB + 1n;
const MB = mandatePda(userB.publicKey, idB), MW = mandatePda(whale.publicKey, idW);
let payerId = "", authorId = "", accountId = "", ideaId = "", strategyId = "";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const bal = (k: PublicKey) => c.conn.getBalance(k, "confirmed");

async function fund(to: PublicKey, sol: number) {
  await c.send([SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: to, lamports: Math.round(sol * SOL) })], [deployer]);
}
const limits = (perTrade: number): Limits => ({
  venues: 1, anyMint: false, mints: [MINT.toBase58()], maxInPerTrade: BigInt(perTrade * SOL), windowCap: BigInt(20 * SOL), windowSecs: 3600, maxTradesPerWindow: 20, expiryTs: 0, paused: false,
});
const setChallenge = (secs: number) => (c.program.methods as any)
  .setConfig({ protocolBps: null, buybackVault: null, swapsPaused: null, attestor: null, venues: null, maxRoyaltyBps: null, challengeSecs: secs, admin: null })
  .accountsStrict({ admin: deployer.publicKey, config: configPda() }).instruction();

beforeAll(async () => {
  if (!RUN) return;
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("run with TOME_DATABASE_URL=postgres:///tome_test");
  fs.writeFileSync(KEYFILE, JSON.stringify(Object.fromEntries(Object.entries({ userB, agentB, whale, whaleAgent, authorA }).map(([n, k]) => [n, [...k.secretKey]]))), { mode: 0o600 });
  expect((await c.config()).attestor).toBe(attestor().publicKey.toBase58());
  // the attestor pays the fees of its own settles and the rent of each epoch account
  if ((await bal(attestor().publicKey)) < 0.03 * SOL) await fund(attestor().publicKey, 0.05);
  await fund(userB.publicKey, 1.3); await fund(agentB.publicKey, 0.03);
  await fund(whale.publicKey, 2.6); await fund(whaleAgent.publicKey, 0.03);
  await fund(authorA.publicKey, 0.01);

  payerId = (await one<{ id: string }>("insert into users (username, sol_address) values ($1,$2) returning id", [`royB_${tag}`, userB.publicKey.toBase58()]))!.id;
  authorId = (await one<{ id: string }>("insert into users (username, sol_login, sol_address) values ($1,$2,$2) returning id", [`royA_${tag}`, authorA.publicKey.toBase58()]))!.id;
  const mk = async (title: string) => (await one<{ id: string }>(
    "insert into ideas (author_id, visibility, body, content_hash, title, status, created_at) values ($1,'public',$2,$3,$4,'scored', now() - interval '10 days') returning id",
    [authorId, JSON.stringify({ thesis: title }), `${title}-${tag}`, title]))!.id;
  for (let i = 0; i < 3; i++) {
    await q(`insert into paper_trades (idea_id, market, side, entry_px, entry_at, horizon_at, bench_market, bench_entry, daily_vol_pct, exit_px, exit_at, exit_reason, ret_pct, excess_pct, p, brier)
             values ($1,'BTC','long',1,now() - interval '9 days',now() - interval '2 days','none',0,2,1,now() - interval '2 days','horizon',0,0,50,0.25)`, [await mk(`est-${i}`)]);
  }
  ideaId = await mk("the cited idea");
  accountId = (await one<{ id: string }>(
    "insert into accounts (user_id, venue, network, address, agent_address, mandate, mandate_id, mandate_opened_at) values ($1,'solana','devnet',$2,$3,$4,$5,now()) returning id",
    [payerId, userB.publicKey.toBase58(), agentB.publicKey.toBase58(), MB.toBase58(), idB.toString()]))!.id;
  strategyId = (await one<{ id: string }>("insert into strategies (user_id, draft, mode, status) values ($1,$2,'live','done') returning id",
    [payerId, JSON.stringify({ name: "royalty e2e", citedIdeas: [{ ideaId, w: 0.6 }] })]))!.id;
});

afterAll(async () => {
  if (!RUN) return;
  // put the challenge window back no matter what, then return every leftover lamport to the deployer
  await c.send([await setChallenge(600)], [deployer]).catch(() => {});
  for (const [user, m] of [[userB, MB], [whale, MW]] as const) {
    const st = await c.mandate(m).catch(() => null);
    if (st && st.equity > 0n) await c.send([await c.withdrawSolIx(user.publicKey, m, st.equity)], [user]).catch(() => {});
  }
  // A wallet must end at exactly zero (or stay above the rent minimum), so this is a plain transfer whose
  // fee is exactly 5000 lamports, sending everything else.
  let left = 0;
  for (const k of [userB, agentB, whale, whaleAgent, authorA]) {
    const b = await bal(k.publicKey).catch(() => 0);
    if (b > 5_000) {
      const t = new Transaction().add(SystemProgram.transfer({ fromPubkey: k.publicKey, toPubkey: deployer.publicKey, lamports: b - 5_000 }));
      await sendAndConfirmTransaction(c.conn, t, [k]).catch((e) => console.log(`sweep failed: ${(e as Error).message}`));
    }
    left += await bal(k.publicKey).catch(() => b);
  }
  // the throwaway keys are only deleted once nothing worth recovering is left in them
  if (left < 0.01 * SOL) fs.rmSync(KEYFILE, { force: true });
  else console.log(`leftover lamports ${left}; keys kept at ${KEYFILE}`);
  await db().end();
});

let gain = 0n;
test("B's vault trades to a profit on the test pool", async () => {
  const feeTo = new PublicKey(DEVNET.treasury);
  await c.send([await c.openIx({ user: userB.publicKey, mandateId: idB, agent: agentB.publicKey, feeTo, limits: limits(2), terms: { perfFeeBps: 1000, royaltyBps: 1000, settleIntervalSecs: 0 }, deposit: BigInt(1.2 * SOL) }), await c.addMintIx(userB.publicKey, MB, MINT)], [userB]);
  // the whale's vault has no royalty rate; its only job is to move the pool price up between B's buy and sell
  await c.send([await c.openIx({ user: whale.publicKey, mandateId: idW, agent: whaleAgent.publicKey, feeTo, limits: limits(4), terms: { perfFeeBps: 0, royaltyBps: 0, settleIntervalSecs: 0 }, deposit: BigInt(2.5 * SOL) }), await c.addMintIx(whale.publicKey, MW, MINT)], [whale]);
  await c.send([await c.swapTestammIx({ agent: agentB.publicKey, mandate: MB, mint: MINT, side: 0, amountIn: BigInt(0.5 * SOL), minOut: 1n })], [agentB]);
  await c.send([await c.swapTestammIx({ agent: whaleAgent.publicKey, mandate: MW, mint: MINT, side: 0, amountIn: BigInt(2 * SOL), minOut: 1n })], [whaleAgent]);
  await c.send([await c.swapTestammIx({ agent: agentB.publicKey, mandate: MB, mint: MINT, side: 1, amountIn: await c.vaultTokens(MB, MINT), minOut: 1n })], [agentB]);
  await c.send([await c.swapTestammIx({ agent: whaleAgent.publicKey, mandate: MW, mint: MINT, side: 1, amountIn: await c.vaultTokens(MW, MINT), minOut: 1n })], [whaleAgent]);
  const m = (await c.mandate(MB))!;
  gain = m.equity - m.deposited;
  expect(gain > BigInt(0.05 * SOL)).toBe(true);
});

test("only the attestor can settle a vault that owes royalties (the upgraded program, on chain)", async () => {
  const m = (await c.mandate(MB))!;
  const cfg = await c.config();
  const ix = await c.settleIx({ mandate: MB, feeTo: new PublicKey(m.feeTo), buybackVault: new PublicKey(cfg.buybackVault), attributedBps: 0 });
  await expect(c.send([ix], [userB])).rejects.toThrow(/Unauthorized|not allowed|0x/i);
  expect((await c.mandate(MB))!.lastSettle).toBe(0);
});

let royalty = 0n;
test("the royalty pass settles with the attested share and records what the chain moved", async () => {
  // the closed position the executor would have recorded for B's round trip
  await q(`insert into positions (strategy_id, account_id, mode, venue, market, side, entry_px, size, opened_at, closed_at, exit_px, pnl_usd)
           values ($1,$2,'live','solana',$3,'long',1,1, now() - interval '5 minutes', now(), 1.2, 12)`, [strategyId, accountId, MINT.toBase58()]);
  const pool0 = await c.royaltyPool();
  const [r] = await accrueOnce(createBill, (s) => console.log(s), [accountId]);
  expect(r, "accrual").toBeTruthy();
  expect(r!.attributed).toBeCloseTo(0.6, 9);
  royalty = BigInt(r!.royalty);
  // program: royalty = gain x royalty_bps (1000) x attributed_bps (6000) / 1e8
  expect(royalty).toBe((gain * 1000n * 6000n) / 100_000_000n);
  const m = (await c.mandate(MB))!;
  expect(m.feesRoyalty).toBe(royalty);
  expect((await c.royaltyPool()).totalIn - pool0.totalIn).toBe(royalty);
  const rows = await q<any>("select payee_user, idea_id, amount, status, asset from royalties where accrual_id = $1", [r!.accrualId]);
  expect(rows).toEqual([{ payee_user: authorId, idea_id: ideaId, amount: royalty.toString(), status: "owed", asset: "SOL" }]);
  expect((await one<any>("select settle_tx from royalty_accruals where id = $1", [r!.accrualId])).settle_tx).toMatch(/^[1-9A-HJ-NP-Za-km-z]{60,}$/);
  // nothing left to do for these positions
  expect(await accrueOnce(createBill, undefined, [accountId])).toEqual([]);
});

test("an epoch is posted and, after the challenge window, the author claims real lamports", async () => {
  await c.send([await setChallenge(5)], [deployer]);
  let e;
  try { e = await postEpochOnce({ force: true }); } finally { await c.send([await setChallenge(600)], [deployer]); }
  expect(e).toBeTruthy();
  const leaf = await one<any>("select epoch_id, index, amount_lamports, proof from royalty_leaves where payee_user = $1", [authorId]);
  expect(BigInt(leaf.amount_lamports)).toBe(royalty);
  expect(Number(leaf.epoch_id)).toBe(e!.epochId);
  expect((await one<any>("select status from royalties where payee_user = $1 and asset = 'SOL'", [authorId])).status).toBe("allocated");
  await expect(claimTx(payerId, e!.epochId, leaf.index)).rejects.toThrow(/no such royalty/);
  const s = await royaltySummary(authorId);
  expect(s.claimable[0]).toMatchObject({ epoch_id: String(e!.epochId), amount_lamports: royalty.toString() });

  // inside the window the claim is refused; then it opens
  const onChain = (await c.epoch(BigInt(e!.epochId)))!;
  if (Date.now() / 1000 < onChain.claimAfterTs) await expect(claimTx(authorId, e!.epochId, leaf.index)).rejects.toThrow(/can be claimed after/);
  while (Date.now() / 1000 < onChain.claimAfterTs + 3) await sleep(1000);
  const built = await claimTx(authorId, e!.epochId, leaf.index);
  const tx = Transaction.from(Buffer.from(built.tx, "base64"));
  tx.partialSign(authorA);
  const before = await bal(authorA.publicKey), claimed0 = (await c.royaltyPool()).totalClaimed;
  await c.submitSigned(tx.serialize().toString("base64"));
  const after = await bal(authorA.publicKey);
  expect((await c.royaltyPool()).totalClaimed - claimed0).toBe(royalty);
  // the author received the royalty, less the network fee and the small claim receipt they paid for
  expect(after - before).toBeGreaterThan(Number(royalty) - 0.003 * SOL);
  expect(after).toBeGreaterThan(before);
  expect(await reconcileClaims()).toBeGreaterThanOrEqual(1);
  expect((await one<any>("select status from royalties where payee_user = $1 and asset = 'SOL'", [authorId])).status).toBe("claimed");
  await expect(claimTx(authorId, e!.epochId, leaf.index)).rejects.toThrow(/already claimed/);
});
