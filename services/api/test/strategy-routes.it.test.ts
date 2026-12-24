// The workflow routes and the two strategy chat tools (docs/WORKFLOW.md W1), against tome_test. The draft
// checks read Hyperliquid's market list (live, public); nothing here trades and no model is called.
import { test, expect, beforeAll } from "vitest";
import { q, one } from "@tome/db";
import { runTool, TOOL_DEFS } from "../src/tools.ts";
import { strategyRoutes, saveRevision } from "../src/strategy-routes.ts";
import { ensureChat, strategyContext } from "../src/chat.ts";

let userId = "", otherId = "", chatId = "", accountId = "";
const routes = strategyRoutes((res: any, code, body) => { res.code = code; res.body = JSON.parse(JSON.stringify(body)); }, async (req: any) => req.payload ?? {});

async function call(method: string, path: string, payload?: unknown, as = userId): Promise<{ code: number; body: any }> {
  const url = new URL(path, "http://x");
  for (const [m, re, h] of routes) {
    const match = url.pathname.match(re);
    if (m !== method || !match) continue;
    const res: any = {};
    await h({ url: path, payload } as any, res, { userId: as }, match);
    return res;
  }
  throw new Error(`no route ${method} ${path}`);
}

const draft = (over: Record<string, any> = {}, action: Record<string, any> = {}) => ({
  name: "ETH dip",
  thesis: "Buy ETH when it dips.",
  signals: [{ id: "px", kind: "price", label: "ETH price", params: { venue: "hyperliquid", market: "ETH" } }],
  triggers: [{ id: "t1", signal: "px", op: "lt", value: 1000, label: "ETH below $1,000" }],
  actions: [{ id: "a1", venue: "hyperliquid", kind: "open", market: "ETH", side: "long", size: { usd: 20 }, leverage: 2, stopPct: 10, targetPct: 25, label: "Long ETH 2x", ...action }],
  limits: { budgetUsd: 100, maxPerTradeUsd: 50, maxLeverage: 3, maxRuns: 1 },
  checkEverySecs: 30,
  ...over,
});

/** A strategy made the way chat makes one. */
async function make(): Promise<string> {
  const out = await runTool("draft_strategy", draft(), { userId, chatId });
  expect(out.isError).toBeFalsy();
  return (out.result as any).strategyId;
}

beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
  userId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`sr${Date.now()}`]))!.id;
  otherId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`so${Date.now()}`]))!.id;
  chatId = await ensureChat(userId);
  accountId = (await one<{ id: string }>("insert into accounts (user_id, venue, network, address) values ($1,'hyperliquid','testnet',$2) returning id", [userId, `test-${Date.now()}`]))!.id;
});

test("draft_strategy writes revision 1, and both tools are offered", async () => {
  const id = await make();
  expect(TOOL_DEFS.map((t) => t.name)).toEqual(expect.arrayContaining(["draft_strategy", "revise_strategy"]));
  const s = await one<any>("select revision, status from strategies where id = $1", [id]);
  expect(s).toMatchObject({ revision: 1, status: "draft" });
  const r = await call("GET", `/api/strategies/${id}/revisions`);
  expect(r.code).toBe(200);
  expect(r.body.current).toBe(1);
  expect(r.body.revisions).toHaveLength(1);
  expect(r.body.revisions[0]).toMatchObject({ n: 1, source: "created", note: null });
  expect(r.body.revisions[0].draft.name).toBe("ETH dip");
});

