// The engine acting on limits by itself (no new trade asked for): expiry, strategy daily loss, account
// daily loss. Real Postgres (tome_test), live Hyperliquid mainnet prices. Every trade is live: a close is an urgent
// request a device signs, and nobody signs here, so nothing is ever sent.
import { test, expect, beforeAll, beforeEach } from "vitest";
import { q, one } from "@tome/db";
import { setAccountLimits } from "@tome/executor";
import { tickStrategy, enforceLimits } from "../src/engine.ts";
import { addLiveHlKey, held } from "./live.ts";

let userId = "", acct = "";
let events: any[] = [];
const notify = (u: string, e: any) => { if (u === userId) events.push(e); };

beforeAll(() => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
});
beforeEach(async () => {
  userId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`e${Date.now()}${Math.floor(Math.random() * 1e6)}`]))!.id;
  acct = await addLiveHlKey(userId);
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
const make = async (limits: any = {}) => one<any>("insert into strategies (user_id, draft, mode, status) values ($1,$2,'live','running') returning *", [userId, JSON.stringify(draft(limits))]);
const status = async (id: string) => (await one<any>("select status, last_error from strategies where id = $1", [id]))!;
const openPositions = async (strategyId: string) => (await q("select 1 from positions where strategy_id = $1 and closed_at is null", [strategyId])).length;

test("an expired strategy is stopped; its open position stays under its stop and target", async () => {
  const s = await make();
  await held(acct, s.id);
  await q("update strategies set draft = jsonb_set(draft, '{limits,expiresAt}', to_jsonb($2::text)) where id = $1", [s.id, new Date(Date.now() - 1000).toISOString()]);
  await enforceLimits(notify);
  expect((await status(s.id)).status).toBe("stopped");
  expect(events.some((e) => e.type === "limit" && e.breach === "expired")).toBe(true);
  expect(await openPositions(s.id)).toBe(1);
}, 30_000);

test("a strategy at its daily loss limit is stopped and an urgent close is asked for its position", async () => {
  const s = await make({ dailyLossUsd: 5 });
  const pos = await held(acct, s.id);
  // nothing happens while it is inside the limit
  await enforceLimits(notify);
  expect((await status(s.id)).status).toBe("running");
  // as if it had been bought far higher: the unrealised loss at the live price is now past the limit
  await q("update positions set entry_px = entry_px * 2 where id = $1", [pos]);
  await enforceLimits(notify);
  expect((await status(s.id)).status).toBe("stopped");
  // only a device can sign the close: the position stays open with an urgent close request waiting
  expect(await openPositions(s.id)).toBe(1);
  const ev = events.find((e) => e.type === "limit" && e.breach === "strategy_daily_loss");
  expect(ev.detail).toMatch(/daily loss limit of \$5/);
  expect(events.some((e) => e.type === "trade_request" && e.kind === "close")).toBe(true);
}, 30_000);

test("an open refused by a strategy limit is reported as a limit, not as a failed trade", async () => {
  const s = await make({ budgetUsd: 20 });
  await held(acct, s.id);
  // its budget is already at work, so the firing is refused before anything is asked
  await tickStrategy(await one<any>("select * from strategies where id = $1", [s.id]), notify);
  expect((await q("select 1 from trade_requests where strategy_id = $1 and status = 'pending'", [s.id])).length).toBe(0);
  const ev = events.find((e) => e.type === "limit");
  expect(ev.scope).toBe("strategy");
  expect(ev.detail).toMatch(/budget of \$20\.00/);
  expect((await status(s.id)).status).toBe("running");
}, 30_000);

test("a firing inside every limit asks the user once (live, to be signed on their device), and trades nothing", async () => {
  const s = await make();
  await tickStrategy(s, notify);
  const asked = await q<any>("select \"order\" from trade_requests where strategy_id = $1 and status = 'pending'", [s.id]);
  expect(asked).toHaveLength(1);
  expect(asked[0].order).toMatchObject({ mode: "live", network: "mainnet", market: "ETH" });
  expect(await openPositions(s.id)).toBe(0);
}, 30_000);

test("an account at its daily loss limit has everything stopped and each live position asked to close", async () => {
  const a = await make(), b = await make();
  await held(acct, a.id);
  // a different market: closes are grouped per account, market and side, so this one is its own request
  await held(acct, b.id, { market: "BTC" });
  await setAccountLimits(userId, { dailyLossUsd: 10 });
  await enforceLimits(notify);
  expect(events.some((e) => e.type === "kill")).toBe(false);
  await q("update positions set entry_px = entry_px * 2 where strategy_id = $1", [a.id]);
  await enforceLimits(notify);
  const kill = events.find((e) => e.type === "kill");
  expect(kill.strategiesStopped).toBe(2);
  expect(kill.closed.length).toBe(0);
  expect(kill.needsSignature).toBe(2);
  expect(kill.detail).toMatch(/daily loss limit of \$10/);
  // while the closes wait for a device, a later pass does not raise the alarm again
  const n = events.length;
  await enforceLimits(notify);
  expect(events.filter((e) => e.type === "kill").length).toBe(1);
  expect(events.length).toBe(n);
}, 60_000);
