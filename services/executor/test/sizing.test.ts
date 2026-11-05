import { test, expect } from "vitest";
import { exitHit, exitPrices, iocPrice, perpOrderSize, pnlUsd } from "../src/sizing.ts";
import { seal, unseal, newEvmAgent } from "../src/keys.ts";
import { privateKeyToAddress } from "@tome/hl";

test("size is notional over price, rounded to szDecimals", () => {
  expect(perpOrderSize(50, 3, 2500, 4)).toBe(0.06);
  expect(() => perpOrderSize(1, 1, 100_000, 2)).toThrow();
});

test("IOC crosses the book in the trade's direction", () => {
  expect(iocPrice(2500, true, 4)).toBeGreaterThan(2500);
  expect(iocPrice(2500, false, 4)).toBeLessThan(2500);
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