test("a bad draft is refused and nothing is saved: leverage, unknown signal, unknown market", async () => {
  const id = await make();
  // above the strategy's own limit
  const a = await call("POST", `/api/strategies/${id}/draft`, { draft: draft({}, { leverage: 5 }) });
  expect(a.code).toBe(400);
  expect(a.body.error).toBe("invalid strategy");
  expect(a.body.issues.join(" ")).toMatch(/leverage 5 above the limit 3/);
  // inside the strategy's limit but above what Hyperliquid allows on the market
  const b = await call("POST", `/api/strategies/${id}/draft`, { draft: draft({ limits: { budgetUsd: 100, maxPerTradeUsd: 50, maxLeverage: 900, maxRuns: 1 } }, { leverage: 900 }) });
  expect(b.code).toBe(400);
  expect(b.body.error).toMatch(/ETH allows at most \d+x/);
  // a trigger that watches a signal the draft does not have
  const c = await call("POST", `/api/strategies/${id}/draft`, { draft: draft({ triggers: [{ id: "t1", signal: "nope", op: "lt", value: 1, label: "x" }] }) });
  expect(c.code).toBe(400);
  expect(c.body.issues.join(" ")).toMatch(/unknown signal nope/);
  const d = await call("POST", `/api/strategies/${id}/draft`, { draft: draft({}, { market: "NOTAMARKET123" }) });
  expect(d.code).toBe(400);
  expect(d.body.error).toMatch(/not a Hyperliquid perp/);
  expect((await call("POST", `/api/strategies/${id}/draft`, {})).code).toBe(400);
  // draft_strategy runs the same checks
  const e = await runTool("draft_strategy", draft({}, { market: "NOTAMARKET123" }), { userId, chatId });
  expect(e.isError).toBe(true);
  expect((e.result as any).error).toMatch(/not a Hyperliquid perp/);
  expect((await one<any>("select revision from strategies where id = $1", [id])).revision).toBe(1);
  expect((await q("select 1 from strategy_revisions where strategy_id = $1", [id])).length).toBe(1);
}, 30_000);

test("revisions number 1, 2, 3 and restore saves the old draft as a new revision", async () => {
  const id = await make();
  const two = await call("POST", `/api/strategies/${id}/draft`, { draft: draft({}, { stopPct: 5 }), note: "Stop moved to 5%" });
  expect(two.code).toBe(200);
  expect(two.body.revision).toBe(2);
  expect(two.body.draft.actions[0].stopPct).toBe(5);
  const three = await call("POST", `/api/strategies/${id}/draft`, { draft: draft({ name: "ETH dip, tighter" }, { stopPct: 4 }) });
  expect(three.body.revision).toBe(3);
  const list = await call("GET", `/api/strategies/${id}/revisions`);
  expect(list.body.current).toBe(3);
  expect(list.body.revisions.map((r: any) => r.n)).toEqual([3, 2, 1]);
  expect(list.body.revisions.map((r: any) => r.source)).toEqual(["edit", "edit", "created"]);
  expect(list.body.revisions[1].note).toBe("Stop moved to 5%");
  expect(Object.keys(list.body.revisions[0]).sort()).toEqual(["created_at", "draft", "n", "note", "source"]);
  const first = list.body.revisions[2].draft;
  const back = await call("POST", `/api/strategies/${id}/revisions/1/restore`);
  expect(back.code).toBe(200);
  expect(back.body.revision).toBe(4);
  expect(back.body.draft).toEqual(first);
  const after = await call("GET", `/api/strategies/${id}/revisions`);
  expect(after.body.revisions[0]).toMatchObject({ n: 4, source: "restore", note: "Restored revision 1" });
  expect(after.body.revisions[0].draft).toEqual(first);
  expect(after.body.revisions).toHaveLength(4);
  expect((await one<any>("select draft, revision from strategies where id = $1", [id]))).toMatchObject({ revision: 4, draft: first });
  expect((await call("POST", `/api/strategies/${id}/revisions/99/restore`)).code).toBe(404);
}, 30_000);

