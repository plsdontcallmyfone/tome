// The trading side of the widgets (docs/WIDGETS.md) through a real API process (its own port, tome_test,
// every loop off) plus the tools in this process: the ticket only ever makes a pending trade request, a
// watch only ever alerts, and the portfolio never mixes practice with live.
// Live Hyperliquid prices, as the other suites here; no model call.
// Run: TOME_DATABASE_URL=postgres:///tome_test npx vitest run test/widget-trade.it.test.ts
import { test, expect, beforeAll, afterAll } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { q, one, config } from "@tome/db";
import { StrategyDraft } from "@tome/core";
import { pnlUsd } from "@tome/executor";
import { allToolDefs, runTool } from "../src/tools.ts";
import { placeTicket, TicketError, searchPerps, WATCH_ALERTS_ONLY } from "../src/widget-trade.ts";
import { ensureChat } from "../src/chat.ts";

const PORT = 12238;
const BASE = `http://127.0.0.1:${PORT}`;
const stamp = Date.now().toString(36);
const NAME = `wtr_${stamp}`.slice(0, 24), OTHER = `wts_${stamp}`.slice(0, 24);
let api: ChildProcess;
let userId = "", otherId = "", chatId = "";

async function call(who: string | null, method: string, route: string, body?: unknown): Promise<{ status: number; json: any }> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (who) headers["x-tome-user"] = who;
  const r = await fetch(BASE + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => null) };
}
const count = async (sql: string, args: unknown[]) => (await one<{ n: number }>(`select count(*)::int as n from ${sql}`, args))!.n;
const pending = (u = userId) => count("trade_requests where user_id = $1 and status = 'pending'", [u]);
const orders = (u = userId) => count("orders o join accounts a on a.id = o.account_id where a.user_id = $1", [u]);
const ticket = (over: Record<string, unknown> = {}) => ({ venue: "hyperliquid", market: "ETH", side: "long", sizeUsd: 20, leverage: 2, stopPct: 10, targetPct: 25, mode: "practice", ...over });
const noDashes = (s: string) => ![...s].some((c) => c.charCodeAt(0) === 0x2013 || c.charCodeAt(0) === 0x2014);

beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
  // its own process group, so the whole tree is stopped by id afterwards
  api = spawn("npx", ["tsx", "src/server.ts"], {
    cwd: path.join(import.meta.dirname, ".."),
    env: { ...process.env, TOME_API_PORT: String(PORT), TOME_DEV_AUTH: "1", TOME_ENGINE: "0", TOME_IDEAS: "0", TOME_COACH: "0", TOME_AGENTS: "0", TOME_SETTLE: "0", TOME_TELEGRAM: "0", TOME_RECEIPTS: "0", TOME_TELEGRAM_ENV: "/nonexistent/telegram.env" },
    stdio: "ignore",
    detached: true,
  });
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`${BASE}/api/health`)).ok) break; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
    if (i === 119) throw new Error("the API did not start");
  }
  userId = (await call(NAME, "GET", "/api/me")).json.user.id;
  otherId = (await call(OTHER, "GET", "/api/me")).json.user.id;
  chatId = await ensureChat(userId);
}, 90_000);
afterAll(async () => {
  if (api?.pid) { try { process.kill(-api.pid); } catch { api.kill(); } }
});

test("the tools are offered, say when to use them, and carry no dashes", () => {
  const defs = allToolDefs();
  const quick = defs.find((t) => t.name === "quick_trade"), watch = defs.find((t) => t.name === "watch");
  expect(quick?.description).toMatch(/by hand or asks for a ticket/);
  expect(quick?.description).toMatch(/places nothing/);
  expect(watch?.description).toMatch(/without trading/);
  expect(noDashes(JSON.stringify([quick, watch]))).toBe(true);
});

test("quick_trade shows a ticket with unset fields null, and places and asks nothing", async () => {
  const out = await runTool("quick_trade", { market: "eth", side: "short", leverage: 3 }, { userId, chatId });
  expect(out.isError ?? false, JSON.stringify(out.result)).toBe(false);
  // no mode given: the default (live by default, owner 2026-12-25); this user has no wallet on, so practice and why
  expect(out.card).toEqual({ kind: "ticket", data: { market: "ETH", side: "short", sizeUsd: null, leverage: 3, stopPct: null, targetPct: null, mode: "practice", modeNote: "Practice, because no wallet is switched on for Hyperliquid. Turn one on in Keys." } });
  expect((out.result as any).note).toMatch(/NOTHING HAS TRADED/);
  expect(await count("trade_requests where user_id = $1", [userId])).toBe(0);
  expect(await orders()).toBe(0);
  const bad = await runTool("quick_trade", { market: "NOTAMARKET123" }, { userId, chatId });
  expect(bad.isError).toBe(true);
  expect(bad.card).toBeUndefined();
}, 30_000);

