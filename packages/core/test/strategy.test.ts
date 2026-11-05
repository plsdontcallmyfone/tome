import { test, expect } from "vitest";
import { StrategyDraft } from "../src/strategy";

const ok = {
  name: "ETH funding flip",
  thesis: "long ETH 3x if funding turns negative",
  signals: [{ id: "s1", kind: "funding", label: "ETH funding, per hour", params: { market: "ETH" } }],
  triggers: [{ id: "t1", signal: "s1", op: "lt", value: 0, label: "Funding below 0%" }],
  actions: [{ id: "a1", venue: "hyperliquid", kind: "open", market: "ETH", side: "long", size: { usd: 50 }, leverage: 3, stopPct: 15, label: "Long ETH 3x with $50" }],
  limits: { budgetUsd: 50, maxPerTradeUsd: 50, maxLeverage: 5 },
};

test("valid draft parses with defaults", () => {
  const s = StrategyDraft.parse(ok);
  expect(s.checkEverySecs).toBe(30);
  expect(s.limits.maxRuns).toBe(1);
});

test("rejects a trigger on an unknown signal", () => {
  expect(StrategyDraft.safeParse({ ...ok, triggers: [{ ...ok.triggers[0], signal: "nope" }] }).success).toBe(false);
});

test("rejects leverage above the limit and size above the per-trade cap", () => {
  expect(StrategyDraft.safeParse({ ...ok, actions: [{ ...ok.actions[0], leverage: 10 }] }).success).toBe(false);
  expect(StrategyDraft.safeParse({ ...ok, actions: [{ ...ok.actions[0], size: { usd: 500 } }] }).success).toBe(false);
});

test("rejects a perp open without a side", () => {
  const { side, ...noSide } = ok.actions[0]!;
  expect(StrategyDraft.safeParse({ ...ok, actions: [noSide] }).success).toBe(false);
});
