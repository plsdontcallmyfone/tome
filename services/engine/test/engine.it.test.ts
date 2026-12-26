// Integration: real Postgres (tome_test), real Hyperliquid mainnet prices. Every trade is live: a firing asks once,
// an approve hands back the payload a device must sign, and nobody signs here, so nothing is ever sent. A position a
// signed fill would leave is inserted with held() (test/live.ts); a stop or target that hits raises an urgent close.
// Run: createdb tome_test (once); TOME_DATABASE_URL=postgres:///tome_test pnpm --filter @tome/engine test
import { test, expect, beforeAll, beforeEach } from "vitest";
import { execSync } from "node:child_process";
import { q, one, config } from "@tome/db";
import { approveTrade, needsSignature, rejectTrade, killAll, getTrade } from "@tome/executor";
import { tickStrategy, watchPositions, killStrategy, reconcilePositions } from "../src/engine.ts";
import { addLiveHlKey, held } from "./live.ts";

const events: any[] = [];
const notify = (_u: string, e: any) => events.push(e);
let userId = "", acct = "";

beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
  execSync("node --experimental-strip-types ../../packages/db/src/migrate.ts", { env: process.env, stdio: "ignore" });
});
// a fresh user per test, with a switched-on mainnet signer, so no request or position of one test reaches another
beforeEach(async () => {
  userId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`t${Date.now()}${Math.floor(Math.random() * 1e6)}`]))!.id;
  acct = await addLiveHlKey(userId);
});

const fresh = (id: string) => one<any>("select * from strategies where id = $1", [id]);
const requests = (id: string, status?: string) => q<any>("select * from trade_requests where strategy_id = $1 and ($2::text is null or status = $2) order by created_at", [id, status ?? null]);
const closeRequests = (positionId: string) => q<any>(`select * from trade_requests where kind = 'close' and "order"->'position_ids' ? $1 order by created_at`, [positionId]);
const live = (d: any, mode = "live") => one<any>("insert into strategies (user_id, draft, mode, status) values ($1,$2,$3,'running') returning *", [userId, JSON.stringify(d), mode]);
/** The user's yes: approve whatever the strategy is asking for. A live request comes back as a payload to sign, never a fill. */
async function approve(id: string) {
  const out = [];
  for (const r of await requests(id, "pending")) {
    const a = await approveTrade(r.id, userId, { notify });
    expect(needsSignature(a), JSON.stringify(a)).toBe(true);
    out.push(r);
  }
  return out;
}
/**
 * What a device's signed fill would leave: the request executed, its run counted the way request.ts countRun
 * counts it (per action, and once per firing), and the position held. Returns the position id.
 */
async function filled(r: any, o: Parameters<typeof held>[2] = {}) {
  await q("update trade_requests set status = 'executed', executed_at = now() where id = $1", [r.id]);
  await q("update strategies set action_runs = jsonb_set(action_runs, array[$2::text], to_jsonb(coalesce((action_runs->>($2::text))::int, 0) + 1)) where id = $1", [r.strategy_id, r.order.action.id]);
  await q(`update strategies set runs = runs + 1 where id = $1 and not exists (
     select 1 from trade_requests t where t.strategy_id = $1 and t.id <> $2 and t.status = 'executed' and coalesce(t.meta->>'fire', t.id::text) = $3)`, [r.strategy_id, r.id, String(r.meta?.fire ?? r.id)]);
  return held(acct, r.strategy_id, { usd: Number(r.order.size_usd), leverage: Number(r.order.leverage ?? 1), market: r.order.market, side: r.order.side, ...o });
}
const closeAll = (strategyId: string) => q("update positions set closed_at = now() where strategy_id = $1 and closed_at is null", [strategyId]);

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

