// Workflow polish, lane W1 (docs/WORKFLOW-POLISH.md): the shapes the workflow page and the list read, against a
// real API on 12236 and a tome_test database. Nothing trades and no model is called. The candle checks read
// Hyperliquid testnet (public); they skip with a note when it does not answer.
import { test, expect, beforeAll, afterAll } from "vitest";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { q, one } from "@tome/db";
import { addLiveHlKey } from "./live-key.ts";

const PORT = 12236;
const BASE = `http://127.0.0.1:${PORT}`;
const NAME = `w1_${Date.now().toString(36)}`.slice(0, 24);
let api: ChildProcess;
let userId = "", accountId = "";

async function call(method: string, route: string, body?: unknown): Promise<{ status: number; json: any }> {
  const r = await fetch(BASE + route, { method, headers: { "content-type": "application/json", "x-tome-user": NAME }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, json: text ? JSON.parse(text) : null };
}

const draft = (over: Record<string, any> = {}) => ({
  name: "ETH dip", thesis: "Buy ETH when it dips.",
  signals: [{ id: "px", kind: "price", label: "ETH price", params: { venue: "hyperliquid", market: "ETH" } }],
  triggers: [{ id: "t1", signal: "px", op: "lt", value: 1000, label: "ETH below $1,000" }],
  actions: [{ id: "a1", venue: "hyperliquid", kind: "open", market: "ETH", side: "long", size: { usd: 20 }, leverage: 2, stopPct: 10, label: "Long ETH 2x" }],
  limits: { budgetUsd: 100, maxPerTradeUsd: 50, maxLeverage: 3, maxRuns: 2, dailyLossUsd: 30 },
  checkEverySecs: 60,
  ...over,
});
const make = async (d: unknown, status = "draft", mode = "alerts") =>
  (await one<{ id: string }>("insert into strategies (user_id, draft, mode, status) values ($1,$2,$3,$4) returning id", [userId, JSON.stringify(d), mode, status]))!.id;
/** A closed live position and its orders with the builder fee each recorded, as a fill and a close would have left them. */
async function closedPosition(strategyId: string, pnl: number, cost: number, fees: number[]) {
  const p = (await one<{ id: string }>(
    `insert into positions (strategy_id, account_id, mode, venue, market, side, entry_px, size, margin_usd, cost_usd, closed_at, exit_px, pnl_usd)
     values ($1,$2,'live','hyperliquid','ETH','long',100,1,$3,$3,now(),110,$4) returning id`, [strategyId, accountId, cost, pnl],
  ))!.id;
  for (const f of fees) {
    await q(`insert into orders (strategy_id, account_id, mode, venue, market, side, size_usd, leverage, request, status, fill_px, fill_sz, fee_builder)
             values ($1,$2,'live','hyperliquid','ETH','long',$3,1,'{}','filled',100,1,$4)`, [strategyId, accountId, cost, f]);
  }
  return p;
}

beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
  api = spawn("npx", ["tsx", "src/server.ts"], {
    cwd: path.join(import.meta.dirname, ".."),
    env: { ...process.env, TOME_API_PORT: String(PORT), TOME_DEV_AUTH: "1", TOME_ENGINE: "0", TOME_IDEAS: "0", TOME_COACH: "0", TOME_AGENTS: "0", TOME_SETTLE: "0", TOME_TELEGRAM: "0", TOME_RECEIPTS: "0" },
    stdio: "ignore",
  });
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`${BASE}/api/health`)).ok) break; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
    if (i === 119) throw new Error("the API did not start");
  }
  userId = (await call("GET", "/api/me")).json.user.id;
  accountId = (await one<{ id: string }>("insert into accounts (user_id, venue, network, address) values ($1,'hyperliquid','testnet',$2) returning id", [userId, `w1-${Date.now()}`]))!.id;
  await addLiveHlKey(userId);
}, 90_000);
afterAll(() => { api?.kill(); });