test("ticket-info: slippage from config, the user's own leverage rule and account limit, null when unset", async () => {
  const r = await call(NAME, "GET", "/api/trades/ticket-info");
  expect(r.status).toBe(200);
  expect(r.json).toEqual({
    slippageBps: { practice: Number(await config("hl.practice_slippage_bps")), live: Number(await config("hl.max_slippage_bps")) },
    userMaxLeverage: null,
    maxExposureUsd: (await config<number | null>("limits.account_max_exposure_usd")) ?? null,
    cashUsd: expect.any(Number),
    equityUsd: expect.any(Number),
    practiceFeeBps: Number(await config("fees.practice_hl_taker_bps")),
  });
  await q("insert into user_rules (user_id, rules) values ($1,$2) on conflict (user_id) do update set rules = excluded.rules", [otherId, JSON.stringify({ maxLeverage: 4 })]);
  expect((await call(OTHER, "POST", "/api/limits", { maxExposureUsd: 250 })).status).toBe(200);
  expect((await call(OTHER, "GET", "/api/trades/ticket-info")).json).toMatchObject({ userMaxLeverage: 4, maxExposureUsd: 250 });
  expect((await call(null, "GET", "/api/trades/ticket-info")).status).toBe(401);
}, 30_000);

test("POST /api/trades makes exactly one pending request, source ticket, and no order", async () => {
  const r = await call(NAME, "POST", "/api/trades", ticket());
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  expect(r.json.id).toBe(r.json.request.id);
  expect(r.json.request).toMatchObject({ source: "ticket", kind: "open", status: "pending", strategyId: null, order: { venue: "hyperliquid", mode: "practice", market: "ETH", side: "long", size_usd: 20, leverage: 2 }, exits: { stop_pct: 10, target_pct: 25 } });
  expect(r.json.request.quote.px).toBeGreaterThan(0);
  expect(noDashes(r.json.request.plan)).toBe(true);
  expect(await pending()).toBe(1);
  expect(await count("trade_requests where user_id = $1", [userId])).toBe(1);
  expect(await orders()).toBe(0);
  expect(await count("positions p join accounts a on a.id = p.account_id where a.user_id = $1", [userId])).toBe(0);
  // it is the normal trade request: the same card data the trade routes serve, and the bell hears of it
  const same = await call(NAME, "GET", `/api/trades/${r.json.id}`);
  expect(same.json).toMatchObject({ id: r.json.id, source: "ticket", status: "pending" });
  expect((await call(OTHER, "GET", `/api/trades/${r.json.id}`)).status).toBe(404);
  await new Promise((res) => setTimeout(res, 300));
  expect(await count("notifications where user_id = $1 and kind = 'trade' and title = 'Approve this practice trade?'", [userId])).toBe(1);
  // optional exits may be left out or null
  const bare = await call(NAME, "POST", "/api/trades", ticket({ stopPct: null, targetPct: undefined, side: "short" }));
  expect(bare.status, JSON.stringify(bare.json)).toBe(200);
  expect(bare.json.request.exits).toMatchObject({ stop_pct: null, target_pct: null });
  expect(await orders()).toBe(0);
}, 30_000);

