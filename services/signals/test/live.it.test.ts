// One live read per reader (free sources always; X only with TOME_LIVE_X=1 because it costs money).
// Needs TOME_DATABASE_URL=postgres:///tome_test for config, cursors and spend.
import { afterAll, beforeAll, expect, test } from "vitest";
import { db, q } from "@tome/db";
import type { Signal } from "@tome/core";
import { clearCache, market, readSignal } from "../src/index.ts";

const sig = (kind: Signal["kind"], params: Record<string, unknown>, id = `live-${kind}`): Signal => ({ id, kind, label: kind, params });
const reachable = async (url: string) => { try { await fetch(url, { signal: AbortSignal.timeout(5000) }); return true; } catch { return false; } };
let polymarketUp = false;

beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("run with TOME_DATABASE_URL=postgres:///tome_test");
  await q("delete from signal_state where scope like 'live-test%'");
  polymarketUp = await reachable("https://gamma-api.polymarket.com/markets?limit=1");
});
afterAll(async () => { market.stopLive(); await db().end(); });

test("hyperliquid: price, funding, open interest, every indicator", async () => {
  for (const s of [sig("price", { market: "BTC" }), sig("funding", { market: "ETH" }), sig("open_interest", { market: "SOL" })]) {
    const r = await readSignal(s);
    expect(r, s.kind).toMatchObject({ ok: true });
  }
  for (const name of ["rsi", "sma", "ema", "macd", "bbands", "atr"]) {
    const r = await readSignal(sig("indicator", { market: "BTC", name, timeframe: "1h" }));
    expect(r, name).toMatchObject({ ok: true });
  }
  const r = await readSignal(sig("indicator", { market: "BTC", name: "rsi" }));
  expect(r.ok && r.value).toBeGreaterThanOrEqual(0);
  expect(r.ok && r.value).toBeLessThanOrEqual(100);
}, 60_000);

test("live mids from the websocket overlay the snapshot", async () => {
  market.startLive();
  await expect.poll(() => market.live, { timeout: 15_000, interval: 250 }).toBe(true);
  const r = await readSignal(sig("price", { market: "BTC" }));
  expect(r.ok && r.source).toMatch(/\(live\)/);
  expect(r.ok && r.value).toBeGreaterThan(1000);
  market.stopLive();
  const after = await readSignal(sig("price", { market: "BTC" }));
  expect(after.ok && after.source).not.toMatch(/live/); // back to REST, still a real price
}, 40_000);

test("solana price, fear and greed, calendar, news, wallet", async () => {
  clearCache();
  const sol = await readSignal(sig("price", { venue: "solana", market: "SOL" }));
  expect(sol.ok && sol.value).toBeGreaterThan(1);
  expect(await readSignal(sig("fear_greed", {}))).toMatchObject({ ok: true });
  expect(await readSignal(sig("calendar", { event: "CPI" }))).toMatchObject({ ok: true, unit: "minutes" });
  const n = await readSignal(sig("news", { query: "bitcoin", windowMins: 2880 }), { maxWaitMs: 30_000 });
  expect(n, JSON.stringify(n)).toMatchObject({ ok: true });
  const address = "vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg";
  expect(await readSignal(sig("wallet", { address, metric: "sol_balance" }), { maxWaitMs: 20_000 })).toMatchObject({ ok: true, unit: "sol" });
  // cursor in Postgres: the first check for a strategy is 0, and the row exists afterwards
  const w = sig("wallet", { address }, "live-wallet");
  expect(await readSignal(w, { strategyId: "live-test-1", maxWaitMs: 20_000 })).toMatchObject({ ok: true, value: 0 });
  const row = await q("select cursor from signal_state where scope = 'live-test-1' and key = 'live-wallet'");
  expect(row[0].cursor.seen.length).toBeGreaterThan(0);
}, 90_000);

test("polymarket and forecast (skipped when this network cannot reach Polymarket)", async (ctx) => {
  if (!polymarketUp) return ctx.skip();
  const r = await readSignal(sig("forecast", { question: "fed rate cut" }), { maxWaitMs: 20_000 });
  expect(r, JSON.stringify(r)).toMatchObject({ ok: true, unit: "pct" });
}, 40_000);

test("x posts (paid; set TOME_LIVE_X=1)", async (ctx) => {
  if (process.env.TOME_LIVE_X !== "1") return ctx.skip();
  const r = await readSignal(sig("x_posts", { handle: "federalreserve", count: "window", windowMins: 43200 }), { maxWaitMs: 150_000 });
  expect(r, JSON.stringify(r)).toMatchObject({ ok: true, unit: "count" });
}, 200_000);