test("GET /api/strategies/:id: pending carries actionId; spend, lastCheckedAt and refusal are there", async () => {
  const id = await make(draft(), "running");
  await q("update strategies set last_eval_at = now(), runs = 1 where id = $1", [id]);
  await q(`insert into trade_requests (user_id, source, strategy_id, kind, "order", plan, expires_at) values ($1,'strategy',$2,'open',$3,'p', now() + interval '2 minutes')`,
    [userId, id, JSON.stringify({ mode: "live", market: "ETH", action: { id: "a1" } })]);
  let r = await call("GET", `/api/strategies/${id}`);
  expect(r.status).toBe(200);
  expect(r.json.pending).toEqual([{ id: expect.any(String), actionId: "a1" }]);
  expect(r.json.spend).toEqual({ budgetUsd: 100, perTradeUsd: 50, maxRuns: 2, runs: 1, dailyLossUsd: 30, expiresAt: null, checkEverySecs: 60, usedUsd: 0 });
  expect(Date.parse(r.json.lastCheckedAt)).toBeGreaterThan(Date.now() - 60_000);
  expect(r.json.refusal).toBeNull();
  expect("refusal" in r.json.strategy).toBe(false);
  await q("update strategies set refusal = $2 where id = $1", [id, JSON.stringify({ actionId: "a1", reason: "cash", message: "You have $1.00 on Hyperliquid. Deposit or size down.", cashUsd: 1, neededUsd: 20, at: new Date().toISOString() })]);
  r = await call("GET", `/api/strategies/${id}`);
  expect(r.json.refusal).toMatchObject({ actionId: "a1", reason: "cash", cashUsd: 1, neededUsd: 20 });
});

test("start live refuses when the first open is more than the venue's balance can pay; an edit clears a refusal", async () => {
  // the funded test wallet holds millions, so a first trade of ten billion cannot fit
  const huge = 1e10;
  const id = await make(draft({ actions: [{ ...draft().actions[0], size: { usd: huge } }], limits: { budgetUsd: huge, maxPerTradeUsd: huge, maxLeverage: 3, maxRuns: 2 } }));
  const r = await call("POST", `/api/strategies/${id}/start`, { mode: "live" });
  expect(r.status, JSON.stringify(r.json)).toBe(400);
  expect(r.json).toMatchObject({ neededUsd: huge });
  expect(r.json.cashUsd).toBeGreaterThan(0);
  expect(r.json.error).toMatch(/^You have \$[\d.]+ on Hyperliquid and its first trade needs \$10000000000\.00\. Deposit or size down\.$/);
  expect((await call("POST", `/api/strategies/${id}/draft`, { draft: draft() })).status).toBe(200);
  await q("update strategies set refusal = '{\"reason\":\"cash\"}' where id = $1", [id]);
  const ok = await call("POST", `/api/strategies/${id}/start`, { mode: "live" });
  expect(ok.status, JSON.stringify(ok.json)).toBe(200);
  expect((await one<any>("select refusal from strategies where id = $1", [id])).refusal).toBeNull();
  await call("POST", `/api/strategies/${id}/stop`, { close: false });
  await q("update strategies set refusal = '{\"reason\":\"limit\"}' where id = $1", [id]);
  expect((await call("POST", `/api/strategies/${id}/draft`, { draft: draft({ name: "ETH dip 2" }) })).status).toBe(200);
  expect((await one<any>("select refusal from strategies where id = $1", [id])).refusal).toBeNull();
}, 30_000);

test("stop {close: false} keeps positions open; {close: true} and no body ask to close them", async () => {
  const id = await make(draft(), "running");
  const pos = (await one<{ id: string }>("insert into positions (strategy_id, account_id, mode, venue, market, side, entry_px, size, margin_usd) values ($1,$2,'live','hyperliquid','ETH','long',100,0.1,5) returning id", [id, accountId]))!.id;
  expect((await call("POST", `/api/strategies/${id}/stop`, { close: "no" })).status).toBe(400);
  const r = await call("POST", `/api/strategies/${id}/stop`, { close: false });
  expect(r.status).toBe(200);
  expect(r.json).toMatchObject({ closed: false, detail: expect.stringMatching(/stopped watching/) });
  expect((await one<any>("select status from strategies where id = $1", [id])).status).toBe("stopped");
  expect((await one<any>("select closed_at from positions where id = $1", [pos])).closed_at).toBeNull();
  const r2 = await call("POST", `/api/strategies/${id}/stop`);
  expect(r2.json.closed).toBe(true);
}, 30_000);

