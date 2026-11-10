// Limits and kill-all against real Postgres (tome_test) and live Hyperliquid prices, practice mode.
// Run: TOME_DATABASE_URL=postgres:///tome_test pnpm --filter @tome/executor test
import { test, expect, beforeAll, beforeEach } from "vitest";
import { q, one } from "@tome/db";
import type { Action, Limits } from "@tome/core";
import { execute, applyHlClose, guardOpen, LimitError, getAccountLimits, setAccountLimits, killAll, dayPnl, budgetUsed, startRefusal } from "../src/index.ts";

let userId = "";
const limits = (over: Partial<Limits> = {}): Limits => ({ budgetUsd: 100, maxPerTradeUsd: 50, maxLeverage: 3, maxRuns: 5, ...over });
const open = (usd = 20, leverage = 2): Action => ({ id: "a", venue: "hyperliquid", kind: "open", market: "ETH", side: "long", size: { usd }, leverage, label: `Long ETH ${leverage}x with $${usd}` });

async function strategy(l: Limits, mode = "practice", status = "running") {
  const draft = { name: "t", thesis: "test", signals: [], triggers: [], actions: [open()], limits: l, checkEverySecs: 30 };
  return (await one<{ id: string }>("insert into strategies (user_id, draft, mode, status) values ($1,$2,$3,$4) returning id", [userId, JSON.stringify(draft), mode, status]))!.id;
}
const run = (strategyId: string, l: Limits, a = open()) => execute({ strategyId, userId, mode: "practice", action: a, limits: l });
async function refusal(p: Promise<unknown>): Promise<LimitError> {
  try { await p; } catch (e) { expect(e).toBeInstanceOf(LimitError); return e as LimitError; }
  throw new Error("expected a limit refusal");
}
/** A position closed today with a given result, to stand in for an earlier loss. */
async function closedToday(strategyId: string, pnl: number, mode = "practice") {
  const acct = (await one<{ id: string }>(
    `insert into accounts (user_id, venue, network, address) values ($1,'hyperliquid','testnet','practice')
     on conflict (user_id, venue, network, address) do update set address = excluded.address returning id`, [userId]))!.id;
  await q(
    `insert into positions (strategy_id, account_id, mode, venue, market, side, entry_px, size, closed_at, exit_px, pnl_usd, margin_usd)
     values ($1,$2,$3,'hyperliquid','ETH','long',100,1,now(),$4,$5,50)`,
    [strategyId, acct, mode, 100 + pnl, pnl],
  );
}

beforeAll(() => {
  if (!process.env.TOME_DATABASE_URL?.endsWith("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
});
beforeEach(async () => {
  // a fresh user per test, so one test's losses and running strategies never reach another
  userId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`g${Date.now()}${Math.floor(Math.random() * 1e6)}`]))!.id;
});