test("POST /api/trades answers 400 on bad input and on a limit, and asks nothing", async () => {
  const before = await pending();
  for (const bad of [ticket({ venue: "solana" }), ticket({ sizeUsd: -1 }), ticket({ side: "up" }), ticket({ leverage: undefined }), ticket({ network: "mainnet" }), ticket({ market: "NOTAMARKET123" }), ticket({ leverage: 900 }), ticket({ privateKey: "x" })]) {
    const r = await call(NAME, "POST", "/api/trades", bad);
    expect(r.status, JSON.stringify(bad)).toBe(400);
    expect(typeof r.json.error).toBe("string");
  }
  // the user's own account limit: at most $10 of open positions, and this ticket is $40
  expect((await call(NAME, "POST", "/api/limits", { maxExposureUsd: 10 })).status).toBe(200);
  const r = await call(NAME, "POST", "/api/trades", ticket());
  expect(r.status).toBe(400);
  expect(r.json).toMatchObject({ limit: "account" });
  expect(r.json.error).toMatch(/above your limit of \$10\.00/);
  expect(await pending()).toBe(before);
  expect(await orders()).toBe(0);
  expect((await call(NAME, "POST", "/api/limits", { maxExposureUsd: null })).status).toBe(200);
  expect((await call(null, "POST", "/api/trades", ticket())).status).toBe(401);
}, 60_000);

test("a live ticket goes to Hyperliquid mainnet: refused on a network the venue does not trade on, and without a key that is switched on", async () => {
  const before = await count("trade_requests where user_id = $1 and status in ('pending','approved','executed')", [userId]);
  await expect(placeTicket(userId, ticket({ mode: "live" }), { hlNetwork: async () => "devnet" })).rejects.toThrow(/run on mainnet, not devnet/);
  await expect(placeTicket(userId, ticket({ mode: "live" }), { hlNetwork: async () => "devnet" })).rejects.toBeInstanceOf(TicketError);
  // on mainnet (the default since 2026-12-25) the executor's own refusal stands: no registered key, no request
  const r = await call(NAME, "POST", "/api/trades", ticket({ mode: "live" }));
  expect(r.status).toBe(400);
  expect(await count("trade_requests where user_id = $1 and status in ('pending','approved','executed')", [userId])).toBe(before);
  expect(await orders()).toBe(0);
}, 30_000);

test("perp: the contract's fields, basis from mark and oracle, 404 for a coin that is not listed", async () => {
  const r = await call(NAME, "GET", "/api/market/perp?coin=ETH");
  expect(r.status).toBe(200);
  expect(Object.keys(r.json).sort()).toEqual(["basisPct", "change24hPct", "coin", "fundingPctPerHour", "mark", "maxLeverage", "mid", "openInterestUsd", "oracle", "source", "volume24hUsd"]);
  expect(r.json.coin).toBe("ETH");
  expect(r.json.mark).toBeGreaterThan(0);
  expect(r.json.basisPct).toBeCloseTo(((r.json.mark - r.json.oracle) / r.json.oracle) * 100, 9);
  expect(r.json.source).toMatch(/^hyperliquid /);
  const no = await call(NAME, "GET", "/api/market/perp?coin=NOTAMARKET123");
  expect(no.status).toBe(404);
  expect(typeof no.json.error).toBe("string");
  expect((await call(NAME, "GET", "/api/market/perp")).status).toBe(400);
}, 30_000);

test("search: prefix matches before substring matches, each by volume, within the configured limit", async () => {
  const r = await call(NAME, "GET", "/api/market/search?q=et&limit=5");
  expect(r.status).toBe(200);
  expect(r.json.rows.length).toBeGreaterThan(0);
  expect(r.json.rows.length).toBeLessThanOrEqual(5);
  expect(Object.keys(r.json.rows[0]).sort()).toEqual(["coin", "mark", "maxLeverage", "volume24hUsd"]);
  expect(r.json.rows.every((x: any) => x.coin.toUpperCase().includes("ET"))).toBe(true);
  expect((await call(NAME, "GET", "/api/market/search?q=&limit=100000")).json.rows.length).toBe(Number(await config("market.search_max")));
  expect((await call(NAME, "GET", "/api/market/search?q=zzzzzzzzzz")).json.rows).toEqual([]);
  // the ordering itself, on fixed data
  const m = (coin: string, dayVolumeUsd: number) => ({ coin, mark: 1, mid: 1, oracle: 1, fundingHourly: 0, openInterestUsd: 0, dayVolumeUsd, prevDayPx: 1, change24hPct: 0, maxLeverage: 5, szDecimals: 2 });
  const rows = searchPerps([m("WBTC", 900), m("BTC", 50), m("BTCDOM", 70), m("xyz:BTCX", 60), m("ETH", 1000)], "btc", 10);
  expect(rows.map((x) => x.coin)).toEqual(["BTCDOM", "xyz:BTCX", "BTC", "WBTC"]);
  expect(searchPerps([m("A", 1), m("B", 3), m("C", 2)], "", 2).map((x) => x.coin)).toEqual(["B", "C"]);
}, 30_000);