test("a live strategy fires once and asks; approve hands back a payload to sign; a hit target asks a device to close, urgently", async () => {
  const s = await live(draft());
  await tickStrategy(s, notify);
  const ev = await one<any>("select * from evaluations where strategy_id = $1", [s.id]);
  expect(ev.fired).toBe(true);
  expect(Number(ev.values.p)).toBeGreaterThan(100);
  // it asked; nothing traded and the run is not counted yet
  expect(await one("select 1 from positions where strategy_id = $1", [s.id])).toBeNull();
  expect(await one("select 1 from orders where strategy_id = $1", [s.id])).toBeNull();
  expect((await fresh(s.id)).runs).toBe(0);
  const asked = await requests(s.id);
  expect(asked.length).toBe(1);
  expect(asked[0]).toMatchObject({ source: "strategy", kind: "open", status: "pending" });
  expect(asked[0].order).toMatchObject({ mode: "live", network: "mainnet", market: "ETH", side: "long" });
  expect(asked[0].plan).toMatch(/Your strategy "always" fired: ETH above \$0/);
  expect(events.find((e) => e.type === "trade_request" && e.requestId === asked[0].id)?.mode).toBe("live");
  // the trigger keeps firing while the request waits: requests do not stack
  await tickStrategy(await fresh(s.id), notify);
  await tickStrategy(await fresh(s.id), notify);
  expect((await requests(s.id)).length).toBe(1);
  // approve: a payload for a device to sign, and still nothing trades until one does
  await approve(s.id);
  expect((await requests(s.id))[0].status).toBe("approved");
  expect(await one("select 1 from positions where strategy_id = $1", [s.id])).toBeNull();
  expect((await fresh(s.id)).runs).toBe(0);
  // while the payload waits for a device, a firing trigger does not ask again
  await tickStrategy(await fresh(s.id), notify);
  expect((await requests(s.id)).length).toBe(1);
  // as if a device had signed and the order filled
  const pos = await filled((await requests(s.id))[0]);
  expect((await fresh(s.id)).runs).toBe(1);
  // a second tick must not fire again (maxRuns 1)
  await tickStrategy(await fresh(s.id), notify);
  expect((await requests(s.id)).length).toBe(1);
  // the target is already hit: the watcher asks a device to close, and the server closes nothing
  await q("update positions set target_px = entry_px * 0.5 where id = $1", [pos]);
  const before = events.length;
  await watchPositions(notify);
  expect((await one<any>("select closed_at from positions where id = $1", [pos])).closed_at).toBeNull();
  const reqs = await closeRequests(pos);
  expect(reqs.length).toBe(1);
  expect(reqs[0]).toMatchObject({ status: "pending", urgent: true, source: "system", kind: "close" });
  expect(reqs[0].order).toMatchObject({ mode: "live", reason: "target" });
  expect(events.slice(before).some((e) => e.type === "exit" && e.positionId === pos)).toBe(false);
  expect(events.slice(before).some((e) => e.type === "trade_request" && e.requestId === reqs[0].id && e.urgent)).toBe(true);
  // the strategy is not done while its position waits for the signed close
  expect((await fresh(s.id)).status).toBe("running");
  await closeAll(s.id);
}, 30_000);

test("a hit stop raises an urgent close request and closes nothing on the server", async () => {
  const s = await live(draft({ limits: { budgetUsd: 20, maxPerTradeUsd: 20, maxLeverage: 3, maxRuns: 2 } }));
  await tickStrategy(s, notify);
  const [r] = await approve(s.id);
  // as if a device had signed, and then the market had fallen through the stop
  const pos = await filled(r);
  await q("update positions set stop_px = entry_px * 2, target_px = null where id = $1", [pos]);
  const before = events.length;
  await watchPositions(notify);
  await watchPositions(notify); // the next pass does not ask again
  expect((await one<any>("select closed_at from positions where id = $1", [pos])).closed_at).toBeNull();
  const reqs = await closeRequests(pos);
  expect(reqs.length).toBe(1);
  expect(reqs[0]).toMatchObject({ status: "pending", urgent: true, kind: "close" });
  expect(reqs[0].order.reason).toBe("stop");
  expect(events.slice(before).some((e) => e.type === "exit" && e.positionId === pos)).toBe(false);
  // the strategy itself asked once: the close is the system's, not a new firing
  expect((await requests(s.id)).filter((x) => x.kind === "open").length).toBe(1);
  await closeAll(s.id);
}, 30_000);

