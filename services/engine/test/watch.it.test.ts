// A watch (docs/WIDGETS.md): a strategy with one signal, one trigger and no actions. When its trigger holds
// the engine sends an alert and counts a run; it never asks and never trades, whatever mode its row says.
// Integration: tome_test, real Hyperliquid prices. Run: TOME_DATABASE_URL=postgres:///tome_test pnpm --filter @tome/engine test
import { test, expect, beforeAll } from "vitest";
import { StrategyDraft } from "@tome/core";
import { q, one } from "@tome/db";
import { tickStrategy } from "../src/engine.ts";

const events: any[] = [];
const notify = (_u: string, e: any) => events.push(e);
let userId = "";

beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.endsWith("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
  userId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`w${Date.now()}`]))!.id;
});

const watch = (over: any = {}) =>
  StrategyDraft.parse({
    name: "ETH is priced", thesis: "Tell me when: ETH above $0",
    signals: [{ id: "p", kind: "price", label: "ETH price", params: { market: "ETH" } }],
    triggers: [{ id: "t1", signal: "p", op: "gt", value: 0, label: "ETH above $0" }],
    actions: [], limits: { budgetUsd: 1, maxPerTradeUsd: 1, maxLeverage: 1, maxRuns: 1 }, checkEverySecs: 15, watch: true,
    ...over,
  });
const make = (draft: unknown, mode = "alerts") => one<any>("insert into strategies (user_id, draft, mode, status, started_at) values ($1,$2,$3,'running', now()) returning *", [userId, JSON.stringify(draft), mode]);
const fresh = (id: string) => one<any>("select * from strategies where id = $1", [id]);
const alertsOf = (id: string) => events.filter((e) => e.type === "action" && e.strategyId === id);
const traded = async (id: string) =>
  (await one<{ n: number }>("select ((select count(*) from trade_requests where strategy_id = $1) + (select count(*) from orders where strategy_id = $1) + (select count(*) from positions where strategy_id = $1))::int as n", [id]))!.n;

test("a firing sends one alert with the watch's name and trigger, counts one run, and 'once' is finished", async () => {
  const s = await make(watch());
  await tickStrategy(s, notify);
  const sent = alertsOf(s.id);
  expect(sent).toHaveLength(1);
  // the shape notify's describe() stores as an alert
  expect(sent[0]).toMatchObject({ type: "action", status: "alert", ok: true, watch: true, name: "ETH is priced", run: 1, maxRuns: 1 });
  expect(sent[0].detail).toMatch(/^ETH is priced: ETH above \$0\. ETH price is [0-9.]+ now\.$/);
  expect(await fresh(s.id)).toMatchObject({ runs: 1, status: "done" });
  expect((await one<any>("select fired, met from evaluations where strategy_id = $1 order by at desc limit 1", [s.id]))).toMatchObject({ fired: true, met: { t1: true } });
  expect(await traded(s.id)).toBe(0);
  // a second tick that read the row before the first finished: the run is already claimed, nothing more is sent
  await tickStrategy(s, notify);
  expect(alertsOf(s.id)).toHaveLength(1);
  expect((await fresh(s.id)).runs).toBe(1);
}, 30_000);

test("two ticks on the same row cannot both alert", async () => {
  const s = await make(watch({ limits: { budgetUsd: 1, maxPerTradeUsd: 1, maxLeverage: 1, maxRuns: 5 }, triggers: [{ id: "t1", signal: "p", op: "event", label: "ETH has a price" }] }));
  await Promise.all([tickStrategy(s, notify), tickStrategy(s, notify)]);
  expect(alertsOf(s.id)).toHaveLength(1);
  expect(await fresh(s.id)).toMatchObject({ runs: 1, status: "running" });
}, 30_000);

test("every time: alerts when the trigger starts to hold, not while it keeps holding, and finishes at maxRuns", async () => {
  const s = await make(watch({ limits: { budgetUsd: 1, maxPerTradeUsd: 1, maxLeverage: 1, maxRuns: 2 } }));
  await tickStrategy(s, notify);
  expect(alertsOf(s.id)).toHaveLength(1);
  expect(await fresh(s.id)).toMatchObject({ runs: 1, status: "running" });
  // still holding on the next tick: already told
  await tickStrategy(await fresh(s.id), notify);
  expect(alertsOf(s.id)).toHaveLength(1);
  expect((await fresh(s.id)).runs).toBe(1);
  // it stopped holding, then holds again: told again, and that was the last run
  await q("insert into evaluations (strategy_id, values, met, fired) values ($1,'{}',$2,false)", [s.id, JSON.stringify({ t1: false })]);
  await tickStrategy(await fresh(s.id), notify);
  expect(alertsOf(s.id)).toHaveLength(2);
  expect(alertsOf(s.id)[1]).toMatchObject({ run: 2, maxRuns: 2 });
  expect(await fresh(s.id)).toMatchObject({ runs: 2, status: "done" });
  expect(await traded(s.id)).toBe(0);
}, 30_000);

test("a watch whose trigger does not hold says nothing; and a watch never trades even if its row says practice or live", async () => {
  const quiet = await make(watch({ triggers: [{ id: "t1", signal: "p", op: "lt", value: 0, label: "ETH below $0" }] }));
  await tickStrategy(quiet, notify);
  expect(alertsOf(quiet.id)).toHaveLength(0);
  expect(await fresh(quiet.id)).toMatchObject({ runs: 0, status: "running" });
  for (const mode of ["practice", "live"]) {
    const s = await make(watch(), mode);
    await tickStrategy(s, notify);
    expect(alertsOf(s.id).map((e) => e.status)).toEqual(["alert"]);
    expect(await traded(s.id)).toBe(0);
    expect(events.some((e) => e.type === "trade_request" && e.strategyId === s.id)).toBe(false);
  }
}, 30_000);
