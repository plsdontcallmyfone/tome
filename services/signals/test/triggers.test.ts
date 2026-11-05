import { test, expect } from "vitest";
import { StrategyDraft } from "@tome/core";
import { evaluate, triggerMet } from "../src/triggers.ts";

const draft = StrategyDraft.parse({
  name: "x", thesis: "x",
  signals: [{ id: "f", kind: "funding", label: "f", params: { market: "ETH" } }, { id: "p", kind: "price", label: "p", params: { market: "ETH" } }],
  triggers: [{ id: "t1", signal: "f", op: "lt", value: 0, label: "neg" }, { id: "t2", signal: "p", op: "crosses_above", value: 2600, label: "breaks" }],
  actions: [{ id: "a", venue: "hyperliquid", kind: "open", market: "ETH", side: "long", size: { usd: 10 }, label: "l" }],
  limits: { budgetUsd: 10, maxPerTradeUsd: 10, maxLeverage: 3 },
});
const r = (value: number) => ({ ok: true as const, value, unit: "", at: 0, source: "t" });

test("fires only when every trigger is met", () => {
  expect(evaluate(draft, { f: r(-0.001), p: r(2610) }, { values: { f: 0, p: 2590 }, at: 0 }).fired).toBe(true);
  expect(evaluate(draft, { f: r(0.001), p: r(2610) }, { values: { f: 0, p: 2590 }, at: 0 }).fired).toBe(false);
});

test("crosses need a previous value and must actually cross", () => {
  expect(evaluate(draft, { f: r(-1), p: r(2610) }, null).fired).toBe(false);
  expect(evaluate(draft, { f: r(-1), p: r(2610) }, { values: { p: 2605 }, at: 0 }).fired).toBe(false);
});

test("a missing reading never fires", () => {
  const e = evaluate(draft, { f: { ok: false, reason: "down" }, p: r(2610) }, { values: { p: 2500 }, at: 0 });
  expect(e.fired).toBe(false);
  expect(e.missing.f).toBe("down");
});

test("change_pct uses history and is unknown without it", () => {
  const t = { id: "c", signal: "p", op: "change_pct_lte" as const, value: -5, windowSecs: 86400, label: "down 5%" };
  expect(triggerMet(t, 95, undefined, { valueAt: () => 100 })).toBe(true);
  expect(triggerMet(t, 96, undefined, { valueAt: () => 100 })).toBe(false);
  expect(triggerMet(t, 95, undefined, { valueAt: () => null })).toBe(null);
});
