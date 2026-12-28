// tome API: chat (SSE), strategies, engine and coach events (SSE), training opt-in, the signer registry,
// ideas (tome-1), coach (docs/COACH.md), connect-this-browser sign-in and access keys for the extension,
// consent and data receipts with the public verify call (docs/DATA.md D1).
// Binds to 127.0.0.1 by default (port 12201, see CLAUDE.md); the web app proxies to it.
import http from "node:http";
import { z } from "zod";
import { StrategyDraft, StrategyMode } from "@tome/core";
import { q, one } from "@tome/db";
import { startEngine, killStrategy, type Notify } from "@tome/engine";
import { startOutcomeSettleLoop } from "@tome/executor";
import { authenticate, PRIVY_APP_ID, type Caller } from "./auth.ts";
import { accessRoutes, accessPublic } from "./access-routes.ts";
import { chatTurn, ensureChat, resumeTurn, ClientResults } from "./chat.ts";
import { chatError } from "./chat-errors.ts";
import { AttachmentIn, AttachmentError, attachLimits, publicLimits, toBlocks } from "./attachments.ts";
import { hlStatus } from "./hl.ts";
import { tradeModeRoutes } from "./trade-mode.ts";
import { walletConfigRoutes } from "./wallet-config.ts";
import { ideaRoutes } from "./ideas-routes.ts";
import { solRoutes } from "./sol-routes.ts";
import { solStatus } from "./sol.ts";
import { limitsRoutes } from "./limits-routes.ts";
import { tradeRoutes } from "./trade-routes.ts";
import { outcomeRoutes } from "./outcome-routes.ts";
import { isExtension, blockedPath, mentionsPredictionMarket, EXT_NO_PM, stripPredictionMarkets, markExtensionRes, toExtension } from "./surface.ts";
import { evmRoutes } from "./evm-routes.ts";
import { jupiterRoutes } from "./jupiter-routes.ts";
import { strategyRoutes, spendOf, startFundsRefusal } from "./strategy-routes.ts";
import { dataWidgetRoutes } from "./widget-data.ts";
import { tradeWidgetRoutes, WATCH_ALERTS_ONLY } from "./widget-trade.ts";
import { tradeKeyRoutes } from "./trade-keys.ts";
import { setToolNotify } from "./tools.ts";
import { agentRoutes, agentDeps } from "./agents-routes.ts";
import { startAgentLoops } from "@tome/agents";
import { royaltyRoutes } from "./royalty-routes.ts";
import { startSettleLoops } from "@tome/settle";
import { makeNotifier, startTelegram } from "@tome/notify";
import { startRefusal, defaultModeForDraft } from "@tome/executor";
import { coachRoutes } from "./coach-routes.ts";
import { opsRoutes, allow, requestLimits, applyAdminEnv } from "./ops.ts";
import { startCoachLoops, coachExtraRoutes } from "@tome/coach-service";
import { market, setSentimentClassifier } from "@tome/signals";
import { InfoClient, outcomeCoin, parseOutcomeMarket } from "@tome/hl";
import { sentimentClassifier } from "./sentiment.ts";
import { startIdeaLoops } from "@tome/ideas";
import { startReceiptLoops } from "@tome/receipts";
import { receiptRoutes, receiptsPublic, mayOptIn, NEEDS_CONSENT } from "./receipts-routes.ts";
import { incentiveRoutes, incentivesPublic } from "./incentives-routes.ts";
import { usernameRoutes, usernamePublic, backfillUsernames } from "./usernames.ts";
import { leaderboardPublic } from "./leaderboard.ts";
import { xRoutes } from "./x-link.ts";

const PORT = Number(process.env.TOME_API_PORT ?? 12201);
const HOST = process.env.TOME_API_HOST ?? "127.0.0.1";

// engine events fan out to every open /api/events stream of that user
const listeners = new Map<string, Set<http.ServerResponse>>();
const push: Notify = (userId, event) => {
  for (const res of listeners.get(userId) ?? []) res.write(`event: engine\ndata: ${JSON.stringify(event)}\n\n`);
};
// every event is also stored as a notification (and sent to Telegram when the user linked it)
const notify: Notify = makeNotifier(push);
// the chat tool propose_trade reports its request through the same notifier (bell, Telegram, events stream)
setToolNotify(notify);

