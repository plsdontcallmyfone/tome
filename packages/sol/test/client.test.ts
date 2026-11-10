// Offline checks: addresses derived here equal the deployed devnet addresses, limits encode as the
// program expects, and the quote math equals the test pool's integer formula.
import { test, expect } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { NATIVE_MINT } from "@solana/spl-token";
import {
  DEVNET, MANDATE_PROGRAM, TESTAMM_PROGRAM, configPda, royaltyPoolPda, testammPoolPda, ataOf, mandatePda, vaultPda,
  encodeLimits, checkLimits, limitsAllow, cpOut, minOut, MandateClient, programError, type Limits,
} from "../src/index.ts";

const MINT = new PublicKey(DEVNET.testMint);
const limits: Limits = { venues: 1, anyMint: false, mints: [DEVNET.testMint], maxInPerTrade: 500_000_000n, windowCap: 5_000_000_000n, windowSecs: 3600, maxTradesPerWindow: 20, expiryTs: 0, paused: false };

test("derived addresses equal the deployed devnet ones", () => {
  expect(MANDATE_PROGRAM.toBase58()).toBe(DEVNET.mandate);
  expect(TESTAMM_PROGRAM.toBase58()).toBe(DEVNET.testamm);
  expect(configPda().toBase58()).toBe(DEVNET.config);
  expect(royaltyPoolPda().toBase58()).toBe(DEVNET.royaltyPool);
  const pool = testammPoolPda(MINT);
  expect(pool.toBase58()).toBe(DEVNET.pool);
  expect(ataOf(pool, MINT).toBase58()).toBe(DEVNET.poolBase);
  expect(ataOf(pool, NATIVE_MINT).toBase58()).toBe(DEVNET.poolQuote);
});

test("mandate and vault addresses depend on the user and the id", () => {
  const u = new PublicKey(DEVNET.treasury);
  const a = mandatePda(u, 1n), b = mandatePda(u, 2n);
  expect(a.equals(b)).toBe(false);
  expect(vaultPda(a).equals(vaultPda(b))).toBe(false);
  expect(mandatePda(u, 1n).equals(a)).toBe(true);
});

test("limits encode with four mint slots and reject bad input", () => {
  const e = encodeLimits(limits);
  expect(e.nMints).toBe(1);
  expect(e.mints).toHaveLength(4);
  expect(e.mints[0]!.toBase58()).toBe(DEVNET.testMint);
  expect(e.mints[1]!.equals(PublicKey.default)).toBe(true);
  expect(e.maxInPerTrade.toString()).toBe("500000000");
  expect(() => checkLimits({ ...limits, mints: [] })).toThrow(/at least one token/);
  expect(() => checkLimits({ ...limits, windowSecs: 0 })).toThrow(/window/);
  expect(() => checkLimits({ ...limits, mints: [NATIVE_MINT.toBase58()] })).toThrow(/wrapped SOL/);
  expect(() => checkLimits({ ...limits, mints: Array(5).fill(DEVNET.testMint) })).toThrow(/at most 4/);
  expect(limitsAllow(limits, DEVNET.testMint)).toBe(true);
  expect(limitsAllow(limits, DEVNET.treasury)).toBe(false);
  expect(limitsAllow({ ...limits, anyMint: true }, NATIVE_MINT.toBase58())).toBe(false);
});

test("quote math is the pool's integer constant product", () => {
  // pool 1,000,000 tokens (6 decimals) : 10 SOL, buy with 0.2 SOL
  expect(cpOut(10_000_000_000n, 1_000_000_000_000n, 200_000_000n)).toBe((1_000_000_000_000n * 200_000_000n) / 10_200_000_000n);
  expect(cpOut(10n, 10n, 0n)).toBe(0n);
  expect(minOut(10_000n, 100)).toBe(9_900n);
  expect(minOut(1n, 5000)).toBe(1n);
});