test("a running strategy is not edited (409); a stopped one becomes a draft again", async () => {
  const id = await make();
  await q("update strategies set status = 'running' where id = $1", [id]);
  const a = await call("POST", `/api/strategies/${id}/draft`, { draft: draft({}, { stopPct: 5 }) });
  expect(a.code).toBe(409);
  expect(a.body.error).toMatch(/Stop it before editing/);
  expect((await call("POST", `/api/strategies/${id}/revisions/1/restore`)).code).toBe(409);
  const tool = await runTool("revise_strategy", { strategyId: id, draft: draft({}, { stopPct: 5 }), note: "Stop to 5%" }, { userId, chatId });
  expect(tool.isError).toBe(true);
  expect((tool.result as any).error).toMatch(/Ask the user to stop it first/);
  expect((await one<any>("select revision, status from strategies where id = $1", [id]))).toMatchObject({ revision: 1, status: "running" });
  await q("update strategies set status = 'stopped' where id = $1", [id]);
  expect((await call("POST", `/api/strategies/${id}/draft`, { draft: draft({}, { stopPct: 5 }) })).body.revision).toBe(2);
  expect((await one<any>("select status from strategies where id = $1", [id])).status).toBe("draft");
}, 30_000);

test("another user's strategy is 404 on every route", async () => {
  const id = await make();
  for (const [m, p, b] of [
    ["POST", `/api/strategies/${id}/draft`, { draft: draft() }],
    ["GET", `/api/strategies/${id}/revisions`, undefined],
    ["POST", `/api/strategies/${id}/revisions/1/restore`, undefined],
    ["GET", `/api/strategies/${id}/evaluations`, undefined],
    ["GET", `/api/strategies/${id}/pnl?mode=practice`, undefined],
    ["GET", `/api/strategies/${id}/activity`, undefined],
  ] as const) expect((await call(m, p, b, otherId)).code, `${m} ${p}`).toBe(404);
  await expect(saveRevision(otherId, id, draft(), { source: "chat" })).rejects.toMatchObject({ code: 404 });
  const tool = await runTool("revise_strategy", { strategyId: id, draft: draft(), note: "x" }, { userId: otherId, chatId });
  expect(tool.isError).toBe(true);
  expect(await strategyContext(otherId, id)).toBeNull();
  expect((await one<any>("select revision from strategies where id = $1", [id])).revision).toBe(1);
}, 30_000);

test("revise_strategy saves a revision of the same strategy and returns the card; the chat context names it", async () => {
  const id = await make();
  const before = (await one<{ n: number }>("select count(*)::int as n from strategies where user_id = $1", [userId]))!.n;
  const out = await runTool("revise_strategy", { strategyId: id, draft: draft({}, { targetPct: 40 }), note: "Target raised to 40%" }, { userId, chatId });
  expect(out.isError).toBeFalsy();
  expect(out.result).toMatchObject({ saved: true, strategyId: id, revision: 2 });
  expect(out.card).toMatchObject({ kind: "strategy", data: { id } });
  expect((out.card!.data as any).draft.actions[0].targetPct).toBe(40);
  expect((await one<{ n: number }>("select count(*)::int as n from strategies where user_id = $1", [userId]))!.n).toBe(before);
  expect(await one<any>("select source, note from strategy_revisions where strategy_id = $1 and n = 2", [id])).toEqual({ source: "chat", note: "Target raised to 40%" });
  const bad = await runTool("revise_strategy", { strategyId: id, draft: draft({}, { leverage: 5 }), note: "x" }, { userId, chatId });
  expect(bad.isError).toBe(true);
  const ctx = await strategyContext(userId, id);
  expect(ctx).toContain(id);
  expect(ctx).toContain('"targetPct":40');
}, 30_000);

test("a strategy stored without a revision row still lists and numbers correctly", async () => {
  const id = (await one<{ id: string }>("insert into strategies (user_id, draft, mode, status) values ($1,$2,'practice','stopped') returning id", [userId, JSON.stringify(draft())]))!.id;
  expect((await call("GET", `/api/strategies/${id}/revisions`)).body.revisions.map((r: any) => [r.n, r.source])).toEqual([[1, "created"]]);
  expect((await call("POST", `/api/strategies/${id}/draft`, { draft: draft({}, { stopPct: 6 }) })).body.revision).toBe(2);
}, 30_000);

