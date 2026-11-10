import { test, expect } from "vitest";
import { exitHit, exitPrices, iocPrice, perpOrderSize, pnlUsd } from "../src/sizing.ts";
import { hasKeyMaterial } from "../src/keys.ts";

test("size is notional over price, rounded to szDecimals", () => {
  expect(perpOrderSize(50, 3, 2500, 4)).toBe(0.06);
  expect(() => perpOrderSize(1, 1, 100_000, 2)).toThrow();
});

test("IOC crosses the book in the trade's direction", () => {
  expect(iocPrice(2500, true, 4, 100)).toBeGreaterThan(2500);
  expect(iocPrice(2500, false, 4, 100)).toBeLessThan(2500);
});

test("stop and target are measured on the position, so price moves by pct / leverage", () => {
  const { stop, target } = exitPrices(100, "long", 10, 20, 50);
  expect(stop).toBeCloseTo(98);
  expect(target).toBeCloseTo(105);
  const s = exitPrices(100, "short", 2, 10, 20);
  expect(s.stop).toBeCloseTo(105);
  expect(s.target).toBeCloseTo(90);
});

test("exit detection and pnl", () => {
  expect(exitHit("long", 97.9, 98, 105)).toBe("stop");
  expect(exitHit("long", 105.1, 98, 105)).toBe("target");
  expect(exitHit("short", 106, 105, 90)).toBe("stop");
  expect(exitHit("long", 100, 98, 105)).toBe(null);
  expect(pnlUsd("short", 100, 90, 2)).toBe(20);
});

test("anything that is, or is named like, a private key is recognised, whatever field it sits in", () => {
  const hex = "ab".repeat(32);
  // an EVM key, with and without 0x, in any field and at any depth
  expect(hasKeyMaterial({ address: `0x${hex}` })).toBe(true);
  expect(hasKeyMaterial({ label: hex })).toBe(true);
  expect(hasKeyMaterial({ a: { b: [{ c: ` 0x${hex} ` }] } })).toBe(true);
  // a Solana secret key: base58 of 64 bytes (87 or 88 characters), or the byte list a key file holds
  expect(hasKeyMaterial({ note: "5".repeat(88) })).toBe(true);
  expect(hasKeyMaterial({ note: "5".repeat(87) })).toBe(true);
  expect(hasKeyMaterial({ bytes: Array.from({ length: 64 }, (_, i) => i) })).toBe(true);
  expect(hasKeyMaterial({ text: JSON.stringify(Array.from({ length: 64 }, (_, i) => i)) })).toBe(true);
  // a field named like a secret, even when its value looks harmless
  for (const k of ["secret", "privateKey", "key", "private_key", "secretKey", "mnemonic", "seed"]) expect(hasKeyMaterial({ [k]: "x" }), k).toBe(true);
  // public data passes: addresses, a 65-byte EVM signature, a base64 ed25519 signature, labels
  expect(hasKeyMaterial({
    kind: "evm_pk", label: "Main testnet account", network: "hyperliquid:testnet", address: "0x" + "ab".repeat(20), location: "extension",
    proof: "0x" + "cd".repeat(65), challenge: "tome: register this key as a signer\n\nChallenge: " + "ef".repeat(16),
  })).toBe(false);
  expect(hasKeyMaterial({ kind: "sol_pk", address: "DrDrT1s5PyRH7B1nufcotvZac9LgLXCGJgJRFcryhtBG", proof: Buffer.alloc(64, 7).toString("base64") })).toBe(false);
  expect(hasKeyMaterial({ enabled: true })).toBe(false);
  expect(hasKeyMaterial(null)).toBe(false);
});

import { lamportsForUsd, tokenUsdFromFill, usdOf } from "../src/sizing.ts";

test("Solana sizing: lamports for a USD amount, and USD per token from a fill", () => {
  expect(lamportsForUsd(15, 150)).toBe(100_000_000n); // $15 at $150 per SOL = 0.1 SOL
  expect(() => lamportsForUsd(15, 0)).toThrow(/no SOL price/);
  expect(() => lamportsForUsd(0, 150)).toThrow(/too small/);
  // 0.1 SOL bought 2,000 tokens (6 decimals): 0.00005 SOL each, $0.0075 at $150
  const f = tokenUsdFromFill(100_000_000n, 2_000_000_000n, 6, 150);
  expect(f.tokens).toBe(2000);
  expect(f.solPerToken).toBeCloseTo(0.00005, 12);
  expect(f.usd).toBeCloseTo(0.0075, 10);
  expect(() => tokenUsdFromFill(1n, 0n, 6, 150)).toThrow(/no tokens/);
});

test("usdOf enforces the per-trade limit for both size kinds", () => {
  const limits = { budgetUsd: 100, maxPerTradeUsd: 20, maxLeverage: 1, maxRuns: 1 } as any;
  expect(usdOf({ size: { usd: 10 } } as any, limits)).toBe(10);
  expect(usdOf({ size: { pctOfBudget: 20 } } as any, limits)).toBe(20);
  expect(() => usdOf({ size: { usd: 21 } } as any, limits)).toThrow(/per-trade limit/);
});