test("candles: closes as before, and open, high, low, close with full=1", async () => {
  const closes = await call(NAME, "GET", "/api/market/candles?coin=ETH&range=1W");
  expect(closes.status).toBe(200);
  expect(closes.json.points.length).toBeGreaterThan(10);
  expect(closes.json.points.every((p: number[]) => p.length === 2)).toBe(true);
  const full = await call(NAME, "GET", "/api/market/candles?coin=ETH&range=1W&full=1");
  expect(full.status).toBe(200);
  expect(full.json).toMatchObject({ coin: "ETH", range: "1W" });
  expect(full.json.points.length).toBeGreaterThan(10);
  for (const [t, o, h, l, c] of full.json.points as number[][]) {
    expect(t).toBeGreaterThan(1e12);
    expect(h).toBeGreaterThanOrEqual(Math.max(o!, c!));
    expect(l).toBeLessThanOrEqual(Math.min(o!, c!));
  }
  expect(full.json.points.every((p: number[]) => p.length === 5)).toBe(true);
}, 30_000);

test("watch: the tool saves a draft with watch true and no actions, and start refuses practice and live", async () => {
  const input = { name: "ETH above zero", signal: { id: "p", kind: "price", label: "ETH price", params: { market: "ETH" } }, trigger: { op: "gt", value: 0, label: "ETH above $0" }, frequency: "once" };
  const out = await runTool("watch", input, { userId, chatId });
  expect(out.isError ?? false, JSON.stringify(out.result)).toBe(false);
  const card = out.card as any;
  expect(card.kind).toBe("watch");
  expect(card.data.draft).toMatchObject({ name: "ETH above zero", watch: true, actions: [], triggers: [{ id: "t1", signal: "p", op: "gt", value: 0, label: "ETH above $0" }], limits: { maxRuns: 1 } });
  expect(card.data.draft.signals).toHaveLength(1);
  expect(StrategyDraft.safeParse(card.data.draft).success).toBe(true);
  const id = card.data.id as string;
  expect(await one("select mode, status, runs from strategies where id = $1 and user_id = $2", [id, userId])).toEqual({ mode: "alerts", status: "draft", runs: 0 });
  // every time: the cap is the config row
  const many = (await runTool("watch", { ...input, frequency: "every_time" }, { userId, chatId })).card as any;
  expect(many.data.draft.limits.maxRuns).toBe(Number(await config("watch.every_time_max_runs")));
  // a watch that cannot be read is not saved
  const bad = await runTool("watch", { ...input, trigger: { op: "gt", label: "no value" } }, { userId, chatId });
  expect(bad.isError).toBe(true);
  for (const mode of ["practice", "live"]) {
    const r = await call(NAME, "POST", `/api/strategies/${id}/start`, { mode });
    expect(r.status).toBe(400);
    expect(r.json.error).toBe(WATCH_ALERTS_ONLY);
    expect((await one<any>("select status from strategies where id = $1", [id])).status).toBe("draft");
  }
  // alerts is the one mode it runs in; started again, it counts from zero
  await q("update strategies set runs = 1, status = 'done' where id = $1", [id]);
  const ok = await call(NAME, "POST", `/api/strategies/${id}/start`, { mode: "alerts" });
  expect(ok.status, JSON.stringify(ok.json)).toBe(200);
  expect(await one("select mode, status, runs from strategies where id = $1", [id])).toEqual({ mode: "alerts", status: "running", runs: 0 });
  expect((await call(NAME, "POST", `/api/strategies/${id}/stop`)).status).toBe(200);
  expect(await count("trade_requests where strategy_id = $1", [id])).toBe(0);
  // an ordinary strategy keeps its runs on a start, and still starts in practice
  const plain = await one<{ id: string }>("insert into strategies (user_id, draft, mode, status, runs) values ($1,$2,'practice','stopped',1) returning id", [userId, JSON.stringify({
    name: "plain", thesis: "long ETH", signals: [input.signal], triggers: [{ id: "t", signal: "p", op: "lt", value: 0, label: "ETH below $0" }],
    actions: [{ id: "a", venue: "hyperliquid", kind: "open", market: "ETH", side: "long", size: { usd: 5 }, leverage: 1, label: "Long ETH" }], limits: { budgetUsd: 5, maxPerTradeUsd: 5, maxLeverage: 1, maxRuns: 2 },
  })]);
  expect((await call(NAME, "POST", `/api/strategies/${plain!.id}/start`, { mode: "practice" })).status).toBe(200);
  expect(await one("select status, runs from strategies where id = $1", [plain!.id])).toEqual({ status: "running", runs: 1 });
  await call(NAME, "POST", `/api/strategies/${plain!.id}/stop`);
}, 60_000);

