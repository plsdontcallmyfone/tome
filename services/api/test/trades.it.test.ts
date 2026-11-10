// Trade requests through the API (docs/KEYS.md N5), against tome_test with live Hyperliquid prices in practice
// mode: the chat tool only asks, the routes answer, and the request reaches the bell like any other notice.
// The last test calls the live model once (like the other chat tests here); the rest call no model.
import { test, expect, beforeAll } from "vitest";
import { q, one } from "@tome/db";
import { makeNotifier, flushNotifications, describe as describeEvent } from "@tome/notify";
import { runTool, setToolNotify, TOOL_DEFS } from "../src/tools.ts";
import { tradeRoutes } from "../src/trade-routes.ts";
import { chatTurn, ensureChat } from "../src/chat.ts";
import { manifest } from "@tome/model";

let userId = "", otherId = "", chatId = "";
const live: any[] = [];
const notify = makeNotifier((u, e) => { if (u === userId) live.push(e); });
const routes = tradeRoutes((res: any, code, body) => { res.code = code; res.body = body; }, async () => ({}), notify);

async function call(method: string, path: string, as = userId): Promise<{ code: number; body: any }> {
  const url = new URL(path, "http://x");
  for (const [m, re, h] of routes) {
    const match = url.pathname.match(re);
    if (m !== method || !match) continue;
    const res: any = {};
    await h({ url: path } as any, res, { userId: as }, match);
    return res;
  }
  throw new Error(`no route ${method} ${path}`);
}
const orders = async (u = userId) => (await one<{ n: number }>("select count(*)::int as n from orders o join accounts a on a.id = o.account_id where a.user_id = $1", [u]))!.n;
const trade = (over: Record<string, unknown> = {}) => ({ venue: "hyperliquid", market: "ETH", side: "long", sizeUsd: 20, leverage: 2, stopPct: 10, targetPct: 25, mode: "practice", plan: "ETH is holding above its morning low. Long 2x with a 10% stop on the position.", ...over });

beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.endsWith("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
  process.env.TOME_TELEGRAM_ENV = "/nonexistent/telegram.env";
  userId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`tr${Date.now()}`]))!.id;
  otherId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`to${Date.now()}`]))!.id;
  chatId = await ensureChat(userId);
  setToolNotify(notify);
});

test("the chat prompt and tool say tome only asks", () => {
  const p = manifest().prompts.chat;
  expect(p).toMatch(/propose_trade/);
  expect(p).toMatch(/nothing has traded until the card says so/);
  expect([...p].some((c) => c.charCodeAt(0) === 0x2013 || c.charCodeAt(0) === 0x2014)).toBe(false);
  expect(TOOL_DEFS.find((t) => t.name === "propose_trade")?.description).toMatch(/Nothing is placed by this call/);
});

test("propose_trade makes a request and a card, and nothing trades", async () => {
  const out = await runTool("propose_trade", trade(), { userId, chatId });
  expect(out.isError ?? false, JSON.stringify(out.result)).toBe(false);
  const r = out.result as any;
  expect(r).toMatchObject({ requested: true, status: "pending" });
  expect(r.note).toMatch(/NOTHING HAS TRADED/);
  expect(out.card).toMatchObject({ kind: "trade", data: { id: r.requestId } });
  const row = await one<any>("select * from trade_requests where id = $1", [r.requestId]);
  expect(row).toMatchObject({ source: "chat", chat_id: chatId, kind: "open", status: "pending", strategy_id: null });
  expect(row.order).toMatchObject({ venue: "hyperliquid", mode: "practice", market: "ETH", side: "long", size_usd: 20, leverage: 2 });
  expect(row.exits).toMatchObject({ stop_pct: 10, target_pct: 25 });
  expect(await orders()).toBe(0);
  // the request reaches the bell (stored, kind trade) and the live stream
  await flushNotifications();
  expect(live.some((e) => e.type === "trade_request" && e.requestId === r.requestId)).toBe(true);
  const n = await one<any>("select kind, title, body from notifications where user_id = $1 order by id desc limit 1", [userId]);
  expect(n).toMatchObject({ kind: "trade", title: "Approve this practice trade?" });
  expect(n.body).toMatch(/Long ETH 2x with \$20 margin \(practice\)/);
  // bad input and impossible trades are errors the model is told about, with no request made
  expect((await runTool("propose_trade", trade({ leverage: 5000 }), { userId, chatId })).isError).toBe(true);
  const none = await runTool("propose_trade", trade({ market: "NOTAMARKET123" }), { userId, chatId });
  expect(none.isError).toBe(true);
  expect((none.result as any).note).toMatch(/No request was made/);
  expect((await runTool("propose_trade", trade({ venue: "solana", side: "short" }), { userId, chatId })).isError).toBe(true);
}, 60_000);