test("a run is only counted when its request executes: reject and expiry count nothing, and the strategy waits before asking again", async () => {
  const s = await live(draft());
  await tickStrategy(s, notify);
  const [first] = await requests(s.id);
  await rejectTrade(first.id, userId, { notify });
  expect((await fresh(s.id)).runs).toBe(0);
  // inside trade.reask_cooldown_secs a firing trigger does not ask again
  await tickStrategy(await fresh(s.id), notify);
  expect((await requests(s.id)).length).toBe(1);
  // after the cool-off it asks again
  const cool = Number(await config("trade.reask_cooldown_secs"));
  await q("update trade_requests set decided_at = now() - make_interval(secs => $2) where id = $1", [first.id, cool + 1]);
  await tickStrategy(await fresh(s.id), notify);
  const second = (await requests(s.id, "pending"))[0];
  expect(second).toBeTruthy();
  // unanswered: it expires, nothing trades, no run
  await q("update trade_requests set expires_at = now() - interval '1 second' where id = $1", [second.id]);
  expect((await approveTrade(second.id, userId, { notify })).status).toBe("expired");
  await tickStrategy(await fresh(s.id), notify);
  expect((await requests(s.id)).length).toBe(2);
  expect((await fresh(s.id)).runs).toBe(0);
  expect(await one("select 1 from orders where strategy_id = $1", [s.id])).toBeNull();
  expect((await fresh(s.id)).status).toBe("running");
}, 30_000);

test("stopping a strategy, or everything, cancels the request it was waiting on", async () => {
  const a = await live(draft());
  const b = await live(draft());
  await tickStrategy(a, notify);
  await tickStrategy(b, notify);
  await killStrategy(a.id, userId);
  expect((await requests(a.id))[0].status).toBe("rejected");
  const k = await killAll(userId);
  expect(k.requestsCancelled).toBe(1);
  const rb = (await requests(b.id))[0];
  expect(rb.status).toBe("rejected");
  expect((await approveTrade(rb.id, userId, { notify })).status).toBe("rejected");
  expect(await one("select 1 from orders where strategy_id = any($1::uuid[])", [[a.id, b.id]])).toBeNull();
}, 30_000);

test("alerts mode never asks and never trades", async () => {
  const s = await live(draft(), "alerts");
  const before = events.length;
  await tickStrategy(s, notify);
  expect(events.slice(before).find((e) => e.type === "action")?.status).toBe("alert");
  expect((await requests(s.id)).length).toBe(0);
  expect(await one("select 1 from orders where strategy_id = $1", [s.id])).toBeNull();
  expect((await fresh(s.id)).runs).toBe(1);
}, 30_000);

test("a strategy whose trigger is false records why and does not trade", async () => {
  const s = await live(draft({ triggers: [{ id: "t", signal: "p", op: "lt", value: 1, label: "ETH below $1" }] }));
  await tickStrategy(s, notify);
  const ev = await one<any>("select * from evaluations where strategy_id = $1", [s.id]);
  expect(ev.fired).toBe(false);
  expect(ev.met.t).toBe(false);
  expect(await one("select 1 from positions where strategy_id = $1", [s.id])).toBeNull();
  expect((await requests(s.id)).length).toBe(0);
}, 30_000);

test("kill stops the strategy and asks a device to sign the close of what it holds", async () => {
  const s = await live(draft({ actions: [{ ...draft().actions[0], targetPct: undefined, stopPct: undefined }] }));
  await tickStrategy(s, notify);
  const [r] = await approve(s.id);
  const pos = await filled(r);
  const note = await killStrategy(s.id, userId, notify);
  expect(note).toMatch(/1 live position needs a signature from a device that holds the key/);
  expect((await fresh(s.id)).status).toBe("stopped");
  // nothing closes on the server: the position waits for its signed close
  expect((await one<any>("select closed_at from positions where id = $1", [pos])).closed_at).toBeNull();
  const [req] = await closeRequests(pos);
  expect(req).toMatchObject({ kind: "close", urgent: true, status: "pending" });
  expect(req.order.mode).toBe("live");
  await closeAll(s.id);
}, 30_000);

// ---- docs/VAULT.md V2: the server holds no key, so the engine cannot close a live position itself

