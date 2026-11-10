// The engine acting on limits by itself (no new trade asked for): expiry, strategy daily loss, account
// daily loss. Real Postgres (tome_test), live Hyperliquid prices, practice mode.
import { test, expect, beforeAll, beforeEach } from "vitest";
import { q, one } from "@tome/db";
import { setAccountLimits, approveTrade } from "@tome/executor";
import { tickStrategy, enforceLimits } from "../src/engine.ts";

let userId = "";
let events: any[] = [];
const notify = (u: string, e: any) => { if (u === userId) events.push(e); };

beforeAll(() => {
  if (!process.env.TOME_DATABASE_URL?.endsWith("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
});
beforeEach(async () => {
  userId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`e${Date.now()}${Math.floor(Math.random() * 1e6)}`]))!.id;
  events = [];
});

function draft(limits: any = {}) {
  return {
    name: "always", thesis: "long ETH whenever its price is above zero",
    signals: [{ id: "p", kind: "price", label: "ETH price", params: { market: "ETH" } }],
    triggers: [{ id: "t", signal: "p", op: "gt", value: 0, label: "ETH above $0" }],
    actions: [{ id: "a", venue: "hyperliquid", kind: "open", market: "ETH", side: "long", size: { usd: 20 }, leverage: 2, label: "Long ETH 2x with $20" }],
    limits: { budgetUsd: 100, maxPerTradeUsd: 20, maxLeverage: 3, maxRuns: 3, ...limits },
    checkEverySecs: 15,
  };
}
const make = async (limits: any = {}) => one<any>("insert into strategies (user_id, draft, mode, status) values ($1,$2,'practice','running') returning *", [userId, JSON.stringify(draft(limits))]);
/** Tick, then answer yes to what the strategy asks (tome asks before every trade). */
async function fire(st: any) {
  await tickStrategy(st, notify);
  for (const r of await q<{ id: string }>("select id from trade_requests where strategy_id = $1 and status = 'pending'", [st.id])) await approveTrade(r.id, userId, { notify });
}
const status = async (id: string) => (await one<any>("select status, last_error from strategies where id = $1", [id]))!;

test("an expired strategy is stopped; its open position stays under its stop and target", async () => {
  const s = await make();
  await fire(s);
  expect((await q("select 1 from positions where strategy_id = $1 and closed_at is null", [s.id])).length).toBe(1);
  await q("update strategies set draft = jsonb_set(draft, '{limits,expiresAt}', to_jsonb($2::text)) where id = $1", [s.id, new Date(Date.now() - 1000).toISOString()]);
  await enforceLimits(notify);
  expect((await status(s.id)).status).toBe("stopped");
  expect(events.some((e) => e.type === "limit" && e.breach === "expired")).toBe(true);
  expect((await q("select 1 from positions where strategy_id = $1 and closed_at is null", [s.id])).length).toBe(1);
}, 30_000);

test("a strategy at its daily loss limit is stopped and its position closed at the live price", async () => {
  const s = await make({ dailyLossUsd: 5 });
  await fire(s);
  const pos = await one<any>("select * from positions where strategy_id = $1", [s.id]);
  // nothing happens while it is inside the limit
  await enforceLimits(notify);
  expect((await status(s.id)).status).toBe("running");
  // as if it had been bought far higher: the unrealised loss at the live price is now past the limit
  await q("update positions set entry_px = entry_px * 2 where id = $1", [pos.id]);
  await enforceLimits(notify);
  expect((await status(s.id)).status).toBe("stopped");
  const closed = await one<any>("select * from positions where id = $1", [pos.id]);
  expect(closed.closed_at).not.toBeNull();
  expect(Number(closed.pnl_usd)).toBeLessThan(-5);
  const ev = events.find((e) => e.type === "limit" && e.breach === "strategy_daily_loss");
  expect(ev.detail).toMatch(/daily loss limit of \$5/);
  // a tick after that cannot trade again
  await tickStrategy({ ...s, runs: 1 }, notify);
  expect((await q("select 1 from positions where strategy_id = $1", [s.id])).length).toBe(1);
}, 30_000);

test("an open refused by a strategy limit is reported as a limit, not as a failed trade", async () => {
  const s = await make({ budgetUsd: 20 });
  await fire(s);
  // the next firing is refused before anything is asked
  await tickStrategy(await one<any>("select * from strategies where id = $1", [s.id]), notify);
  expect((await q("select 1 from trade_requests where strategy_id = $1 and status = 'pending'", [s.id])).length).toBe(0);
  const ev = events.find((e) => e.type === "limit");
  expect(ev.scope).toBe("strategy");
  expect(ev.detail).toMatch(/budget of \$20\.00/);
  expect((await status(s.id)).status).toBe("running");
}, 30_000);

test("an account at its daily loss limit has everything in that mode stopped and closed", async () => {
  const a = await make(), b = await make();
  await fire(a);
  await fire(b);
  await setAccountLimits(userId, { dailyLossUsd: 10 });
  await enforceLimits(notify);
  expect(events.some((e) => e.type === "kill")).toBe(false);
  await q("update positions set entry_px = entry_px * 2 where strategy_id = $1", [a.id]);
  await enforceLimits(notify);
  const kill = events.find((e) => e.type === "kill");
  expect(kill.strategiesStopped).toBe(2);
  expect(kill.closed.length).toBe(2);
  expect(kill.detail).toMatch(/daily loss limit of \$10/);
  expect((await q("select 1 from positions p join strategies s on s.id = p.strategy_id where s.user_id = $1 and p.closed_at is null", [userId])).length).toBe(0);
  // once closed, the loss is realised and a later pass has nothing left to do
  const n = events.length;
  await enforceLimits(notify);
  expect(events.length).toBe(n);
}, 60_000);
