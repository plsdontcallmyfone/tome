// Jupiter provider on recorded real answers (fixtures saved from keyless GETs on 2026-11-29):
//   build-sol-tslax.json  /swap/v2/build SOL -> TSLAx, 0.02 SOL, taker = Jupiter's docs example wallet
//   build-tslax-sol.json  /swap/v2/build TSLAx -> SOL
//   tokens-stocks.json    /tokens/v2/search for TSLAx, OPENAI, SOL, USDC by mint
//   tokens-bad.json       a fake "TSLAx Tesla xStock" (VPaSTF...) and a fake USDT with a live mint authority (HBiHPH...)
//   tokens-search-tslax.json  /tokens/v2/search?query=TSLAx (one verified token and nineteen look-alikes)
//   price.json            /price/v3 for SOL, TSLAx, USDC
// No network: everything here is parsing, checking, compiling and signing.
import { test, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { Keypair, PublicKey, VersionedTransaction } from "@solana/web3.js";
import { ed25519 } from "@noble/curves/ed25519";
import { signSolanaTxBytes } from "../../vault/src/solana.ts"; // the device signer, as the vault runs it
import { pickBest, type Route } from "../src/index.ts";
import {
  QUOTE_TAKER, SOL_MINT, ataOf, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, checkSignedV0, checkSwapIxs, compileSwap, parseBuild, routeOf, rugChecks, searchTokens,
  suggestedCuPrice, type JupBuild, type JupToken, type SafetyThresholds,
} from "../src/jupiter.ts";

const fx = (n: string) => JSON.parse(readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8"));
const buy = () => parseBuild(fx("build-sol-tslax.json"));
const sell = () => parseBuild(fx("build-tslax-sol.json"));
const TSLAX = "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB";
const OPENAI = "PreweJYECqtQwBtpxHL171nL2K6umo692gTm7Q3rpgF";
const NOW = Date.parse("2026-11-29T22:00:00Z");
const th: SafetyThresholds = { minLiquidityUsd: 50000, minOrganicScore: 30, maxTopHoldersPct: 50, maxBuysPerSell1h: 10, minAgeHours: 24, refuseSus: true, stockTags: ["xstocks", "prestocks"] };

/** The same route for another wallet: the taker and every associated token account of the taker are swapped. */
function rekey(b: JupBuild, to: string): JupBuild {
  const from = QUOTE_TAKER;
  const map = new Map<string, string>([[from, to]]);
  const mints = new Set<string>();
  for (const ix of [...b.setupInstructions, b.swapInstruction, ...(b.cleanupInstruction ? [b.cleanupInstruction] : [])]) for (const a of ix.accounts) mints.add(a.pubkey);
  for (const m of mints) {
    try { new PublicKey(m); } catch { continue; }
    for (const p of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) map.set(ataOf(from, m, p), ataOf(to, m, p));
  }
  const sw = (ix: any) => ix && { ...ix, accounts: ix.accounts.map((a: any) => ({ ...a, pubkey: map.get(a.pubkey) ?? a.pubkey })) };
  return { ...b, setupInstructions: b.setupInstructions.map(sw), swapInstruction: sw(b.swapInstruction), cleanupInstruction: sw(b.cleanupInstruction), otherInstructions: b.otherInstructions.map(sw) };
}

test("a /build answer parses into a route: amounts, minimum after slippage, price impact, hops", () => {
  const r = routeOf(buy());
  expect(r).toMatchObject({ provider: "jupiter", inputToken: SOL_MINT, outputToken: TSLAX, amountIn: "20000000", amountOut: "351657", minOut: "348141", netOut: "351657" });
  expect(r.hops).toEqual(["Whirlpool", "Meteora DLMM", "Whirlpool"]);
  expect(r.priceImpact).toBeGreaterThan(0);
  expect(r.priceImpact).toBeLessThan(0.01);
  const s = routeOf(sell());
  expect(s).toMatchObject({ inputToken: TSLAX, outputToken: SOL_MINT, amountIn: "350000" });
  expect(Number(s.amountOut)).toBeGreaterThan(0);
});

test("pickBest takes the highest net output, ties to the lower price impact", () => {
  const base = routeOf(buy());
  const a: Route = { ...base, provider: "a", netOut: "100", priceImpact: 0.01 };
  const b: Route = { ...base, provider: "b", netOut: "120", priceImpact: 0.05 };
  const c: Route = { ...base, provider: "c", netOut: "120", priceImpact: 0.02 };
  expect(pickBest([a, b, c])!.provider).toBe("c");
  expect(pickBest([])).toBeNull();
});

test("parseBuild refuses an answer without a swap instruction, a blockhash, or whole amounts", () => {
  const j = fx("build-sol-tslax.json");
  expect(() => parseBuild({ ...j, swapInstruction: undefined })).toThrow(/swap instruction/);
  expect(() => parseBuild({ ...j, blockhashWithMetadata: { blockhash: [1, 2], lastValidBlockHeight: 1 } })).toThrow(/blockhash/);
  expect(() => parseBuild({ ...j, outAmount: "1.5" })).toThrow(/whole amounts/);
  expect(() => parseBuild({ ...j, transactionVersion: 1 })).toThrow(/v0/);
});

test("the recorded routes pass the swap checks for their taker, and fail for anyone else", () => {
  expect(() => checkSwapIxs(buy(), QUOTE_TAKER)).not.toThrow();
  expect(() => checkSwapIxs(sell(), QUOTE_TAKER)).not.toThrow();
  expect(() => checkSwapIxs(buy(), Keypair.generate().publicKey.toBase58())).toThrow(/sign|someone else|taker/);
});

test("a route that sends SOL elsewhere, adds a program, adds a signer or pays someone else is refused", () => {
  const thief = Keypair.generate().publicKey.toBase58();
  const b = buy();
  const transfer = b.setupInstructions.find((i) => i.programId === "11111111111111111111111111111111")!;
  const stolen = { ...b, setupInstructions: b.setupInstructions.map((i) => (i === transfer ? { ...i, accounts: [i.accounts[0]!, { ...i.accounts[1]!, pubkey: thief }] } : i)) };
  expect(() => checkSwapIxs(stolen, QUOTE_TAKER)).toThrow(/SOL sent somewhere/);
  const extra = { ...b, otherInstructions: [{ programId: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", accounts: [], data: "" }] };
  expect(() => checkSwapIxs(extra, QUOTE_TAKER)).toThrow(/does not relay/);
  const signer = { ...b, swapInstruction: { ...b.swapInstruction, accounts: [...b.swapInstruction.accounts, { pubkey: thief, isSigner: true, isWritable: false }] } };
  expect(() => checkSwapIxs(signer, QUOTE_TAKER)).toThrow(/asks .* to sign/);
  const dest = ataOf(thief, TSLAX, TOKEN_2022_PROGRAM);
  const payout = { ...b, swapInstruction: { ...b.swapInstruction, accounts: b.swapInstruction.accounts.map((a, i) => (i === 2 ? { ...a, pubkey: dest } : a)) } };
  expect(() => checkSwapIxs(payout, QUOTE_TAKER)).toThrow(/taker's own token account/);
  const tip = { ...b, tipInstruction: transfer };
  expect(() => checkSwapIxs(tip, QUOTE_TAKER)).toThrow(/tip/);
});

test("compileSwap builds the v0 message: fee payer, Jupiter's blockhash, tome's compute limit, clamped price, lookup tables", () => {
  const b = buy();
  const c = compileSwap(b, QUOTE_TAKER, { cuLimit: 300_000, maxCuPrice: 1000 });
  expect(c.message[0]).toBe(0x80); // v0
  const tx = VersionedTransaction.deserialize(Buffer.from(c.txBase64, "base64"));
  expect(Buffer.from(tx.message.serialize()).equals(Buffer.from(c.message))).toBe(true);
  expect(tx.signatures).toHaveLength(1);
  expect(tx.signatures[0]!.every((x) => x === 0)).toBe(true);
  expect(tx.message.staticAccountKeys[0]!.toBase58()).toBe(QUOTE_TAKER);
  expect(tx.message.header.numRequiredSignatures).toBe(1);
  expect(tx.message.recentBlockhash).toBe(new PublicKey(Uint8Array.from(b.blockhashWithMetadata.blockhash)).toBase58());
  expect(c.lastValidBlockHeight).toBe(b.blockhashWithMetadata.lastValidBlockHeight);
  expect(tx.message.addressTableLookups.length).toBeGreaterThan(0);
  expect(Buffer.from(c.txBase64, "base64").length).toBeLessThanOrEqual(1232);
  // compute budget first: limit 300000, price min(Jupiter's, 1000)
  const ixs = tx.message.compiledInstructions;
  const prog = (i: number) => tx.message.staticAccountKeys[ixs[i]!.programIdIndex]!.toBase58();
  expect(prog(0)).toBe("ComputeBudget111111111111111111111111111111");
  expect(Buffer.from(ixs[0]!.data).readUInt32LE(1)).toBe(300_000);
  expect(suggestedCuPrice(b)).toBeGreaterThan(1000n);
  expect(c.cuPrice).toBe(1000n);
  expect(Buffer.from(ixs[1]!.data).readBigUInt64LE(1)).toBe(1000n);
  // then every Jupiter instruction, in order, with nothing added and no tip
  expect(ixs.length).toBe(2 + b.setupInstructions.length + 1 + (b.cleanupInstruction ? 1 : 0) + b.otherInstructions.length);
});

test("a device signature over the exact message is accepted; a tampered message, a wrong key or no signature is refused", () => {
  const device = Keypair.generate();
  const who = device.publicKey.toBase58();
  const c = compileSwap(rekey(buy(), who), who, { cuLimit: 400_000, maxCuPrice: 200_000 });
  // the vault's signer (packages/vault), as the device runs it
  const signed = signSolanaTxBytes(Buffer.from(c.txBase64, "base64"), device.secretKey)!;
  expect(signed).not.toBeNull();
  const relay = checkSignedV0(Buffer.from(signed).toString("base64"), c.txBase64, who);
  expect(Buffer.from(relay).equals(Buffer.from(signed))).toBe(true);

  // tampered: one byte of the message changed (the blockhash), then signed by the right key
  const t = Buffer.from(c.txBase64, "base64");
  t[t.length - 40] = t[t.length - 40]! ^ 1;
  const tamperedSigned = signSolanaTxBytes(t, device.secretKey)!;
  expect(() => checkSignedV0(Buffer.from(tamperedSigned).toString("base64"), c.txBase64, who)).toThrow(/not the one tome prepared/);

  // wrong key: another key's valid signature over the exact message, in the slot
  const other = Keypair.generate();
  const vt = VersionedTransaction.deserialize(Buffer.from(c.txBase64, "base64"));
  vt.signatures[0] = ed25519.sign(c.message, other.secretKey.subarray(0, 32));
  expect(() => checkSignedV0(Buffer.from(vt.serialize()).toString("base64"), c.txBase64, who)).toThrow(/does not verify/);

  // unsigned, and signed for a different registered key
  expect(() => checkSignedV0(c.txBase64, c.txBase64, who)).toThrow(/does not verify/);
  expect(() => checkSignedV0(Buffer.from(signed).toString("base64"), c.txBase64, other.publicKey.toBase58())).toThrow(/registered key/);
  expect(() => checkSignedV0("bm90IGEgdHg=", c.txBase64, who)).toThrow(/not a Solana transaction/);
});

test("rug checks: tokenized stocks pass (authorities and top holders skipped), SOL passes", () => {
  const list: JupToken[] = fx("tokens-stocks.json");
  const by = (m: string) => list.find((t) => t.id === m)!;
  const tsla = rugChecks(by(TSLAX), TSLAX, th, NOW);
  expect(tsla.ok).toBe(true);
  expect(tsla.stock).toBe(true);
  expect(tsla.refusal).toBeNull();
  expect(tsla.checks.find((c) => c.id === "mint_authority")).toMatchObject({ value: false, pass: true, note: expect.stringMatching(/tokenized stock/) });
  expect(tsla.checks.find((c) => c.id === "top_holders")).toMatchObject({ pass: true });
  expect(tsla.checks.map((c) => c.id)).toEqual(["mint_authority", "freeze_authority", "liquidity", "organic_score", "top_holders", "buys_per_sell", "age", "not_suspicious"]);
  const oai = rugChecks(by(OPENAI), OPENAI, th, NOW);
  expect(oai).toMatchObject({ ok: true, stock: true });
  const sol = rugChecks(by(SOL_MINT), SOL_MINT, th, NOW);
  expect(sol).toMatchObject({ ok: true, stock: false });
});

test("rug checks: a fake look-alike stock and a mint with a live authority fail with a plain sentence", () => {
  const bad: JupToken[] = fx("tokens-bad.json");
  const fake = bad.find((t) => t.id.startsWith("VPaSTF"))!;
  expect(fake.symbol).toBe("TSLAx");
  const f = rugChecks(fake, fake.id, th, NOW);
  expect(f.ok).toBe(false);
  expect(f.stock).toBe(false);
  expect(f.checks.find((c) => c.id === "not_suspicious")!.pass).toBe(false);
  expect(f.refusal).toMatch(/^tome will not buy TSLAx \(VPaS\.\.\..*\): .*Jupiter flags it as suspicious/);
  const usdt = bad.find((t) => t.id.startsWith("HBiHPH"))!;
  const u = rugChecks(usdt, usdt.id, th, NOW);
  expect(u.ok).toBe(false);
  expect(u.checks.find((c) => c.id === "mint_authority")!.pass).toBe(false);
  expect(u.refusal).toMatch(/someone can still mint more of it/);
  expect(u.refusal).toMatch(/liquidity is \$\d+, under the \$50000 minimum/);
  // a stock tag on an unverified token earns nothing
  const list: JupToken[] = fx("tokens-stocks.json");
  const unverified = { ...list.find((t) => t.id === TSLAX)!, isVerified: false };
  const n = rugChecks(unverified, TSLAX, th, NOW);
  expect(n.stock).toBe(false);
  expect(n.checks.find((c) => c.id === "mint_authority")!.pass).toBe(false);
  // nothing known
  expect(rugChecks(null, TSLAX, th, NOW)).toMatchObject({ ok: false, refusal: expect.stringMatching(/no data/) });
  // buys and no sells
  const honeypot = { ...list.find((t) => t.id === SOL_MINT)!, stats1h: { numBuys: 40, numSells: 0 } };
  expect(rugChecks(honeypot, SOL_MINT, th, NOW).refusal).toMatch(/buys and no sells/);
});

test("searchTokens: text returns only verified tokens, a mint list returns what was asked", async () => {
  const look: JupToken[] = fx("tokens-search-tslax.json");
  const f = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify(look), { status: 200 }));
  try {
    process.env.JUPITER_API_KEY = "test-not-a-key"; // skips the keyless spacing in this test
    const text = await searchTokens("TSLAx");
    expect(look.length).toBeGreaterThan(5);
    expect(text.map((t) => t.id)).toEqual([TSLAX]);
    const url = String(f.mock.calls[0]![0]);
    expect(url).toContain("/tokens/v2/search?query=TSLAx");
    const byMint = await searchTokens(look.map((t) => t.id).slice(0, 3).join(","));
    expect(byMint.length).toBe(look.length);
  } finally {
    delete process.env.JUPITER_API_KEY;
    f.mockRestore();
  }
});
