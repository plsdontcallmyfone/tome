// The limits, kill-all and notification routes, called the way server.ts calls them, against tome_test
// with live Hyperliquid mainnet prices. Nothing is sent: a live close needs a device signature nobody gives here.
import { test, expect, beforeAll } from "vitest";
import { q, one } from "@tome/db";
import { addLiveHlKey } from "./live-key.ts";
import { makeNotifier, flushNotifications } from "@tome/notify";
import { limitsRoutes } from "../src/limits-routes.ts";

let userId = "";
const live: any[] = [];
const notify = makeNotifier((u, e) => { if (u === userId) live.push(e); });
const routes = limitsRoutes((res: any, code, body) => { res.code = code; res.body = body; }, async (req: any) => req.payload ?? {}, notify);

async function call(method: string, path: string, payload?: unknown): Promise<{ code: number; body: any }> {
  const url = new URL(path, "http://x");
  for (const [m, re, h] of routes) {
    const match = url.pathname.match(re);
    if (m !== method || !match) continue;
    const res: any = {};
    await h({ url: path, payload } as any, res, { userId }, match);
    return res;
  }
  throw new Error(`no route ${method} ${path}`);
}

beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
  process.env.TOME_TELEGRAM_ENV = "/nonexistent/telegram.env";
  userId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`lr${Date.now()}`]))!.id;
});

test("limits: read, set, clear, and bad values are refused", async () => {
  const a = await call("GET", "/api/limits");
  expect(a.body.yours.dailyLossUsd).toBeNull();
  expect(a.body.today.live.open).toBe(0);
  expect(a.body.today.practice).toBeUndefined();
  const b = await call("POST", "/api/limits", { dailyLossUsd: 200, maxExposureUsd: 5000 });
  expect(b.body.limits.dailyLossUsd).toBe(200);
  expect(b.body.limits.maxRunningStrategies).toBe(b.body.defaults.maxRunningStrategies);
  const c = await call("POST", "/api/limits", { maxExposureUsd: null });
  expect(c.body.yours).toMatchObject({ dailyLossUsd: 200, maxExposureUsd: null });
  await expect(call("POST", "/api/limits", { dailyLossUsd: -1 })).rejects.toThrow();
  await expect(call("POST", "/api/limits", { nope: 1 })).rejects.toThrow();
});

test("kill: stops everything, asks to close each live position, tells the user, and the notice can be listed and read", async () => {
  const acct = await addLiveHlKey(userId);
  const limits = { budgetUsd: 100, maxPerTradeUsd: 50, maxLeverage: 3, maxRuns: 1 };
  const action = { id: "a", venue: "hyperliquid", kind: "open", market: "ETH", side: "long", size: { usd: 20 }, leverage: 2, label: "Long ETH" } as const;
  const draft = { name: "t", thesis: "t", signals: [], triggers: [], actions: [action], limits, checkEverySecs: 30 };
  for (const market of ["ETH", "BTC"]) {
    const s = (await one<{ id: string }>("insert into strategies (user_id, draft, mode, status) values ($1,$2,'live','running') returning id", [userId, JSON.stringify(draft)]))!.id;
    await q("insert into positions (account_id, strategy_id, mode, venue, network, market, side, entry_px, size, margin_usd) values ($1,$2,'live','hyperliquid','mainnet',$3,'long',3000,0.01,15)", [acct, s, market]);
  }
  expect((await call("GET", "/api/limits")).body.today.live.open).toBe(2);
  const k = await call("POST", "/api/kill");
  expect(k.code).toBe(200);
  expect(k.body.strategiesStopped).toBe(2);
  expect(k.body.closed.length).toBe(0);
  expect(k.body.needsSignature).toBe(2);
  expect(k.body.solana).toBeNull();
  expect(k.body.detail).toMatch(/^Stopped 2 strategies\. 2 live positions are still open: they need a signature/);
  expect((await q("select 1 from strategies where user_id = $1 and status = 'running'", [userId])).length).toBe(0);
  await flushNotifications();
  expect(live.some((e) => e.type === "kill")).toBe(true);
  expect(live.some((e) => e.type === "notification" && e.notification.kind === "kill")).toBe(true);
  const list = await call("GET", "/api/notifications?limit=10");
  // the kill notice, and one close request per position for the device to sign
  expect(list.body.unread).toBe(3);
  expect(list.body.rows.filter((r: any) => r.title === "Approve this close?")).toHaveLength(2);
  const killRow = list.body.rows.find((r: any) => r.kind === "kill");
  expect(killRow).toMatchObject({ kind: "kill", title: "Everything stopped", body: k.body.detail });
  expect((await call("POST", "/api/notifications/read", { ids: [String(killRow.id)] })).body.unread).toBe(2);
  // a second kill has nothing to do and says so plainly
  expect((await call("POST", "/api/kill")).body.detail).toMatch(/^Stopped 0 strategies\./);
}, 60_000);

test("Telegram routes say it is not set up, and mute settings are kept", async () => {
  const s = await call("GET", "/api/notify/telegram");
  expect(s.body.configured).toBe(false);
  expect(s.body.kinds).toContain("coach");
  const l = await call("POST", "/api/notify/telegram/link");
  expect(l.code).toBe(400);
  expect(l.body.error).toMatch(/not set up/);
  expect((await call("POST", "/api/notify/settings", { muted: ["trade", "exit"] })).body.muted).toEqual(["trade", "exit"]);
  expect((await call("GET", "/api/notify/telegram")).body.muted).toEqual(["trade", "exit"]);
});