test("routes: list own pending, approve executes with a latency, reject, and nobody else can answer", async () => {
  const list = await call("GET", "/api/trades?status=pending");
  expect(list.code).toBe(200);
  expect(list.body.trades.length).toBe(1);
  const id = list.body.trades[0].id;
  expect((await call("GET", "/api/trades?status=pending", otherId)).body.trades.length).toBe(0);
  expect((await call("GET", `/api/trades/${id}`, otherId)).code).toBe(404);
  expect((await call("POST", `/api/trades/${id}/approve`, otherId)).code).toBe(404);
  expect((await call("GET", "/api/trades?status=nope")).code).toBe(400);
  expect(await orders()).toBe(0);

  const done = await call("POST", `/api/trades/${id}/approve`);
  expect(done.code).toBe(200);
  expect(done.body.status, JSON.stringify(done.body.result)).toBe("executed");
  expect(done.body.latencyMs).toBeGreaterThanOrEqual(0);
  expect(done.body.result.fill_px).toBeGreaterThan(100);
  expect(await orders()).toBe(1);
  // approving again is safe
  expect((await call("POST", `/api/trades/${id}/approve`)).body.status).toBe("executed");
  expect(await orders()).toBe(1);
  expect((await call("GET", `/api/trades/${id}`)).body).toMatchObject({ status: "executed", latencyMs: done.body.latencyMs });
  await flushNotifications();
  expect(live.some((e) => e.type === "trade_update" && e.requestId === id && e.status === "executed")).toBe(true);
  expect((await one<any>("select title from notifications where user_id = $1 order by id desc limit 1", [userId])).title).toBe("Practice trade");

  const second = (await runTool("propose_trade", trade({ sizeUsd: 12 }), { userId, chatId })).result as any;
  expect((await call("POST", `/api/trades/${second.requestId}/reject`)).body.status).toBe("rejected");
  expect((await call("POST", `/api/trades/${second.requestId}/approve`)).body.status).toBe("rejected");
  expect(await orders()).toBe(1);
  await q("update positions set closed_at = now(), exit_px = entry_px, pnl_usd = 0 where account_id in (select id from accounts where user_id = $1) and closed_at is null", [userId]);
}, 60_000);

test("notices: a request and its expiry are kept, a state change is only pushed live", () => {
  expect(describeEvent({ type: "trade_request", kind: "open", mode: "live", detail: "Long ETH" })).toMatchObject({ kind: "trade", title: "Approve this trade?" });
  expect(describeEvent({ type: "trade_request", kind: "close", mode: "practice", name: "Carry", detail: "Close ETH long" })).toMatchObject({ kind: "trade", title: "Approve this close?", body: "Carry: Close ETH long" });
  expect(describeEvent({ type: "trade_expired", detail: "x" })).toMatchObject({ kind: "rejected", title: "Trade request expired" });
  expect(describeEvent({ type: "trade_update", status: "executed" })).toBeNull();
});

test("live model: asked for a trade, tome states a plan, asks once with a card, and stops; nothing trades", async () => {
  const chat = await ensureChat(userId);
  const events: { ev: string; data: any }[] = [];
  const before = await orders();
  await chatTurn(userId, chat, "Open a practice long on ETH now: $20 margin, 2x leverage, 10% stop on the position. No strategy, just this one trade.", ((ev: string, data: unknown) => { events.push({ ev, data }); }) as any);
  const cards = events.filter((e) => e.ev === "card" && e.data.kind === "trade");
  expect(cards.length, JSON.stringify(events.filter((e) => e.ev !== "text").slice(-6))).toBe(1);
  const req = await one<any>("select * from trade_requests where id = $1", [cards[0]!.data.data.id]);
  expect(req).toMatchObject({ source: "chat", status: "pending", chat_id: chat });
  expect(req.order).toMatchObject({ market: "ETH", side: "long", size_usd: 20, leverage: 2, mode: "practice" });
  expect(req.exits.stop_pct).toBe(10);
  expect(req.plan.length).toBeGreaterThan(10);
  expect(await orders()).toBe(before);
  // the turn ended with the tool result: the model was not called again to think it over
  const rows = await q<{ role: string; content: any }>("select role, content from messages where chat_id = $1 order by id", [chat]);
  expect(rows[rows.length - 1]!.role).toBe("tool");
  expect(rows.filter((r) => r.role === "assistant").flatMap((r) => r.content).filter((b: any) => b.type === "tool_use" && b.name === "propose_trade").length).toBe(1);
  // whatever it said, it did not claim a fill
  const said = events.filter((e) => e.ev === "text").map((e) => e.data).join("");
  expect(said).not.toMatch(/\b(filled|has been placed|was placed|is now open|opened the)\b/i);
  await q("update trade_requests set status = 'rejected', decided_at = now() where id = $1", [req.id]);
}, 180_000);