/** A registered signer (public data only) with one live Hyperliquid position on its account. */
async function livePosition(over: { exitsOnVenue: boolean; stop: number | null; target: number | null; entry?: number; strategyId?: string }) {
  const address = "0x" + [...crypto.getRandomValues(new Uint8Array(20))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const key = await one<{ id: string }>("insert into trade_keys (user_id, kind, label, network, address, location, enabled, proven_at) values ($1,'evm_pk','Engine test key','hyperliquid:testnet',$2,'extension',true,now()) returning id", [userId, address]);
  const acct = await one<{ id: string }>("insert into accounts (user_id, venue, network, address, agent_address, trade_key_id) values ($1,'hyperliquid','testnet',$2,$2,$3) returning id", [userId, address, key!.id]);
  const pos = await one<any>(
    `insert into positions (strategy_id, account_id, mode, venue, market, side, entry_px, size, stop_px, target_px, margin_usd, opened_at, exits_on_venue)
     values ($1,$2,'live','hyperliquid','ETH','long',$3,0.01,$4,$5,25, now() - interval '1 minute', $6) returning *`,
    [over.strategyId ?? null, acct!.id, over.entry ?? 2500, over.stop, over.target, over.exitsOnVenue],
  );
  return { address, keyId: key!.id, accountId: acct!.id, pos };
}

test("a live Hyperliquid position with its exits on the exchange is never closed by the watcher; the reconciler records the exchange's fill", async () => {
  // a strategy that has used its only run and holds just this position
  const s = await one<any>("insert into strategies (user_id, draft, mode, status, runs) values ($1,$2,'live','running',1) returning *", [userId, JSON.stringify(draft())]);
  // the stop sits far above any ETH price, so a watcher that looked at it would fire
  const { address, pos } = await livePosition({ exitsOnVenue: true, stop: 1e9, target: 2e9, strategyId: s.id });
  const before = events.length;
  await watchPositions(notify);
  expect((await one<any>("select closed_at from positions where id = $1", [pos.id])).closed_at).toBeNull();
  expect((await closeRequests(pos.id)).length).toBe(0);
  expect(events.slice(before).some((e) => e.positionId === pos.id)).toBe(false);

  // the exchange's stop (at 2445) filled a little under its trigger: the engine reads the fill (public data, no key) and records it
  await q("update positions set stop_px = 2445, target_px = 2600 where id = $1", [pos.id]);
  const fill = { coin: "ETH", px: "2440.5", sz: "0.01", side: "A", time: Date.now(), startPosition: "0.01", dir: "Close Long", closedPnl: "-0.595", hash: "0x0", oid: 555, crossed: true, fee: "0.01", tid: Date.now() };
  const fills = async (_n: unknown, a: string) => (a === address ? [fill] : []) as any;
  expect(await reconcilePositions(notify, { fills }, true)).toBe(1);
  const closed = await one<any>("select * from positions where id = $1", [pos.id]);
  expect(closed.closed_at).not.toBeNull();
  expect(Number(closed.exit_px)).toBe(2440.5);
  expect(Number(closed.pnl_usd)).toBeCloseTo((2440.5 - 2500) * 0.01, 6);
  expect(events.slice(before).find((e) => e.type === "exit" && e.positionId === pos.id)).toMatchObject({ strategyId: s.id, reason: "stop" });
  expect((await fresh(s.id)).status).toBe("done"); // its run is used and nothing is open any more
  // the same fill is not counted twice
  expect(await reconcilePositions(notify, { fills }, true)).toBe(0);
}, 30_000);

test("a live position whose exits are not on the exchange: a hit stop raises one urgent close request, because only a device can sign it", async () => {
  const { pos, keyId } = await livePosition({ exitsOnVenue: false, stop: 1e9, target: null });
  const before = events.length;
  await watchPositions(notify);
  await watchPositions(notify); // the next tick does not ask again
  expect((await one<any>("select closed_at from positions where id = $1", [pos.id])).closed_at).toBeNull();
  const reqs = await closeRequests(pos.id);
  expect(reqs.length).toBe(1);
  expect(reqs[0]).toMatchObject({ status: "pending", urgent: true, source: "system", kind: "close" });
  expect(reqs[0].order.reason).toBe("stop");
  expect(reqs[0].plan).toMatch(/Only a device that holds its key can sign the close/);
  const asked = events.slice(before).filter((e) => e.type === "trade_request" && e.requestId === reqs[0].id);
  expect(asked.length).toBe(1);
  expect(asked[0]).toMatchObject({ urgent: true, kind: "close", mode: "live" });
  // turned down: the engine does not ask again at once (trade.reask_cooldown_secs)
  await rejectTrade(reqs[0].id, userId, { notify });
  await watchPositions(notify);
  expect((await closeRequests(pos.id)).length).toBe(1);
  // with the key switched off no device may be asked: the watcher reports it instead of asking
  await q("update trade_requests set decided_at = now() - interval '1 day' where id = $1", [reqs[0].id]);
  await q("update trade_keys set enabled = false where id = $1", [keyId]);
  await watchPositions(notify);
  expect((await closeRequests(pos.id)).length).toBe(1);
  await q("update positions set closed_at = now() where id = $1", [pos.id]);
}, 30_000);

test("stopping a strategy that holds a live position stops it at once and asks a device to sign the close", async () => {
  const s = await one<any>("insert into strategies (user_id, draft, mode, status) values ($1,$2,'live','running') returning *", [userId, JSON.stringify(draft())]);
  const { pos } = await livePosition({ exitsOnVenue: true, stop: 2400, target: 2600, strategyId: s.id });
  const note = await killStrategy(s.id, userId, notify);
  expect(note).toMatch(/1 live position needs a signature from a device that holds the key/);
  expect((await fresh(s.id)).status).toBe("stopped");
  expect((await one<any>("select closed_at from positions where id = $1", [pos.id])).closed_at).toBeNull();
  const [req] = await closeRequests(pos.id);
  expect((await getTrade(req.id, userId))!).toMatchObject({ kind: "close", urgent: true, status: "pending" });
  await q("update positions set closed_at = now() where id = $1", [pos.id]);
}, 30_000);

// ---- docs/WORKFLOW.md W6: branches. An action names the triggers it waits on (`when`), so one trigger
// leads to one action and another trigger to a different action.

/** Two triggers on the ETH price, one per action. `up` / `down` say which of them hold. */
function branched(o: { up: boolean; down: boolean; maxRuns?: number }) {
  const a = draft().actions[0];
  return draft({
    name: "branches", thesis: "long ETH on good news, short it on bad news",
    triggers: [
      { id: "up", signal: "p", op: o.up ? "gt" : "lt", value: o.up ? 0 : 1, label: "Good news for ETH" },
      { id: "down", signal: "p", op: o.down ? "gt" : "lt", value: o.down ? 0 : 1, label: "Bad news for ETH" },
    ],
    actions: [
      { ...a, id: "long", when: ["up"], size: { usd: 10 }, targetPct: undefined, label: "Long ETH 2x with $10" },
      { ...a, id: "short", side: "short", when: ["down"], size: { usd: 10 }, targetPct: undefined, label: "Short ETH 2x with $10" },
    ],
    limits: { budgetUsd: 40, maxPerTradeUsd: 20, maxLeverage: 3, maxRuns: o.maxRuns ?? 1 },
  });
}
const setDraft = (id: string, d: any) => q("update strategies set draft = $2 where id = $1", [id, JSON.stringify(d)]);
const actionOf = (r: any) => r.order.action.id;

test("branches: only the action whose trigger holds is asked for, its plan names that trigger, and an executed action is not asked again", async () => {
  const s = await live(branched({ up: true, down: false }));
  await tickStrategy(s, notify);
  const ev = await one<any>("select * from evaluations where strategy_id = $1", [s.id]);
  expect(ev.met).toMatchObject({ up: true, down: false });
  expect(ev.fired).toBe(true);
  let asked = await requests(s.id);
  expect(asked.length).toBe(1);
  expect(actionOf(asked[0])).toBe("long");
  expect(asked[0]).toMatchObject({ source: "strategy", kind: "open", status: "pending" });
  expect(asked[0].order.mode).toBe("live");
  expect(asked[0].plan).toMatch(/Your strategy "branches" fired: Good news for ETH\. /);
  expect(asked[0].plan).not.toMatch(/Bad news/);
  // the trigger keeps holding while the request waits: nothing stacks
  await tickStrategy(await fresh(s.id), notify);
  expect((await requests(s.id)).length).toBe(1);
  const [long] = await approve(s.id);
  // approved, not signed: no run yet, and the long is still waited on
  expect((await fresh(s.id)).action_runs ?? {}).toEqual({});
  await tickStrategy(await fresh(s.id), notify);
  expect((await requests(s.id)).length).toBe(1);
  await filled(long);
  let cur = await fresh(s.id);
  expect(cur.action_runs).toEqual({ long: 1 });
  expect(cur.runs).toBe(1);
  // the long has used its run (maxRuns 1) and its trigger still holds: it is not asked again
  await tickStrategy(cur, notify);
  await tickStrategy(await fresh(s.id), notify);
  expect((await requests(s.id)).length).toBe(1);
  // the other branch has not fired, so the strategy is not done even with nothing open
  await q("update positions set closed_at = now(), exit_px = entry_px, pnl_usd = 0 where strategy_id = $1", [s.id]);
  await watchPositions(notify);
  expect((await fresh(s.id)).status).toBe("running");

  // later the bad news comes: the short is asked for, with its own trigger in the plan, and the long still is not
  await setDraft(s.id, branched({ up: true, down: true }));
  await tickStrategy(await fresh(s.id), notify);
  asked = await requests(s.id);
  expect(asked.length).toBe(2);
  expect(actionOf(asked[1])).toBe("short");
  expect(asked[1].status).toBe("pending");
  expect(asked[1].plan).toMatch(/fired: Bad news for ETH\. /);
  expect(asked[1].plan).not.toMatch(/Good news/);
  const [short] = await approve(s.id);
  const pos = await filled(short);
  cur = await fresh(s.id);
  expect(cur.action_runs).toEqual({ long: 1, short: 1 });
  expect(cur.status).toBe("running"); // the short is still open
  await tickStrategy(cur, notify);
  expect((await requests(s.id)).length).toBe(2);
  // every action has used its runs; its short hits its stop, and only a device can close it
  await q("update positions set stop_px = entry_px * 0.5 where id = $1", [pos]); // a short: the price is far above this stop
  await watchPositions(notify);
  expect((await one<any>("select closed_at from positions where id = $1", [pos])).closed_at).toBeNull();
  expect((await closeRequests(pos))[0]).toMatchObject({ urgent: true, status: "pending", kind: "close" });
  // not done while that close waits (the executor finishes it when the signed close lands)
  expect((await fresh(s.id)).status).toBe("running");
  await closeAll(s.id);
}, 60_000);

test("branches: the hold is per action, and each action has its own runs", async () => {
  const s = await live(branched({ up: true, down: true, maxRuns: 2 }));
  await tickStrategy(s, notify);
  let asked = await requests(s.id);
  expect(asked.map(actionOf).sort()).toEqual(["long", "short"]);
  // both asked in one tick share a firing
  expect(asked[0].meta.fire).toBe(asked[1].meta.fire);
  // the long is turned down: it waits out the cool-off, the short is unaffected
  await rejectTrade(asked.find((r) => actionOf(r) === "long").id, userId, { notify });
  const [short1] = await approve(s.id);
  // while the short waits for a signature it is held; the long is cooling off
  await tickStrategy(await fresh(s.id), notify);
  expect((await requests(s.id, "pending")).length).toBe(0);
  await filled(short1!);
  expect((await fresh(s.id)).action_runs).toEqual({ short: 1 });
  // next tick: the short asks for its second run, the long is still cooling off
  await tickStrategy(await fresh(s.id), notify);
  let pending = await requests(s.id, "pending");
  expect(pending.map(actionOf)).toEqual(["short"]);
  const [short2] = await approve(s.id);
  await filled(short2!);
  // the short has used both runs; after the cool-off only the long asks
  const cool = Number(await config("trade.reask_cooldown_secs"));
  await q("update trade_requests set decided_at = now() - make_interval(secs => $2) where strategy_id = $1 and status = 'rejected'", [s.id, cool + 1]);
  await tickStrategy(await fresh(s.id), notify);
  pending = await requests(s.id, "pending");
  expect(pending.map(actionOf)).toEqual(["long"]);
  const cur = await fresh(s.id);
  expect(cur.action_runs).toEqual({ short: 2 });
  expect(cur.runs).toBe(2);
  expect(cur.status).toBe("running");
  await killStrategy(s.id, userId);
  await closeAll(s.id);
}, 60_000);

test("branches in alerts mode: each action alerts once per run, never asks, and the strategy ends when every action has", async () => {
  const s = await one<any>("insert into strategies (user_id, draft, mode, status) values ($1,$2,'alerts','running') returning *", [userId, JSON.stringify(branched({ up: true, down: false }))]);
  let before = events.length;
  await tickStrategy(s, notify);
  await tickStrategy(await fresh(s.id), notify);
  let alertsSent = events.slice(before).filter((e) => e.type === "action" && e.strategyId === s.id);
  expect(alertsSent.map((e) => [e.actionId, e.status])).toEqual([["long", "alert"]]);
  expect((await fresh(s.id)).status).toBe("running");
  await setDraft(s.id, branched({ up: true, down: true }));
  before = events.length;
  await tickStrategy(await fresh(s.id), notify);
  alertsSent = events.slice(before).filter((e) => e.type === "action" && e.strategyId === s.id);
  expect(alertsSent.map((e) => e.actionId)).toEqual(["short"]);
  const cur = await fresh(s.id);
  expect(cur.action_runs).toEqual({ long: 1, short: 1 });
  expect(cur.status).toBe("done");
  expect((await requests(s.id)).length).toBe(0);
}, 30_000);

test("without when nothing changed: both actions are asked together when every trigger holds, and not at all when one does not", async () => {
  const two = (down: boolean) => {
    const d = branched({ up: true, down });
    return { ...d, actions: d.actions.map(({ when, ...rest }: any) => rest) };
  };
  const s = await live(two(false));
  await tickStrategy(s, notify);
  expect((await one<any>("select fired from evaluations where strategy_id = $1", [s.id])).fired).toBe(false);
  expect((await requests(s.id)).length).toBe(0);
  await setDraft(s.id, two(true));
  await tickStrategy(await fresh(s.id), notify);
  const asked = await requests(s.id);
  expect(asked.map(actionOf)).toEqual(["long", "short"]);
  for (const r of asked) expect(r.plan).toMatch(/fired: Good news for ETH, Bad news for ETH\. /);
  // one firing, one run, however many of its requests execute; then it never asks again
  for (const r of await approve(s.id)) await filled(r);
  const cur = await fresh(s.id);
  expect(cur.runs).toBe(1);
  await tickStrategy(cur, notify);
  expect((await requests(s.id)).length).toBe(2);
  await killStrategy(s.id, userId);
  await closeAll(s.id);
}, 60_000);

test("a strategy close asks once per market and side, never one order across markets", async () => {
  // a strategy that holds three live positions (ETH long, BTC long, BTC short) and fires a close
  const close = { id: "c", venue: "hyperliquid", kind: "close", market: "SOL", size: { usd: 20 }, label: "Close everything" };
  const s = await live(draft({ name: "closer", actions: [close] }));
  for (const [market, side] of [["ETH", "long"], ["BTC", "long"], ["BTC", "short"]] as const) await held(acct, s.id, { market, side, usd: 10 });
  await tickStrategy(s, notify);
  const asked = (await requests(s.id)).filter((r) => r.kind === "close");
  // the action's own market (SOL) is not held, so it closes everything held: three groups, three requests
  expect(asked).toHaveLength(3);
  const groups = asked.map((r) => `${r.order.market}:${r.order.side}`).sort();
  expect(groups).toEqual(["BTC:long", "BTC:short", "ETH:long"]);
  for (const r of asked) expect(r.order.position_ids).toHaveLength(1);
  for (const r of asked) expect(r.order.mode).toBe("live");
  await closeAll(s.id);
}, 30_000);