test("instructions build offline with the right program, signer and accounts", async () => {
  const c = new MandateClient("http://127.0.0.1:1");
  const user = new PublicKey(DEVNET.treasury), agent = new PublicKey(DEVNET.attestor);
  const m = mandatePda(user, 7n);
  const open = await c.openIx({ user, mandateId: 7n, agent, feeTo: user, limits, terms: { perfFeeBps: 1000, royaltyBps: 1000, settleIntervalSecs: 0 }, deposit: 1_000_000_000n });
  expect(open.programId.equals(MANDATE_PROGRAM)).toBe(true);
  expect(open.keys[0]!.pubkey.equals(user) && open.keys[0]!.isSigner).toBe(true);
  expect(open.keys[2]!.pubkey.equals(m)).toBe(true);
  const swap = await c.swapTestammIx({ agent, mandate: m, mint: MINT, side: 0, amountIn: 1000n, minOut: 1n });
  expect(swap.keys[0]!.pubkey.equals(agent) && swap.keys[0]!.isSigner).toBe(true);
  // 12 named accounts, then the venue program and its 10 accounts; nothing else signs
  expect(swap.keys).toHaveLength(12 + 11);
  expect(swap.keys[12]!.pubkey.equals(TESTAMM_PROGRAM)).toBe(true);
  expect(swap.keys.filter((k) => k.isSigner)).toHaveLength(1);
  const wd = await c.withdrawSolIx(user, m, 5n);
  expect(wd.keys.filter((k) => k.isSigner).map((k) => k.pubkey.toBase58())).toEqual([user.toBase58()]);
});

test("program errors come back in plain words", () => {
  const e = { message: "failed", logs: ["Program log: AnchorError occurred. Error Code: Paused. Error Number: 6005. Error Message: Trading is paused."] };
  expect(programError(e)).toBe("Paused: Trading is paused");
  expect(programError(new Error("boom\nmore"))).toBe("boom");
});

// ---- docs/VAULT.md V2: a transaction signed on the user's device is relayed only if it is the prepared one
import { Keypair, SystemProgram, Transaction } from "@solana/web3.js";
import { checkSignedTx } from "../src/index.ts";

test("checkSignedTx accepts the prepared transaction signed by the registered key and refuses anything else", () => {
  const key = Keypair.generate(), other = Keypair.generate();
  const blockhash = Keypair.generate().publicKey.toBase58(); // any 32 bytes: nothing is sent here
  const build = (lamports: number, payer = key.publicKey) =>
    new Transaction({ feePayer: payer, blockhash, lastValidBlockHeight: 1 }).add(SystemProgram.transfer({ fromPubkey: payer, toPubkey: payer, lamports }));
  const b64 = (t: Transaction) => t.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
  const prepared = b64(build(1000));
  const me = key.publicKey.toBase58();

  const good = Transaction.from(Buffer.from(prepared, "base64"));
  good.sign(key);
  expect(checkSignedTx(b64(good), prepared, me).signatures[0]!.publicKey.toBase58()).toBe(me);

  // a different amount, signed properly by the right key: not the prepared message
  const tampered = build(2000);
  tampered.sign(key);
  expect(() => checkSignedTx(b64(tampered), prepared, me)).toThrow(/not the one tome prepared/);

  // the prepared message with one signature byte flipped
  const raw = Buffer.from(b64(good), "base64");
  raw[10] = raw[10]! ^ 0xff;
  expect(() => checkSignedTx(raw.toString("base64"), prepared, me)).toThrow(/does not verify/);

  // never signed
  expect(() => checkSignedTx(prepared, prepared, me)).toThrow(/does not verify/);

  // the same instructions paid and signed by another key
  const theirs = build(1000, other.publicKey);
  theirs.sign(other);
  expect(() => checkSignedTx(b64(theirs), prepared, me)).toThrow(/not the one tome prepared/);
  expect(() => checkSignedTx(b64(theirs), b64(build(1000, other.publicKey)), me)).toThrow(/registered key/);
  expect(() => checkSignedTx("AAAA", prepared, me)).toThrow(/not a Solana transaction/);
});