function json(res: http.ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { "content-type": "application/json" });
  // a reply to the extension carries no prediction market rows (surface.ts)
  res.end(JSON.stringify(toExtension(res) ? stripPredictionMarkets(body) : body));
}
class BodyTooLarge extends Error {}
const PRE_READ = Symbol("tome.body");
async function body(req: http.IncomingMessage, max = 200_000): Promise<any> {
  // already read by the extension gate below: answer what it read (or its error) once
  const pre = (req as any)[PRE_READ] as { v?: unknown; e?: unknown } | undefined;
  if (pre) { if ("e" in pre) throw pre.e; return pre.v; }
  // listeners, not for-await: leaving a for-await early destroys the socket, and the 413 could not be sent
  const s = await new Promise<string>((resolve, reject) => {
    let acc = "", over = false;
    req.setEncoding("utf8");
    req.on("data", (c: string) => {
      if (over) return;
      acc += c;
      if (acc.length > max) { over = true; acc = ""; reject(new BodyTooLarge("That is too much to send at once. Attach fewer or smaller files.")); }
    });
    req.on("end", () => { if (!over) resolve(acc); });
    req.on("error", reject);
  });
  return s ? JSON.parse(s) : {};
}
/** Aborts when the client goes away (the side panel's stop button, a closed tab), so a turn stops spending. */
function abortOnClose(res: http.ServerResponse): AbortSignal {
  const ac = new AbortController();
  res.on("close", () => { if (!res.writableFinished) ac.abort(); });
  return ac.signal;
}
function sse(res: http.ServerResponse) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  return (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, c: Caller, m: RegExpMatchArray) => Promise<void>;