test("pnl: one point per closed position, cumulative, practice and live kept apart", async () => {
  const id = await make();
  const empty = await call("GET", `/api/strategies/${id}/pnl?mode=practice`);
  expect(empty.body).toEqual({ mode: "practice", points: [], realisedUsd: 0, unrealisedUsd: 0, closed: 0, open: 0, feesUsd: 0, netUsd: 0 });
  const seed = async (mode: string, pnl: number | null, minsAgo: number | null, market = "ETH") =>
    q(
      `insert into positions (strategy_id, account_id, mode, venue, market, side, entry_px, size, opened_at, closed_at, exit_px, pnl_usd)
       values ($1,$2,$3,'hyperliquid',$6,'long',2000,0.01, now() - interval '3 hours', case when $5::int is null then null else now() - make_interval(mins => $5::int) end, $7, $4)`,
      [id, accountId, mode, pnl, minsAgo, market, pnl === null ? null : 2000],
    );
  const practice = [1.5, -0.75, 2.25];
  await seed("practice", practice[2]!, 10);
  await seed("practice", practice[0]!, 90);
  await seed("practice", practice[1]!, 50);
  await seed("live", -4, 20);
  await seed("live", 10, 5);
  await seed("practice", null, null); // open, priced live
  const p = await call("GET", `/api/strategies/${id}/pnl?mode=practice`);
  expect(p.code).toBe(200);
  expect(p.body.mode).toBe("practice");
  expect(p.body.closed).toBe(3);
  expect(p.body.open).toBe(1);
  expect(p.body.points.map((x: number[]) => x[1])).toEqual([1.5, 0.75, 3]);
  expect(p.body.points.map((x: number[]) => x[0])).toEqual([...p.body.points.map((x: number[]) => x[0])].sort((a, b) => a - b));
  const stored = Number((await one<any>("select sum(pnl_usd) as s from positions where strategy_id = $1 and mode = 'practice'", [id])).s);
  expect(p.body.realisedUsd).toBeCloseTo(stored, 9);
  expect(p.body.points.at(-1)[1]).toBeCloseTo(practice.reduce((a, b) => a + b, 0), 9);
  expect(typeof p.body.unrealisedUsd).toBe("number");
  const l = await call("GET", `/api/strategies/${id}/pnl?mode=live`);
  expect(l.body).toMatchObject({ mode: "live", realisedUsd: 6, unrealisedUsd: 0, closed: 2, open: 0 });
  expect(l.body.points.map((x: number[]) => x[1])).toEqual([-4, 6]);
  // no mode asked for: the strategy's own (practice here)
  expect((await call("GET", `/api/strategies/${id}/pnl`)).body.mode).toBe("practice");
  expect((await call("GET", `/api/strategies/${id}/pnl?mode=both`)).code).toBe(400);
  // an open position that cannot be priced: there is no unrealised figure, not a made-up one
  await seed("live", null, null, "NOTAMARKET123");
  const u = await call("GET", `/api/strategies/${id}/pnl?mode=live`);
  expect(u.body.unrealisedUsd).toBeNull();
  expect(u.body.open).toBe(1);
  expect(u.body.realisedUsd).toBe(6);
}, 30_000);

