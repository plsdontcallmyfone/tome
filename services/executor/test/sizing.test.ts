import { test, expect } from "vitest";
import { exitHit, exitPrices, iocPrice, perpOrderSize, pnlUsd } from "../src/sizing.ts";
import { seal, unseal, newEvmAgent } from "../src/keys.ts";
import { privateKeyToAddress } from "@tome/hl";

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

test("agent keys seal and unseal, and the address matches the key", () => {
  const k = newEvmAgent();
  expect(privateKeyToAddress(k.privateKey).toLowerCase()).toBe(k.address);
  const s = seal(k.privateKey);
  expect(s.toString("utf8")).not.toContain(k.privateKey.slice(4));
  expect(unseal(s)).toBe(k.privateKey);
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

import { newSolAgent, solAgentFromSealed } from "../src/keys.ts";

test("a Solana trading key survives sealing", () => {
  const a = newSolAgent();
  expect(solAgentFromSealed(seal(a.secretKey)).publicKey.toBase58()).toBe(a.address);
  expect(newSolAgent().address).not.toBe(a.address);
});