test("portfolio: practice and live are separate, sums match the seeded positions, one-off trades are included", async () => {
  const who = `wtp_${stamp}`.slice(0, 24);
  const uid = (await call(who, "GET", "/api/me")).json.user.id as string;
  expect((await call(who, "GET", "/api/portfolio?mode=practice")).json).toEqual({ mode: "practice", realisedUsd: 0, unrealisedUsd: 0, closed: 0, points: [], open: [], activity: [], cashUsd: Number(await config("practice.starting_usd")), equityUsd: Number(await config("practice.starting_usd")) });
  const acct = (await one<{ id: string }>("insert into accounts (user_id, venue, network, address) values ($1,'hyperliquid','testnet','practice') returning id", [uid]))!.id;
  // live is mainnet only (Live = mainnet): live rows sit on a mainnet account
  const liveAcct = (await one<{ id: string }>("insert into accounts (user_id, venue, network, address) values ($1,'hyperliquid','mainnet','0x4444444444444444444444444444444444444444') returning id", [uid]))!.id;
  const strat = (await one<{ id: string }>("insert into strategies (user_id, draft, mode, status) values ($1,$2,'practice','stopped') returning id", [uid, JSON.stringify({ name: "Seeded strategy" })]))!.id;
  const seed = (mode: string, strategyId: string | null, pnl: number | null, minsAgo: number | null, o: { market?: string; side?: string; stop?: number | null; acct?: string } = {}) =>
    q(
      `insert into positions (strategy_id, account_id, mode, venue, market, side, entry_px, size, stop_px, opened_at, closed_at, exit_px, pnl_usd)
       values ($1,$2,$3,'hyperliquid',$6,$7,2000,0.01,$8, now() - interval '3 hours', case when $5::int is null then null else now() - make_interval(mins => $5::int) end, $9, $4)`,
      [strategyId, o.acct ?? (mode === "live" ? liveAcct : acct), mode, pnl, minsAgo, o.market ?? "ETH", o.side ?? "long", o.stop ?? null, pnl === null ? null : 2000],
    );
  await seed("practice", strat, 2.25, 10);
  await seed("practice", null, 1.5, 90); // a one-off trade: no strategy
  await seed("practice", strat, -0.75, 50);
  await seed("live", null, -4, 20);
  await seed("live", strat, 10, 5);
  // an older live position on testnet: real money is mainnet only, so the live view leaves it out
  await seed("live", null, 100, 30, { acct });
  await seed("practice", strat, null, null, { stop: 1500 });
  await seed("practice", null, null, null, { side: "short" });
  await q("insert into orders (strategy_id, account_id, mode, venue, market, side, size_usd, leverage, request, status, fill_px, fill_sz) values ($1,$2,'practice','hyperliquid','ETH','long',20,2,'{}','practice',2000,0.01), (null,$3,'live','hyperliquid','ETH','short',30,3,'{}','filled',2000,0.015)", [strat, acct, liveAcct]);
  await q(`insert into trade_requests (user_id, source, strategy_id, kind, "order", plan, status, expires_at, result) values ($1,'ticket',null,'open',$2,'by hand','rejected', now(), $3)`, [uid, JSON.stringify({ venue: "hyperliquid", mode: "practice", market: "SOL", side: "long", size_usd: 15, leverage: 1 }), JSON.stringify({ ok: false, reason: "you said no" })]);

  const p = await call(who, "GET", "/api/portfolio?mode=practice");
  expect(p.status).toBe(200);
  expect(Object.keys(p.json).sort()).toEqual(["activity", "cashUsd", "closed", "equityUsd", "mode", "open", "points", "realisedUsd", "unrealisedUsd"]);
  // seeded rows carry no cost_usd (never charged), so the cash stays at the start and they add nothing to equity
  expect(p.json.cashUsd).toBe(Number(await config("practice.starting_usd")));
  expect(p.json).toMatchObject({ mode: "practice", closed: 3 });
  expect(p.json.points.map((x: number[]) => x[1])).toEqual([1.5, 0.75, 3]);
  expect(p.json.realisedUsd).toBeCloseTo(3, 9);
  expect(p.json.realisedUsd).toBeCloseTo(Number((await one<any>("select sum(p.pnl_usd) as s from positions p join accounts a on a.id = p.account_id where a.user_id = $1 and p.mode = 'practice'", [uid])).s), 9);
  expect(p.json.open).toHaveLength(2);
  const withStrat = p.json.open.find((x: any) => x.strategyId === strat), oneOff = p.json.open.find((x: any) => x.strategyId === null);
  expect(Object.keys(withStrat).sort()).toEqual(["entryPx", "id", "market", "markPx", "openedAt", "side", "size", "stopPx", "strategyId", "strategyName", "targetPx", "unrealisedUsd"].sort());
  expect(withStrat).toMatchObject({ strategyName: "Seeded strategy", market: "ETH", side: "long", size: 0.01, entryPx: 2000, stopPx: 1500, targetPx: null });
  expect(oneOff).toMatchObject({ strategyName: null, side: "short", stopPx: null });
  // each open position is priced from the venue, and the total is their sum
  for (const o of p.json.open) expect(o.unrealisedUsd).toBeCloseTo(pnlUsd(o.side, o.entryPx, o.markPx, o.size), 9);
  expect(p.json.unrealisedUsd).toBeCloseTo(withStrat.unrealisedUsd + oneOff.unrealisedUsd, 9);
  // activity: this mode's orders and requests only, newest first, each with its strategy
  expect(p.json.activity.map((a: any) => [a.kind, a.mode, a.market, a.strategyId, a.strategyName])).toEqual(expect.arrayContaining([["order", "practice", "ETH", strat, "Seeded strategy"], ["request", "practice", "SOL", null, null]]));
  expect(p.json.activity).toHaveLength(2);
  expect(p.json.activity.find((a: any) => a.kind === "request")).toMatchObject({ status: "rejected", reason: "you said no", size_usd: 15, request_kind: "open" });
  expect(p.json.activity.every((a: any) => a.mode === "practice")).toBe(true);

  const l = await call(who, "GET", "/api/portfolio?mode=live");
  expect(l.json).toMatchObject({ mode: "live", realisedUsd: 6, unrealisedUsd: 0, closed: 2, open: [], cashUsd: null, equityUsd: null });
  expect(l.json.points.map((x: number[]) => x[1])).toEqual([-4, 6]);
  expect(l.json.activity.map((a: any) => [a.kind, a.mode, a.side, a.strategyId])).toEqual([["order", "live", "short", null]]);

  // an open position that cannot be priced: no figure for it, and none for the total
  await seed("live", null, null, null, { market: "NOTAMARKET123" });
  // the chat tool answers with the same figures, and its card says which mode they are
  const tool: any = await runTool("my_portfolio", { mode: "live" }, { userId: uid, chatId });
  expect(tool.card).toMatchObject({ kind: "portfolio", data: { mode: "live", closed: 2, realisedUsd: 6, unrealisedUsd: null } });
  expect(tool.result.points).toBeUndefined();
  const u = await call(who, "GET", "/api/portfolio?mode=live");
  expect(u.json.unrealisedUsd).toBeNull();
  expect(u.json.open).toHaveLength(1);
  expect(u.json.open[0]).toMatchObject({ market: "NOTAMARKET123", markPx: null, unrealisedUsd: null });
  expect(u.json.realisedUsd).toBe(6);

  // no mode asked: the user's default, practice here (no wallet switched on)
  expect((await call(who, "GET", "/api/portfolio")).json.mode).toBe("practice");
  expect(tool.card.data.wallets).toEqual([]);
  expect((await call(who, "GET", "/api/portfolio?mode=both")).status).toBe(400);
  // somebody else sees none of it
  expect((await call(OTHER, "GET", "/api/portfolio?mode=practice")).json).toMatchObject({ realisedUsd: 0, closed: 0, open: [], activity: [] });
  expect((await call(null, "GET", "/api/portfolio?mode=practice")).status).toBe(401);
}, 60_000);