test("pnl gains feesUsd (the builder fees recorded on its orders) and netUsd", async () => {
  const id = await make(draft(), "stopped");
  await closedPosition(id, 10, 50, [0.5, 0.25]);
  const r = await call("GET", `/api/strategies/${id}/pnl`);
  expect(r.status).toBe(200);
  expect(r.json).toMatchObject({ mode: "live", realisedUsd: 10, unrealisedUsd: 0, feesUsd: 0.75, netUsd: 9.25 });
  // nothing recorded: no figure rather than a guess
  const bare = await make(draft(), "stopped");
  const none = await call("GET", `/api/strategies/${bare}/pnl`);
  expect(none.json).toMatchObject({ feesUsd: null, netUsd: null });
});

test("GET /api/strategies: description, assets, holdings, P&L after fees, and q / status / sort", async () => {
  const a = await make(draft({ name: "Alpha list" }), "stopped");
  await closedPosition(a, 10, 50, [0.5, 0.25]);
  const b = await make({
    name: "Beta news", thesis: "News trades.",
    signals: [{ id: "x", kind: "x_posts", label: "AP posts", params: { handle: "AP" } }],
    triggers: [
      { id: "good", signal: "x", op: "sentiment_positive", subject: "Anthropic", label: "Good news for Anthropic?" },
      { id: "bad", signal: "x", op: "sentiment_negative", subject: "Anthropic", label: "Bad news for Anthropic?" },
    ],
    actions: [
      { id: "y", venue: "hyperliquid", kind: "buy", market: "outcome:2949:yes", size: { usd: 5 }, when: ["good"], label: "Buy yes" },
      { id: "s", venue: "hyperliquid", kind: "open", market: "xyz:NVDA", side: "short", size: { usd: 20 }, leverage: 5, when: ["bad"], label: "Short" },
    ],
    limits: { budgetUsd: 25, maxPerTradeUsd: 20, maxLeverage: 5, maxRuns: 1 },
  }, "running");
  await closedPosition(b, -4, 20, [0.1]);
  const all = (await call("GET", "/api/strategies")).json as any[];
  const A = all.find((x) => x.id === a)!, B = all.find((x) => x.id === b)!;
  expect(A).toMatchObject({ description: "When ETH below $1,000, long ETH 2x with $20.", assets: ["ETH"], holdingsUsd: 0, pnlUsd: 9.25 });
  expect(A.pnlPct).toBeCloseTo((9.25 / 50) * 100, 6);
  expect(B.description).toBe("When good news for Anthropic, buy $5 of Yes on prediction market 2949; when bad news for Anthropic, short xyz:NVDA 5x with $20.");
  expect(B.assets).toEqual(["outcome:2949:yes", "xyz:NVDA"]);
  expect(B.pnlUsd).toBeCloseTo(-4.1, 9);
  // a strategy with no positions: nothing held, no P&L percent
  const c = await make(draft({ name: "Gamma empty" }));
  const C = ((await call("GET", "/api/strategies")).json as any[]).find((x) => x.id === c)!;
  expect(C).toMatchObject({ holdingsUsd: 0, pnlUsd: 0, pnlPct: null });

  expect(((await call("GET", "/api/strategies?q=beta")).json as any[]).map((x) => x.id)).toEqual([b]);
  expect(((await call("GET", "/api/strategies?q=PREDICTION")).json as any[]).map((x) => x.id)).toEqual([b]);
  expect(((await call("GET", "/api/strategies?status=running")).json as any[]).every((x) => x.status === "running")).toBe(true);
  const byPnl = ((await call("GET", "/api/strategies?sort=pnl")).json as any[]).map((x) => x.pnlUsd).filter((v) => v !== null);
  expect(byPnl).toEqual([...byPnl].sort((x, y) => y - x));
  const oldest = ((await call("GET", "/api/strategies?sort=oldest")).json as any[]).map((x) => Date.parse(x.created_at));
  expect(oldest).toEqual([...oldest].sort((x, y) => x - y));
  expect((await call("GET", "/api/strategies?sort=best")).status).toBe(400);
  expect((await call("GET", "/api/strategies?status=paused")).status).toBe(400);
}, 30_000);

