// Integration: real Postgres (tome_test), real Hyperliquid mainnet prices, practice mode.
// Run: createdb tome_test (once); TOME_DATABASE_URL=postgres:///tome_test pnpm --filter @tome/engine test
import { test, expect, beforeAll } from "vitest";
import { execSync } from "node:child_process";
import { q, one } from "@tome/db";
import { tickStrategy, watchPositions, killStrategy } from "../src/engine.ts";

const events: any[] = [];
const notify = (_u: string, e: any) => events.push(e);
let userId = "";

beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.endsWith("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
  execSync("npx tsx ../../packages/db/src/migrate.ts", { env: process.env, stdio: "ignore" });
  const u = await one<{ id: string }>("insert into users (username) values ($1) returning id", [`t${Date.now()}`]);
  userId = u!.id;
});

function draft(over: any = {}) {
  return {
    name: "always", thesis: "long ETH whenever its price is above zero",
    signals: [{ id: "p", kind: "price", label: "ETH price", params: { market: "ETH" } }],
    triggers: [{ id: "t", signal: "p", op: "gt", value: 0, label: "ETH above $0" }],
    actions: [{ id: "a", venue: "hyperliquid", kind: "open", market: "ETH", side: "long", size: { usd: 20 }, leverage: 2, stopPct: 50, targetPct: 0.01, label: "Long ETH 2x with $20" }],
    limits: { budgetUsd: 20, maxPerTradeUsd: 20, maxLeverage: 3, maxRuns: 1 },
    checkEverySecs: 15,
    ...over,
  };
}

test("practice strategy fires once, opens a position, then closes at its target", async () => {
  const s = await one<any>("insert into strategies (user_id, draft, mode, status) values ($1,$2,'practice','running') returning *", [userId, JSON.stringify(draft())]);
  await tickStrategy(s, notify);
  const ev = await one<any>("select * from evaluations where strategy_id = $1", [s.id]);
  expect(ev.fired).toBe(true);
  expect(Number(ev.values.p)).toBeGreaterThan(100);
  const pos = await one<any>("select * from positions where strategy_id = $1", [s.id]);
  expect(pos.mode).toBe("practice");
  expect(Number(pos.entry_px)).toBeGreaterThan(100);
  expect(events.find((e) => e.type === "action")?.status).toBe("practice");
  // a second tick must not fire again (maxRuns 1)
  await tickStrategy({ ...(await one<any>("select * from strategies where id = $1", [s.id])) }, notify);
  expect((await q("select * from positions where strategy_id = $1", [s.id])).length).toBe(1);
  // the target is 0.01% on the position, so make it already hit and let the watcher close it
  await q("update positions set target_px = entry_px * 0.5 where id = $1", [pos.id]);
  await watchPositions(notify);
  const closed = await one<any>("select * from positions where id = $1", [pos.id]);
  expect(closed.closed_at).not.toBeNull();
  expect(events.some((e) => e.type === "exit" && e.reason === "target")).toBe(true);
  expect((await one<any>("select status from strategies where id = $1", [s.id])).status).toBe("done");
}, 30_000);

test("a strategy whose trigger is false records why and does not trade", async () => {
  const s = await one<any>("insert into strategies (user_id, draft, mode, status) values ($1,$2,'practice','running') returning *", [userId, JSON.stringify(draft({ triggers: [{ id: "t", signal: "p", op: "lt", value: 1, label: "ETH below $1" }] }))]);
  await tickStrategy(s, notify);
  const ev = await one<any>("select * from evaluations where strategy_id = $1", [s.id]);
  expect(ev.fired).toBe(false);
  expect(ev.met.t).toBe(false);
  expect(await one("select 1 from positions where strategy_id = $1", [s.id])).toBeNull();
}, 30_000);

test("kill closes what the strategy holds and stops it", async () => {
  const s = await one<any>("insert into strategies (user_id, draft, mode, status) values ($1,$2,'practice','running') returning *", [userId, JSON.stringify(draft({ actions: [{ ...draft().actions[0], targetPct: undefined, stopPct: undefined }] }))]);
  await tickStrategy(s, notify);
  const note = await killStrategy(s.id, userId);
  expect(note).toMatch(/closed ETH/);
  expect((await one<any>("select status from strategies where id = $1", [s.id])).status).toBe("stopped");
  expect(await one("select 1 from positions where strategy_id = $1 and closed_at is null", [s.id])).toBeNull();
}, 30_000);