const routes: [string, RegExp, Handler][] = [
  ["GET", /^\/api\/me$/, async (_q, res, c) => {
    const u = await one("select id, username, display_name, evm_address, sol_address, training_opt_in, is_admin, x_username, x_public from users where id = $1", [c.userId]);
    json(res, 200, { user: u, hyperliquid: await hlStatus(c.userId), solana: await solStatus(c.userId) });
  }],
  ["POST", /^\/api\/me\/training$/, async (req, res, c) => {
    const { optIn } = z.object({ optIn: z.boolean() }).parse(await body(req));
    // turning it on needs a consent in force (the Data page records which terms were accepted); off is always allowed
    if (optIn && !(await mayOptIn(c.userId))) return json(res, 409, { error: NEEDS_CONSENT });
    await q("update users set training_opt_in = $2 where id = $1", [c.userId, optIn]);
    json(res, 200, { optIn });
  }],
  ["POST", /^\/api\/me\/profile$/, async (req, res, c) => {
    // the name given at sign-up; only the name, never an email
    const { name } = z.object({ name: z.string().trim().min(1).max(40) }).parse(await body(req));
    await q("update users set display_name = $2 where id = $1", [c.userId, name]);
    json(res, 200, { name });
  }],
  ["POST", /^\/api\/me\/wallets$/, async (req, res, c) => {
    const w = z.object({ evm: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional(), sol: z.string().min(32).max(44).optional() }).parse(await body(req));
    await q("update users set evm_address = coalesce($2, evm_address), sol_address = coalesce($3, sol_address) where id = $1", [c.userId, w.evm?.toLowerCase() ?? null, w.sol ?? null]);
    json(res, 200, { ok: true });
  }],
  ["GET", /^\/api\/chats$/, async (_q, res, c) => {
    json(res, 200, await q("select c.id, c.title, c.train, c.created_at from chats c where user_id = $1 order by created_at desc limit 50", [c.userId]));
  }],
  ["GET", /^\/api\/chats\/([0-9a-f-]{36})$/, async (_q, res, c, m) => {
    const chat = await one("select * from chats where id = $1 and user_id = $2", [m[1], c.userId]);
    if (!chat) return json(res, 404, { error: "not found" });
    json(res, 200, { chat, messages: await q("select id, role, content, created_at from messages where chat_id = $1 order by id", [m[1]]) });
  }],
  // what the composer may attach: count, size, types, and the long edge it scales photos to (config chat.*)
  ["GET", /^\/api\/chat\/limits$/, async (_q, res) => {
    json(res, 200, publicLimits(await attachLimits()));
  }],
  ["POST", /^\/api\/chat$/, async (req, res, c) => {
    // attachments make this body large: its cap is config chat.max_body_mb, every other route stays at 200 KB
    const limits = await attachLimits();
    // clientTools: the extension's side panel, which can run the browser tools
    const b = z.object({
      chatId: z.string().uuid().optional(), message: z.string().max(8000).default(""), clientTools: z.boolean().optional(),
      strategyId: z.string().uuid().optional(), retry: z.boolean().optional(), attachments: z.array(AttachmentIn).max(64).optional(),
    }).parse(await body(req, limits.bodyMb * 1_000_000));
    let attachments;
    try { attachments = toBlocks(b.attachments ?? [], limits); }
    catch (e) { if (e instanceof AttachmentError) return json(res, 400, { error: e.message }); throw e; }
    if (!b.message.trim() && attachments.length === 0) return json(res, 400, { error: "Type a message or attach a file." });
    const chatId = await ensureChat(c.userId, b.chatId);
    // a chat started with files only is titled by the first file's name
    if (!b.chatId) await q("update chats set title = $2 where id = $1", [chatId, (b.message.trim() || attachments.map((a) => a.title).join(", ")).slice(0, 80)]);
    const emit = sse(res);
    emit("chat", { chatId });
    try { await chatTurn(c.userId, chatId, b.message, emit as any, { client: b.clientTools ?? false, ext: Boolean((c as any).ext), signal: abortOnClose(res), strategyId: b.strategyId, retry: b.retry, attachments }); }
    catch (e) { emit("error", chatError(e, notify)); }
    res.end();
  }],
  ["POST", /^\/api\/chat\/([0-9a-f-]{36})\/tool-results$/, async (req, res, c, m) => {
    // screenshots make these bodies large; this is the only route that takes more than 200 KB
    const b = ClientResults.parse(await body(req, 8_000_000));
    const emit = sse(res);
    emit("chat", { chatId: m[1] });
    try { await resumeTurn(c.userId, m[1]!, b, emit as any, { client: true, ext: Boolean((c as any).ext), signal: abortOnClose(res) }); }
    catch (e) { emit("error", chatError(e, notify)); }
    res.end();
  }],
  // price history for the chart on market cards: closes only, straight from Hyperliquid's candles
  ["GET", /^\/api\/market\/candles$/, async (req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    const coin = (u.searchParams.get("coin") ?? "").slice(0, 32);
    const range = u.searchParams.get("range") ?? "1D";
    const R: Record<string, [string, number]> = { "1H": ["1m", 3600e3], "6H": ["5m", 6 * 3600e3], "1D": ["5m", 86400e3], "1W": ["1h", 7 * 86400e3], "1M": ["4h", 30 * 86400e3], "ALL": ["1d", 1500 * 86400e3] };
    if (!/^[A-Za-z0-9:_-]{1,32}$/.test(coin) || !R[range]) return json(res, 400, { error: "coin and range (1H, 6H, 1D, 1W, 1M, ALL) are required" });
    // A prediction market side ("outcome:<id>:yes|no") has Hyperliquid candles under its book coin "#<enc>" (candleSnapshot
    // answers for it, checked on testnet 2026-12-24). Outcomes live on their own network (mainnet unless ?network=testnet,
    // read only), not on the perp market data network, so they are read there.
    const oc = parseOutcomeMarket(coin);
    let rows: { t: number; o: number; h: number; l: number; c: number }[], source = `hyperliquid ${market.network}`;
    if (oc) {
      const net = u.searchParams.get("network") === "testnet" ? "testnet" : "mainnet";
      const end = Date.now();
      const got: any[] = await InfoClient.forNetwork(net).post({ type: "candleSnapshot", req: { coin: outcomeCoin(oc.outcome, oc.side), interval: R[range]![0], startTime: end - R[range]![1], endTime: end } });
      rows = (Array.isArray(got) ? got : []).map((r) => ({ t: r.t, o: +r.o, h: +r.h, l: +r.l, c: +r.c }));
      source = `hyperliquid ${net}`;
    } else {
      rows = await market.candles(coin, R[range]![0], R[range]![1]);
    }
    // full=1: open, high, low, close per candle (the ticket's chart); without it, closes as before
    const full = u.searchParams.get("full") === "1";
    json(res, 200, { coin, range, source, points: rows.map((k) => (full ? [k.t, k.o, k.h, k.l, k.c] : [k.t, k.c])) });
  }],
  // GET /api/strategies (the list, with description, assets, holdings and P&L) is in strategy-routes.ts
  ["GET", /^\/api\/strategies\/([0-9a-f-]{36})$/, async (_q, res, c, m) => {
    const s = await one("select * from strategies where id = $1 and user_id = $2", [m[1], c.userId]);
    if (!s) return json(res, 404, { error: "not found" });
    const lastEval = await one("select at, values, met, fired, detail from evaluations where strategy_id = $1 order by at desc limit 1", [m[1]]);
    const positions = await q("select * from positions where strategy_id = $1 order by opened_at desc", [m[1]]);
    const orders = await q("select id, mode, market, side, size_usd, leverage, status, fill_px, fill_sz, created_at from orders where strategy_id = $1 order by created_at desc", [m[1]]);
    // trade requests of this strategy still waiting for an answer (the workflow page shows Approve on the node)
    // actionId: the action of the draft each request is for (the node it belongs on)
    const pending = await q(`select id, "order"->'action'->>'id' as "actionId" from trade_requests where strategy_id = $1 and user_id = $2 and status = 'pending' order by created_at`, [m[1], c.userId]);
    const { refusal, ...strategy } = s;
    // the mode the Start control opens on: live when every venue it trades on has a key switched on, else alerts and why
    const defaultMode = await defaultModeForDraft(c.userId, s.draft ?? {}).catch(() => ({ mode: "alerts" as const, reason: null }));
    json(res, 200, { strategy, lastEval, positions, orders, pending, spend: await spendOf(s), lastCheckedAt: s.last_eval_at ?? null, refusal: refusal ?? null, defaultMode });
  }],
  ["POST", /^\/api\/strategies\/([0-9a-f-]{36})\/start$/, async (req, res, c, m) => {
    const { mode } = z.object({ mode: StrategyMode }).parse(await body(req));
    const s = await one<any>("select * from strategies where id = $1 and user_id = $2", [m[1], c.userId]);
    if (!s) return json(res, 404, { error: "not found" });
    const draft = StrategyDraft.parse(s.draft);
    // a watch only tells you when something happens; it has no actions and never trades (docs/WIDGETS.md)
    if (draft.watch && mode !== "alerts") return json(res, 400, { error: WATCH_ALERTS_ONLY });
    if (mode === "live") {
      // each venue the strategy trades on needs a key that is switched on (Keys page) before it can go live
      if (draft.actions.some((a) => a.venue === "hyperliquid")) {
        const st = await hlStatus(c.userId);
        if (!st.ready) return json(res, 400, { error: st.why ?? "Add a Hyperliquid key to your device vault and switch it on before going live." });
      }
      if (draft.actions.some((a) => a.venue === "solana")) {
        const st = await solStatus(c.userId);
        if (!st.ready) return json(res, 400, { error: `Solana is not ready: ${st.why}` });
      }
    }
    // account limits (max running strategies, a loss limit already hit today) can refuse a start
    const no = await startRefusal(c.userId);
    if (no) return json(res, 400, { error: no });
    // live: refuse a start whose first trade does not fit what the user can spend on its venue (an unread balance never blocks)
    if (mode === "live" && !draft.watch) {
      const cash = await startFundsRefusal(c.userId, draft);
      if (cash) return json(res, 400, cash);
    }
    // a watch started again counts its alerts from zero (it holds nothing, so there is nothing to carry over)
    await q("update strategies set mode = $2, status = 'running', started_at = now(), stopped_at = null, last_eval_at = null, refusal = null, runs = case when $3 then 0 else runs end where id = $1", [m[1], mode, draft.watch === true]);
    json(res, 200, { ok: true, mode });
  }],
  // close: true (the default, as before) closes what it holds; close: false stops watching and leaves positions open with their exits
  ["POST", /^\/api\/strategies\/([0-9a-f-]{36})\/stop$/, async (req, res, c, m) => {
    const raw = await body(req).catch(() => ({}));
    const p = z.object({ close: z.boolean().optional() }).safeParse(raw ?? {});
    if (!p.success) return json(res, 400, { error: "close must be true or false" });
    const close = p.data.close !== false;
    json(res, 200, { detail: await killStrategy(m[1]!, c.userId, notify, { close }), closed: close });
  }],
  ["GET", /^\/api\/events$/, async (req, res, c) => {
    sse(res)("hello", { userId: c.userId });
    const set = listeners.get(c.userId) ?? new Set();
    set.add(res);
    listeners.set(c.userId, set);
    const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
    req.on("close", () => { clearInterval(ping); set.delete(res); });
  }],
  ...accessRoutes(json, body),
  // the signer registry: public data only; these handlers refuse anything that looks like a key and answer their own errors (trade-keys.ts)
  ...tradeKeyRoutes(json, body),
  ...ideaRoutes(json, body),
  ...solRoutes(json, body),
  ...limitsRoutes(json, body, notify),
  ...tradeRoutes(json, body, notify),
  ...outcomeRoutes(json, body),
  ...evmRoutes(json),
  ...jupiterRoutes(json),
  ...strategyRoutes(json, body),
  ...dataWidgetRoutes(json, body, notify),
  ...tradeWidgetRoutes(json, body, notify),
  ...tradeModeRoutes(json),
  // public deposit/withdraw settings for the device; no payload ever comes back here (wallet-config.ts)
  ...walletConfigRoutes(json),
  ...agentRoutes(json, body, notify),
  ...royaltyRoutes(json, body),
  ...coachRoutes(json, body, notify),
  ...coachExtraRoutes(json, body),
  ...receiptRoutes(json, body),
  ...incentiveRoutes(json, body),
  ...usernameRoutes(json, body),
  ...xRoutes(json, body),
  ...opsRoutes(json, body, () => ({
    uptimeSecs: Math.round(process.uptime()),
    loops: { engine: process.env.TOME_ENGINE !== "0", ideas: process.env.TOME_IDEAS !== "0", coach: process.env.TOME_COACH !== "0", agents: process.env.TOME_AGENTS !== "0", settle: process.env.TOME_SETTLE !== "0", receipts: process.env.TOME_RECEIPTS !== "0" },
    eventStreams: [...listeners.values()].reduce((n, s) => n + s.size, 0),
  })),
];

