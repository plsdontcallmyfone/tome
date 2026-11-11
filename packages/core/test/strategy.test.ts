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

// ---- branches (docs/WORKFLOW.md W6): an action may name the triggers it waits on

const two = {
  ...ok,
  signals: [...ok.signals, { id: "s2", kind: "price", label: "ETH price", params: { market: "ETH" } }],
  triggers: [...ok.triggers, { id: "t2", signal: "s2", op: "gt", value: 3000, label: "ETH above $3000" }],
};
const long = ok.actions[0]!;
const short = { ...long, id: "a2", side: "short", label: "Short ETH 3x with $50" };

test("a draft without when parses as before and carries no when", () => {
  const s = StrategyDraft.parse(two);
  expect(s.actions[0]!.when).toBeUndefined();
  expect("when" in s.actions[0]!).toBe(false);
});

test("actions may branch on their own triggers", () => {
  const s = StrategyDraft.parse({ ...two, actions: [{ ...long, when: ["t1"] }, { ...short, when: ["t2"] }] });
  expect(s.actions.map((a) => a.when)).toEqual([["t1"], ["t2"]]);
  // an action without when waits on all triggers, so it uses every one of them
  expect(StrategyDraft.safeParse({ ...two, actions: [{ ...long, when: ["t1"] }, short] }).success).toBe(true);
});

test("rejects an action waiting on an unknown trigger, and an empty when", () => {
  const r = StrategyDraft.safeParse({ ...two, actions: [{ ...long, when: ["t1", "nope"] }, { ...short, when: ["t2"] }] });
  expect(r.success).toBe(false);
  expect(r.error!.issues.map((i) => i.message).join(" ")).toMatch(/action a1 waits on unknown trigger nope/);
  expect(StrategyDraft.safeParse({ ...two, actions: [{ ...long, when: [] }] }).success).toBe(false);
});

test("rejects a trigger that leads to no action", () => {
  const r = StrategyDraft.safeParse({ ...two, actions: [{ ...long, when: ["t1"] }] });
  expect(r.success).toBe(false);
  expect(r.error!.issues.map((i) => i.message).join(" ")).toMatch(/trigger t2 leads to no action/);
});

// ---- watch (docs/WIDGETS.md): one signal, one trigger, no actions; it only alerts

const { actions: _noActions, ...noActions } = ok;

test("actions are required unless the draft is a watch", () => {
  const r = StrategyDraft.safeParse({ ...noActions, actions: [] });
  expect(r.success).toBe(false);
  expect(JSON.stringify(r.error?.issues)).toMatch(/needs at least one action/);
  expect(StrategyDraft.safeParse(noActions).success).toBe(false);
  expect(StrategyDraft.safeParse({ ...noActions, actions: [], watch: false }).success).toBe(false);
});

test("a watch parses with zero actions, and only with one signal, one trigger and no actions", () => {
  const w = StrategyDraft.parse({ ...noActions, actions: [], watch: true });
  expect(w.watch).toBe(true);
  expect(w.actions).toEqual([]);
  expect(StrategyDraft.safeParse({ ...ok, watch: true }).success).toBe(false);
  expect(StrategyDraft.safeParse({ ...two, actions: [], watch: true }).success).toBe(false);
  expect(StrategyDraft.safeParse({ ...noActions, actions: [], watch: true, triggers: [{ ...ok.triggers[0], signal: "nope" }] }).success).toBe(false);
});

test("a draft stored without watch parses exactly as before", () => {
  const s = StrategyDraft.parse(ok);
  expect("watch" in s).toBe(false);
  expect(s.actions).toHaveLength(1);
});