test("candles: 1H and 6H ranges, and a prediction market side maps to its #<enc> book coin", async (ctx) => {
  const one1h = await call("GET", "/api/market/candles?coin=BTC&range=1H");
  if (one1h.status !== 200) { console.warn(`[candles] Hyperliquid testnet did not answer (${one1h.status}); skipped`); return ctx.skip(); }
  expect(one1h.json.range).toBe("1H");
  const six = await call("GET", "/api/market/candles?coin=BTC&range=6H");
  expect(six.status).toBe(200);
  // 1m candles over an hour, 5m over six hours (when the testnet book traded)
  if (one1h.json.points.length > 1) expect(one1h.json.points[1][0] - one1h.json.points[0][0]).toBe(60_000);
  if (six.json.points.length > 1) expect(six.json.points[1][0] - six.json.points[0][0]).toBe(300_000);
  expect((await call("GET", "/api/market/candles?coin=BTC&range=2H")).status).toBe(400);
  // a live outcome side from the testnet's own mids
  const mids = await fetch("https://api.hyperliquid-testnet.xyz/info", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "allMids" }) }).then((r) => r.json()).catch(() => null);
  const enc = mids ? Object.keys(mids).find((k) => /^#\d+$/.test(k)) : undefined;
  if (!enc) { console.warn("[candles] no outcome on testnet right now; outcome mapping not checked"); return; }
  const n = Number(enc.slice(1));
  const market = `outcome:${Math.floor(n / 10)}:${n % 10 === 0 ? "yes" : "no"}`;
  // outcomes read mainnet unless the testnet is named (Live = mainnet, 2026-12-25); this side came from the testnet
  const r = await call("GET", `/api/market/candles?coin=${encodeURIComponent(market)}&range=1W&network=testnet`);
  expect(r.status).toBe(200);
  expect(r.json).toMatchObject({ coin: market, source: "hyperliquid testnet" });
  expect(Array.isArray(r.json.points)).toBe(true);
  // the book coin itself is not a coin the route takes: only the outcome form maps to it
  expect((await call("GET", `/api/market/candles?coin=${encodeURIComponent(enc)}&range=1W`)).status).toBe(400);
}, 60_000);

test("the registered classifier: the configured model, version from packages/model, usage on the user's ledger as sentiment", async () => {
  const { sentimentClassifier } = await import("../src/sentiment.ts");
  const seen: any[] = [];
  const c = sentimentClassifier({ classify: (async (x: any) => { seen.push(x); return { sentiment: "negative", version: `${x.model}#abc`, model: "anthropic/claude-haiku-5.5", usage: { input_tokens: 80, output_tokens: 5 } }; }) as any });
  const r = await c({ userId, subject: "Anthropic", text: "Anthropic loses", by: "@AP" });
  const model = (await one<{ value: unknown }>("select value from config where key = 'signals.sentiment_model'"))!.value;
  expect(r).toEqual({ sentiment: "negative", model: `${model}#abc` });
  expect(seen[0]).toMatchObject({ subject: "Anthropic", text: "Anthropic loses", by: "@AP", model });
  // the ledger write is not awaited by the classifier (it first looks up the model's price)
  let row: any = null;
  for (let i = 0; i < 60 && !row; i++) { await new Promise((res) => setTimeout(res, 250)); row = await one("select calls from llm_usage where user_id = $1 and purpose = 'sentiment'", [userId]); }
  expect(row).toMatchObject({ calls: 1 });
}, 30_000);