test("activity merges orders and trade requests, newest first, with the reason on a refused request", async () => {
  const id = await make();
  const order = (minsAgo: number, status: string) =>
    q(
      `insert into orders (strategy_id, account_id, mode, venue, market, side, size_usd, leverage, request, status, fill_px, fill_sz, created_at)
       values ($1,$2,'practice','hyperliquid','ETH','long',20,2,'{}',$3,2000.5,0.02, now() - make_interval(mins => $4::int))`,
      [id, accountId, status, minsAgo],
    );
  const request = (minsAgo: number, kind: string, status: string, result: unknown) =>
    q(
      `insert into trade_requests (user_id, source, strategy_id, kind, "order", plan, status, expires_at, result, created_at)
       values ($1,'strategy',$2,$3,$4,'plan',$5, now(), $6, now() - make_interval(mins => $7::int))`,
      [userId, id, kind, JSON.stringify({ mode: "practice", side: "long", venue: "hyperliquid", market: "ETH", leverage: 2, size_usd: 20, action: { id: `a${minsAgo}` } }), status, result === null ? null : JSON.stringify(result), minsAgo],
    );
  await order(40, "practice");
  await request(30, "open", "rejected", { ok: false, reason: "rejected by you" });
  await order(20, "practice");
  await request(10, "open", "executed", { ok: true, reason: "must not show", fill_px: 2000 });
  await request(5, "close", "expired", { ok: false, reason: "nobody answered in time" });
  const a = await call("GET", `/api/strategies/${id}/activity`);
  expect(a.code).toBe(200);
  expect(a.body.rows.map((r: any) => r.kind)).toEqual(["request", "request", "order", "request", "order"]);
  const times = a.body.rows.map((r: any) => Date.parse(r.at));
  expect(times).toEqual([...times].sort((x, y) => y - x));
  expect(a.body.rows[0]).toMatchObject({ kind: "request", request_kind: "close", market: "ETH", side: "long", size_usd: 20, leverage: 2, mode: "practice", status: "expired", reason: "nobody answered in time" });
  expect(a.body.rows[1]).toMatchObject({ request_kind: "open", status: "executed", reason: null });
  expect(a.body.rows[3]).toMatchObject({ status: "rejected", reason: "rejected by you" });
  expect(a.body.rows[2]).toMatchObject({ kind: "order", market: "ETH", side: "long", size_usd: 20, leverage: 2, status: "practice", fill_px: 2000.5, fill_sz: 0.02, mode: "practice" });
  expect(Object.keys(a.body.rows[2]).sort()).toEqual(["at", "fill_px", "fill_sz", "id", "kind", "leverage", "market", "mode", "side", "size_usd", "status"]);
  const two = await call("GET", `/api/strategies/${id}/activity?limit=2`);
  expect(two.body.rows.map((r: any) => r.request_kind)).toEqual(["close", "open"]);
});

test("evaluations: the newest `limit`, returned oldest first", async () => {
  const id = await make();
  for (let i = 1; i <= 6; i++) {
    await q("insert into evaluations (strategy_id, at, \"values\", met, fired) values ($1, now() - make_interval(mins => $2::int), $3, $4, $5)", [id, 60 - i, JSON.stringify({ px: 2000 + i }), JSON.stringify({ t1: i === 6 }), i === 6]);
  }
  const all = await call("GET", `/api/strategies/${id}/evaluations`);
  expect(all.body.rows.map((r: any) => r.values.px)).toEqual([2001, 2002, 2003, 2004, 2005, 2006]);
  expect(Object.keys(all.body.rows[0]).sort()).toEqual(["at", "fired", "met", "values"]);
  expect(all.body.rows[5]).toMatchObject({ met: { t1: true }, fired: true });
  const three = await call("GET", `/api/strategies/${id}/evaluations?limit=3`);
  expect(three.body.rows.map((r: any) => r.values.px)).toEqual([2004, 2005, 2006]);
  // the cap is a config row, and a limit nobody can read falls back to the default
  await q("update config set value = '4' where key = 'strategy.evaluations_max'");
  try { expect((await call("GET", `/api/strategies/${id}/evaluations?limit=999999`)).body.rows.map((r: any) => r.values.px)).toEqual([2003, 2004, 2005, 2006]); }
  finally { await q("update config set value = '1000' where key = 'strategy.evaluations_max'"); }
  expect((await call("GET", `/api/strategies/${id}/evaluations?limit=abc`)).body.rows).toHaveLength(6);
});