const ORIGINS = new Set((process.env.TOME_WEB_ORIGINS ?? "http://127.0.0.1:12200,http://localhost:12200").split(","));

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin;
  if (origin && (ORIGINS.has(origin) || origin.startsWith("chrome-extension://"))) {
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("vary", "origin");
    res.setHeader("access-control-allow-headers", "authorization, content-type, x-tome-user");
    res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
  }
  if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
  try {
    const url = new URL(req.url ?? "/", "http://x");
    // the extension's connect start and claim need no session yet (per-IP limit inside)
    if (await accessPublic(req, res, url.pathname, json, body)) return;
    // the public receipt check and the terms text need no sign-in either (per-IP limit inside)
    if (await receiptsPublic(req, res, url.pathname, json, body)) return;
    // the incentives program as it stands (pool, weights, week), no sign-in (per-IP limit inside)
    if (await incentivesPublic(req, res, url.pathname, json)) return;
    // the rewards leaderboard (signing in only marks your own row) and the username check before sign-up (per IP)
    if (await leaderboardPublic(req, res, url, json)) return;
    if (await usernamePublic(req, res, url, json)) return;
    if (url.pathname === "/api/ready") { await one("select 1"); return json(res, 200, { ready: true }); }
    if (url.pathname === "/api/health") return json(res, 200, { ok: true, privy: Boolean(PRIVY_APP_ID), devAuth: process.env.TOME_DEV_AUTH === "1" });
    for (const [method, re, h] of routes) {
      const m = url.pathname.match(re);
      if (!m || req.method !== method) continue;
      const caller = await authenticate(req);
      if (!caller) return json(res, 401, { error: "sign in first" });
      // the extension gets no prediction markets (Chrome Web Store policy): no outcome reads, no Polymarket, no outcome trades
      if (isExtension(req, caller)) {
        caller.ext = true;
        markExtensionRes(res);
        if (blockedPath(url)) return json(res, 403, { error: EXT_NO_PM });
        const t = url.pathname.match(/^\/api\/trades\/([0-9a-f-]{36})\/(approve|submit)$/);
        if (t && await one("select 1 from trade_requests where id = $1 and user_id = $2 and \"order\"::text ~* '\"outcome:'", [t[1], caller.userId])) return json(res, 403, { error: EXT_NO_PM });
        // a body naming a prediction market is refused before any handler sees it; chat text is the model's to answer (tools refuse there)
        if (req.method === "POST" && !url.pathname.startsWith("/api/chat")) {
          let pre: { v?: unknown; e?: unknown };
          try { pre = { v: await body(req) }; } catch (e) { pre = { e }; }
          (req as any)[PRE_READ] = pre;
          if ("v" in pre && mentionsPredictionMarket(pre.v)) return json(res, 403, { error: EXT_NO_PM });
        }
      }
      // per-user request limits (config limits.chat_per_min, limits.api_per_min)
      const lim = await requestLimits();
      const isChat = url.pathname.startsWith("/api/chat") && url.pathname !== "/api/chat/limits";
      if (!allow(caller.userId, isChat ? "chat" : "api", isChat ? lim.chat : lim.api)) {
        res.setHeader("retry-after", "10");
        return json(res, 429, { error: isChat ? "Too many messages at once. Give it a few seconds." : "Too many requests. Slow down a little." });
      }
      return await h(req, res, caller, m);
    }
    json(res, 404, { error: "not found" });
  } catch (e) {
    if (e instanceof BodyTooLarge && !res.headersSent) { res.setHeader("connection", "close"); json(res, 413, { error: e.message }); return; }
    if (!res.headersSent) json(res, e instanceof z.ZodError ? 400 : 500, { error: e instanceof z.ZodError ? e.issues : (e as Error).message });
    else res.end();
  }
});