test("budget: a second open that would put more than the budget at work is refused", async () => {
  const l = limits({ budgetUsd: 30, maxPerTradeUsd: 20 });
  const s = await strategy(l);
  expect((await run(s, l)).status).toBe("practice");
  expect(await budgetUsed(s)).toBeCloseTo(20, 6);
  const e = await refusal(run(s, l));
  expect(e.scope).toBe("strategy");
  expect(e.message).toMatch(/above this strategy's budget of \$30\.00/);
  expect((await q("select 1 from positions where strategy_id = $1", [s])).length).toBe(1);
}, 30_000);

test("expiry and strategy daily loss refuse an open and name the breach", async () => {
  const past = limits({ expiresAt: new Date(Date.now() - 60_000).toISOString() });
  expect((await refusal(run(await strategy(past), past))).breach).toBe("expired");
  const l = limits({ dailyLossUsd: 40 });
  const s = await strategy(l);
  await closedToday(s, -50);
  const e = await refusal(run(s, l));
  expect(e.breach).toBe("strategy_daily_loss");
  expect(e.message).toMatch(/down \$50\.00 today/);
  // a smaller loss than the limit does not stop it
  const s2 = await strategy(l);
  await closedToday(s2, -10);
  expect((await run(s2, l)).ok).toBe(true);
}, 30_000);

test("account limits: defaults from config, the user's own values win, exposure and strategy count are enforced", async () => {
  const v = await getAccountLimits(userId);
  expect(v.yours).toEqual({ dailyLossUsd: null, maxExposureUsd: null, maxRunningStrategies: null });
  expect(v.limits.maxRunningStrategies).toBe(v.defaults.maxRunningStrategies);
  await expect(setAccountLimits(userId, { dailyLossUsd: -5 })).rejects.toThrow(/above zero/);
  await setAccountLimits(userId, { maxExposureUsd: 30 });
  const l = limits();
  const s = await strategy(l);
  // $20 at 2x is $40 of position, above the $30 cap
  expect((await refusal(run(s, l))).message).toMatch(/above your limit of \$30\.00/);
  expect((await run(s, l, open(10, 2))).ok).toBe(true);
  await setAccountLimits(userId, { maxExposureUsd: null, maxRunningStrategies: 1 });
  expect(await startRefusal(userId)).toMatch(/already have 1 strategies running/);
  await strategy(l);
  expect((await refusal(run(s, l, open(10, 1)))).message).toMatch(/2 strategies running, above your limit of 1/);
}, 30_000);

test("account daily loss: the open is refused and everything in that mode is stopped and closed; live is untouched", async () => {
  const l = limits();
  const a = await strategy(l), b = await strategy(l);
  const live = await strategy(l, "live");
  expect((await run(a, l)).ok).toBe(true);
  expect((await run(b, l)).ok).toBe(true);
  await closedToday(a, -100);
  await setAccountLimits(userId, { dailyLossUsd: 50 });
  // the practice loss does not count against live trading
  await guardOpen({ strategyId: live, userId, mode: "live", limits: l, usd: 20, leverage: 2 });
  const e = (await refusal(run(a, l))) as LimitError & { killed?: any };
  expect(e.breach).toBe("account_daily_loss");
  expect(e.killed.strategiesStopped).toBe(2);
  expect(e.killed.closed.length).toBe(2);
  expect((await q("select 1 from positions p join strategies s on s.id = p.strategy_id where s.user_id = $1 and p.closed_at is null", [userId])).length).toBe(0);
  const st = await q<{ id: string; status: string }>("select id, status from strategies where user_id = $1", [userId]);
  expect(st.find((x) => x.id === live)!.status).toBe("running");
  expect(st.filter((x) => x.status === "stopped").length).toBe(2);
}, 60_000);

test("kill-all stops every running strategy, halts agents and closes every open position", async () => {
  const l = limits();
  const a = await strategy(l), b = await strategy(l);
  await run(a, l);
  await run(b, l, { ...open(), market: "BTC", label: "Long BTC" });
  await q("insert into agents (user_id, name, mandate, risk, status) values ($1,'t','test','{}','running')", [userId]);
  const d = await dayPnl({ userId, mode: "practice" });
  expect(d.open).toBe(2);
  expect(d.exposureUsd).toBeGreaterThan(70);
  const r = await killAll(userId);
  expect(r.strategiesStopped).toBe(2);
  expect(r.agentsHalted).toBe(1);
  expect(r.closed.length).toBe(2);
  expect(r.failed).toEqual([]);
  expect(r.needsSignature).toBe(0); // practice positions close at once; only live ones wait for a device
  expect((await dayPnl({ userId, mode: "practice" })).open).toBe(0);
  // realised P&L of the two closes is what the day now shows
  const sum = await one<{ s: string }>("select sum(p.pnl_usd) as s from positions p join strategies s on s.id = p.strategy_id where s.user_id = $1", [userId]);
  expect((await dayPnl({ userId, mode: "practice" })).realisedUsd).toBeCloseTo(Number(sum!.s), 6);
}, 60_000);

test("a partial close on Hyperliquid closes only what filled and keeps the rest open", async () => {
  const s = await strategy(limits(), "live", "stopped");
  const acct = (await one<{ id: string }>("insert into accounts (user_id, venue, network, address) values ($1,'hyperliquid','testnet','0xpartial') returning id", [userId]))!.id;
  const p = await one<any>(
    `insert into positions (strategy_id, account_id, mode, venue, market, side, entry_px, size, stop_px, target_px, margin_usd)
     values ($1,$2,'live','hyperliquid','ETH','long',2000,0.5,1900,2200,500) returning *`, [s, acct]);
  // the exchange's reply to a reduce-only IOC for 0.5 that only found 0.2
  const note = await applyHlClose(p, { avgPx: 2100, totalSz: 0.2 }, "stop");
  expect(note).toMatch(/closed part of ETH .* 0\.2 of 0\.5 at 2100, \+\$20\.00; 0\.3 still open/);
  const rows = await q<any>("select * from positions where strategy_id = $1 order by closed_at nulls first", [s]);
  expect(rows.length).toBe(2);
  const [still, part] = rows;
  expect(still.id).toBe(p.id);
  expect(still.closed_at).toBeNull();
  expect(Number(still.size)).toBeCloseTo(0.3, 9);
  expect(Number(still.margin_usd)).toBeCloseTo(300, 6);
  expect(Number(still.stop_px)).toBe(1900);
  expect(Number(part.size)).toBeCloseTo(0.2, 9);
  expect(Number(part.pnl_usd)).toBeCloseTo(20, 6);
  expect(Number(part.margin_usd)).toBeCloseTo(200, 6);
  expect(Number(part.exit_px)).toBe(2100);
  // the rest fills later: now the position closes
  const rest = await one<any>("select * from positions where id = $1", [p.id]);
  expect(await applyHlClose(rest, { avgPx: 1950, totalSz: 0.3 }, "stop")).toMatch(/^closed ETH \(stop\) at 1950, \$-15\.00$/);
  const done = await one<any>("select * from positions where id = $1", [p.id]);
  expect(done.closed_at).not.toBeNull();
  expect(Number(done.pnl_usd)).toBeCloseTo(-15, 6);
  const total = await one<{ s: string }>("select sum(pnl_usd) as s from positions where strategy_id = $1", [s]);
  expect(Number(total!.s)).toBeCloseTo(5, 6);
});
