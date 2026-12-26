// Limits and kill-all against real Postgres (tome_test) and live Hyperliquid prices. Every trade is live: an open
// here is the limit check plus the position a signed fill would record (nothing is signed or sent).
// Run: TOME_DATABASE_URL=postgres:///tome_test pnpm --filter @tome/executor test
import { test, expect, beforeAll, beforeEach } from "vitest";
import { q, one } from "@tome/db";
import type { Action, Limits } from "@tome/core";
import { applyHlClose, guardOpen, guardOpenOrKill, usdOf, markFor, LimitError, getAccountLimits, setAccountLimits, killAll, dayPnl, budgetUsed, startRefusal } from "../src/index.ts";

let userId = "";
const limits = (over: Partial<Limits> = {}): Limits => ({ budgetUsd: 100, maxPerTradeUsd: 50, maxLeverage: 3, maxRuns: 5, ...over });
const open = (usd = 20, leverage = 2): Action => ({ id: "a", venue: "hyperliquid", kind: "open", market: "ETH", side: "long", size: { usd }, leverage, label: `Long ETH ${leverage}x with $${usd}` });

let accountId = "";
async function strategy(l: Limits, mode = "live", status = "running") {
  const draft = { name: "t", thesis: "test", signals: [], triggers: [], actions: [open()], limits: l, checkEverySecs: 30 };
  return (await one<{ id: string }>("insert into strategies (user_id, draft, mode, status) values ($1,$2,$3,$4) returning id", [userId, JSON.stringify(draft), mode, status]))!.id;
}
/** An open: the limits are checked, then the position a signed fill records. */
async function run(strategyId: string, l: Limits, a = open()) {
  const usd = usdOf(a, l), lev = a.leverage ?? 1;
  await guardOpenOrKill({ strategyId, userId, limits: l, usd, leverage: lev });
  const px = await markFor({ venue: "hyperliquid", market: a.market, size: 1 });
  await q(
    `insert into positions (strategy_id, account_id, mode, venue, network, market, side, entry_px, size, margin_usd)
     values ($1,$2,'live','hyperliquid','testnet',$3,'long',$4,$5,$6)`,
    [strategyId, accountId, a.market, px, (usd * lev) / px, usd],
  );
  return { ok: true };
}
async function refusal(p: Promise<unknown>): Promise<LimitError> {
  try { await p; } catch (e) { expect(e).toBeInstanceOf(LimitError); return e as LimitError; }
  throw new Error("expected a limit refusal");
}
/** A position closed today with a given result, to stand in for an earlier loss. */
async function closedToday(strategyId: string, pnl: number, mode = "live") {
  const acct = accountId;
  await q(
    `insert into positions (strategy_id, account_id, mode, venue, market, side, entry_px, size, closed_at, exit_px, pnl_usd, margin_usd)
     values ($1,$2,$3,'hyperliquid','ETH','long',100,1,now(),$4,$5,50)`,
    [strategyId, acct, mode, 100 + pnl, pnl],
  );
}

beforeAll(() => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
});
beforeEach(async () => {
  // a fresh user per test, so one test's losses and running strategies never reach another
  userId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`g${Date.now()}${Math.floor(Math.random() * 1e6)}`]))!.id;
  // a registered signer that is on (public data only), so a stop can ask the device for the close
  const address = `0x${Math.floor(Math.random() * 1e15).toString(16).padStart(40, "0")}`;
  const keyId = (await one<{ id: string }>("insert into trade_keys (user_id, kind, label, network, address, location, enabled) values ($1,'evm_pk','Test key','hyperliquid:testnet',$2,'web',true) returning id", [userId, address]))!.id;
  accountId = (await one<{ id: string }>("insert into accounts (user_id, venue, network, address, agent_address, trade_key_id) values ($1,'hyperliquid','testnet',$2,$2,$3) returning id", [userId, address, keyId]))!.id;
});

test("budget: a second open that would put more than the budget at work is refused", async () => {
  const l = limits({ budgetUsd: 30, maxPerTradeUsd: 20 });
  const s = await strategy(l);
  expect((await run(s, l)).ok).toBe(true);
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

test("account daily loss: the open is refused, everything is stopped and each open position asks the device for its close", async () => {
  const l = limits();
  const a = await strategy(l), b = await strategy(l);
  expect((await run(a, l)).ok).toBe(true);
  expect((await run(b, l, { ...open(), market: "BTC", label: "Long BTC" })).ok).toBe(true);
  await setAccountLimits(userId, { dailyLossUsd: 50 });
  await guardOpen({ strategyId: a, userId, limits: l, usd: 5, leverage: 1 });
  await closedToday(a, -100);
  const e = (await refusal(run(a, l))) as LimitError & { killed?: any };
  expect(e.breach).toBe("account_daily_loss");
  expect(e.message).toMatch(/your account is down/);
  expect(e.killed.strategiesStopped).toBe(2);
  expect(e.killed.closed).toEqual([]);
  expect(e.killed.needsSignature).toBe(2);
  const st = await q<{ id: string; status: string }>("select id, status from strategies where user_id = $1", [userId]);
  expect(st.filter((x) => x.status === "stopped").length).toBe(2);
}, 60_000);

test("kill-all stops every running strategy, halts agents and asks the device to close every open position", async () => {
  const l = limits();
  const a = await strategy(l), b = await strategy(l);
  await run(a, l);
  await run(b, l, { ...open(), market: "BTC", label: "Long BTC" });
  await q("insert into agents (user_id, name, mandate, risk, status) values ($1,'t','test','{}','running')", [userId]);
  const d = await dayPnl({ userId });
  expect(d.open).toBe(2);
  expect(d.exposureUsd).toBeGreaterThan(70);
  const r = await killAll(userId);
  expect(r.strategiesStopped).toBe(2);
  expect(r.agentsHalted).toBe(1);
  expect(r.closed).toEqual([]);
  expect(r.failed).toEqual([]);
  expect(r.needsSignature).toBe(2); // only the device can sign a close
  expect((await dayPnl({ userId })).open).toBe(2);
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