// A background loop's promise that rejects with nobody waiting must not take the whole API down (one
// rate-limited price call did, 2026-11-09). Log it with its stack and keep serving. A thrown exception
// outside a promise still ends the process: the state is unknown then, and a supervisor restarts it.
process.on("unhandledRejection", (reason) => {
  const e = reason as Error;
  console.error(`[unhandled rejection] ${e?.stack ?? String(reason)}`);
});
process.on("uncaughtException", (e) => {
  console.error(`[uncaught exception] ${e?.stack ?? String(e)}`);
  process.exit(1);
});

server.listen(PORT, HOST, () => console.log(`tome api on http://${HOST}:${PORT} (privy ${PRIVY_APP_ID ? "on" : "off"}, dev auth ${process.env.TOME_DEV_AUTH === "1" ? "on" : "off"})`));
void applyAdminEnv().catch((e) => console.error(`[admin] ${(e as Error).message}`));
// everyone without a username gets an autogenerated one (idempotent)
void backfillUsernames().then((n) => { if (n) console.log(`[usernames] named ${n} users`); }).catch((e) => console.error(`[usernames] ${(e as Error).message}`));
// the live price feed serves the engine and the approve path of trade requests (no REST wait on approve)
if (process.env.TOME_ENGINE !== "0" || process.env.TOME_LIVE === "1") market.startLive();
// sentiment triggers: Claude reads each new matching post or headline once (capped per strategy per day)
setSentimentClassifier(sentimentClassifier());
if (process.env.TOME_ENGINE !== "0") startEngine(notify);
// prediction market positions close at their settlement price once Hyperliquid settles them (runs with the engine)
if (process.env.TOME_ENGINE !== "0") startOutcomeSettleLoop({ notify });
if (process.env.TOME_IDEAS !== "0") startIdeaLoops();
if (process.env.TOME_COACH !== "0") startCoachLoops(notify);
if (process.env.TOME_TELEGRAM !== "0") startTelegram();
if (process.env.TOME_AGENTS !== "0") startAgentLoops(notify, agentDeps());
if (process.env.TOME_SETTLE !== "0") startSettleLoops();
if (process.env.TOME_RECEIPTS !== "0") startReceiptLoops();
