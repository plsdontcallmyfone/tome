// No prediction markets in the extension (Chrome Web Store policy, 2026-12-28; services/api/src/surface.ts).
// A real API on 12239: the same requests are answered for the web and refused for the extension, which is known by
// its chrome-extension:// origin or its tome_ access token. Nothing is traded; outcome reads go to the real
// Hyperliquid info API only on the web side, read only.
// Run: TOME_DATABASE_URL=postgres:///tome_test pnpm --filter @tome/api test extension-surface
import { test, expect, beforeAll, afterAll } from "vitest";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { one } from "@tome/db";
import { newToken, sha256Hex } from "../src/access-routes.ts";
import { mentionsPredictionMarket, stripPredictionMarkets, blockedPath } from "../src/surface.ts";
import { runTool } from "../src/tools.ts";

const PORT = 12239;
const BASE = `http://127.0.0.1:${PORT}`;
const NAME = "ext_surface_t";
const EXT_ORIGIN = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
let api: ChildProcess | undefined;
let userId = "";
let token = "";

type Who = { origin?: string; token?: string };
async function call(who: Who, method: string, p: string, body?: unknown) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (who.token) headers.authorization = `Bearer ${who.token}`; else headers["x-tome-user"] = NAME;
  if (who.origin) headers.origin = who.origin;
  const r = await fetch(`${BASE}${p}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { code: r.status, json };
}
const web: Who = {};
const extOrigin: Who = { origin: EXT_ORIGIN };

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
  userId = (await call(web, "GET", "/api/me")).json.user.id;
  token = newToken();
  await one("insert into access_tokens (user_id, kind, label, token_hash) values ($1, 'key', 'surface test', $2) returning id", [userId, sha256Hex(token)]);
}, 90_000);
afterAll(async () => {
  if (token) await one("delete from access_tokens where token_hash = $1 returning id", [sha256Hex(token)]).catch(() => null);
  api?.kill();
});

test("which values name a prediction market, and what a reply to the extension leaves out", () => {
  expect(mentionsPredictionMarket({ order: { market: "outcome:12:yes" } })).toBe(true);
  expect(mentionsPredictionMarket({ venue: "polymarket", period: "week" })).toBe(true);
  expect(mentionsPredictionMarket({ draft: { signals: [{ kind: "polymarket", params: { market: "x" } }] } })).toBe(true);
  expect(mentionsPredictionMarket({ market: "ETH", note: "what do polymarket odds say" })).toBe(false);
  expect(mentionsPredictionMarket({ market: "xyz:NVDA", side: "long" })).toBe(false);
  const out = stripPredictionMarkets({ total: 3, open: [{ market: "ETH" }, { market: "outcome:4:no" }], trades: [{ order: { market: "outcome:9:yes" } }, { order: { market: "SOL" } }] });
  expect(out).toEqual({ total: 3, open: [{ market: "ETH" }], trades: [{ order: { market: "SOL" } }] });
  expect(blockedPath(new URL("http://x/api/outcomes/search?q=fed"))).toBe(true);
  expect(blockedPath(new URL("http://x/api/market/candles?coin=outcome:1:yes&range=1D"))).toBe(true);
  expect(blockedPath(new URL("http://x/api/market/candles?coin=BTC&range=1D"))).toBe(false);
});

test("outcome reads: the web gets them, the extension (by origin or by access token) is refused", async () => {
  expect((await call(web, "GET", "/api/outcomes/search?q=btc&limit=1")).code).toBe(200);
  for (const who of [extOrigin, { token }]) {
    const r = await call(who, "GET", "/api/outcomes/search?q=btc&limit=1");
    expect(r.code).toBe(403);
    expect(r.json.error).toMatch(/not available in the tome extension/);
    expect((await call(who, "GET", "/api/outcomes/1")).code).toBe(403);
    expect((await call(who, "GET", "/api/market/candles?coin=outcome:1:yes&range=1D")).code).toBe(403);
    expect((await call(who, "GET", "/api/traders/trades?venue=polymarket&address=0x0000000000000000000000000000000000000001")).code).toBe(403);
  }
}, 60_000);

test("the extension cannot place an outcome trade from a ticket; the same body from the web is not refused for that", async () => {
  const body = { venue: "hyperliquid", market: "outcome:1:yes", side: "long", sizeUsd: 5 };
  const ext = await call(extOrigin, "POST", "/api/trades", body);
  expect(ext.code).toBe(403);
  expect(ext.json.error).toMatch(/not available in the tome extension/);
  const w = await call(web, "POST", "/api/trades", body);
  expect(w.json?.error ?? "").not.toMatch(/not available in the tome extension/);
}, 60_000);

test("an outcome trade waiting from the web cannot be approved from the extension, and the extension's list leaves it out", async () => {
  const row = await one<{ id: string }>(
    `insert into trade_requests (user_id, source, kind, "order", plan, meta, expires_at)
     values ($1, 'chat', 'open', $2, 'surface test', '{}'::jsonb, now() + interval '10 minutes') returning id`,
    [userId, JSON.stringify({ venue: "hyperliquid", market: "outcome:1:yes", side: "long", size_usd: 5, mode: "live", network: "mainnet" })],
  );
  try {
    const a = await call({ token }, "POST", `/api/trades/${row!.id}/approve`);
    expect(a.code).toBe(403);
    const listExt = await call({ token }, "GET", "/api/trades?status=pending");
    expect(listExt.code).toBe(200);
    expect(listExt.json.trades.some((t: any) => t.id === row!.id)).toBe(false);
    const listWeb = await call(web, "GET", "/api/trades?status=pending");
    expect(listWeb.json.trades.some((t: any) => t.id === row!.id)).toBe(true);
  } finally {
    await one("delete from trade_requests where id = $1 returning id", [row!.id]);
  }
}, 60_000);

test("chat tools in the extension: find_outcomes, Polymarket traders and outcome trades are refused; other tools run", async () => {
  const ctx = { userId, chatId: "00000000-0000-0000-0000-000000000000", ext: true };
  for (const [name, input] of [["find_outcomes", { query: "fed" }], ["top_traders", { venue: "polymarket", period: "week" }], ["propose_trade", { venue: "hyperliquid", market: "outcome:1:yes", side: "long", sizeUsd: 5, plan: "x" }], ["read_signal", { signal: { id: "s", kind: "polymarket", params: { market: "x" } } }]] as const) {
    const out = await runTool(name, input, ctx);
    expect(out.isError).toBe(true);
    expect((out.result as any).error).toMatch(/not available in the tome extension/);
  }
  const q = await runTool("market_quote", { markets: ["BTC"] }, ctx);
  expect((q.result as any).error).toBeUndefined();
}, 60_000);
