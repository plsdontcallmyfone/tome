// Chat widgets, trade side (docs/WIDGETS.md "Trading side"). This file owns its own tools and routes;
// tools.ts and server.ts only spread them in, so two sessions can work without touching the same file.
//
// Nothing here places an order. The ticket (quick_trade, POST /api/trades) ends in the same pending trade
// request propose_trade makes, so approval, signing and expiry are the request's own. A watch is a
// strategy with one signal, one trigger and no actions: it can only alert.
import type http from "node:http";
import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { Signal, TriggerOp, type Action, type Limits } from "@tome/core";
import { q, one, config } from "@tome/db";
import { market, type PerpCtx } from "@tome/signals";
import { requestTrade, LimitError, getAccountLimits, markFor, pnlUsd, defaultModeFor, defaultModes, type TradeSource, type TradeView } from "@tome/executor";
import { rulesFor } from "@tome/coach-service";
import { checkDraft } from "./strategy-routes.ts";
import { practiceBalance } from "./practice-routes.ts";
import { tradeMode } from "./trade-mode.ts";
import type { ToolCtx, ToolOutput } from "./tools.ts";

type Json = (res: http.ServerResponse, code: number, body: unknown) => void;
type Body = (req: http.IncomingMessage, max?: number) => Promise<any>;
type Caller = { userId: string };
type Handler = (req: http.IncomingMessage, res: http.ServerResponse, c: Caller, m: RegExpMatchArray) => Promise<void>;
type Notify = (userId: string, ev: any) => void;

/** What the start route answers when a watch is asked to run in practice or live. */
export const WATCH_ALERTS_ONLY = "This is a watch: it only tells you when something happens and never trades, so it cannot run in practice or live. Start it in alerts mode.";

const fin = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const num = (v: unknown): number | null => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
const issues = (e: z.ZodError) => e.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
const COIN = /^[A-Za-z0-9:_-]{1,32}$/;

function schema(z_: z.ZodTypeAny): Anthropic.Tool.InputSchema {
  const s = zodToJsonSchema(z_, { target: "jsonSchema7", $refStrategy: "none" }) as any;
  delete s.$schema;
  return s;
}

// ---- one-off trades: the code path propose_trade uses, shared by the ticket

/** A one-off trade as the user or the model states it (the fields of propose_trade's input). */
export interface OneOffTrade {
  venue: "hyperliquid" | "solana";
  market: string;
  side: "long" | "short";
  sizeUsd: number;
  leverage?: number;
  stopPct?: number;
  targetPct?: number;
  mode: "practice" | "live";
}

/** The Action and limits of a one-off trade, exactly as propose_trade builds them. */
export function oneOffAction(t: OneOffTrade, idPrefix = "chat"): { action: Action; limits: Limits } {
  const sol = t.venue === "solana";
  if (sol && t.side === "short") throw new Error("Solana is spot only: buy and sell, no shorts");
  const lev = sol ? 1 : t.leverage ?? 1;
  const action: Action = {
    id: `${idPrefix}-${Date.now()}`, venue: t.venue, kind: sol ? "buy" : "open", market: t.market, side: sol ? undefined : t.side, size: { usd: t.sizeUsd },
    leverage: sol ? undefined : lev, stopPct: t.stopPct, targetPct: t.targetPct, label: sol ? `Buy ${t.market} with $${t.sizeUsd}` : `${t.side === "long" ? "Long" : "Short"} ${t.market} ${lev}x with $${t.sizeUsd}`,
  };
  // a one-off trade is its own budget; the user's account limits still apply (guard.ts)
  const limits: Limits = { budgetUsd: t.sizeUsd, maxPerTradeUsd: t.sizeUsd, maxLeverage: lev, maxRuns: 1 };
  return { action, limits };
}

/** Ask the user to approve a one-off trade: a pending request through requestTrade, never an order. Throws the refusal. */
export async function requestOneOff(userId: string, t: OneOffTrade, o: { source: TradeSource; plan: string; chatId?: string; notify?: Notify }): Promise<TradeView> {
  const { action, limits } = oneOffAction(t, o.source === "ticket" ? "ticket" : "chat");
  return requestTrade({ userId, source: o.source, chatId: o.chatId, mode: t.mode, action, limits, plan: o.plan, meta: { name: o.source === "ticket" ? "Ticket" : "tome" } }, { notify: o.notify });
}

const TicketBody = z.object({
  venue: z.literal("hyperliquid"),
  market: z.string().regex(COIN),
  side: z.enum(["long", "short"]),
  sizeUsd: z.number().positive().max(1e9),
  leverage: z.number().positive().max(1000),
  stopPct: z.number().positive().max(100).nullable().optional(),
  targetPct: z.number().positive().max(100_000).nullable().optional(),
  mode: z.enum(["practice", "live"]),
}).strict();

/** A refusal the ticket shows as it is (400). */
export class TicketError extends Error {
  issues?: string[];
  constructor(message: string, issues?: string[]) { super(message); this.issues = issues; }
}

/**
 * POST /api/trades: the ticket's Review button. Makes one pending trade request (source "ticket") and
 * returns `{ id, request }`, the data of the normal trade card. Nothing is placed here: the user still
 * approves, and a live trade is still signed on their device. `hlNetwork` is read from config; tests replace it.
 */
export async function placeTicket(userId: string, input: unknown, deps: { notify?: Notify; hlNetwork?: () => Promise<string> } = {}): Promise<{ id: string; request: TradeView }> {
  const p = TicketBody.safeParse(input);
  if (!p.success) throw new TicketError("That ticket cannot be read. Check the market, side, size and leverage.", issues(p.error));
  const t = p.data;
  // Live = Hyperliquid mainnet (owner 2026-12-25). The executor checks the kill switch (hl.mainnet_enabled), the
  // user's own limits and the key; this only refuses a network the venue does not trade on.
  if (t.mode === "live") {
    const net = await (deps.hlNetwork ?? (() => config<string>("hl.network")))();
    if (net !== "mainnet" && net !== "testnet") throw new TicketError(`Hyperliquid trades run on mainnet, not ${net}`);
  }
  const lev = t.leverage;
  const exits = [t.stopPct ? `a ${t.stopPct}% stop` : null, t.targetPct ? `a ${t.targetPct}% target` : null].filter(Boolean).join(" and ");
  const plan = `You set this trade up yourself on the ticket: ${t.side} ${t.market} ${lev}x with $${t.sizeUsd} of margin${exits ? `, with ${exits} on the position` : ", with no stop or target"}.`;
  try {
    const request = await requestOneOff(userId, { ...t, stopPct: t.stopPct ?? undefined, targetPct: t.targetPct ?? undefined }, { source: "ticket", plan, notify: deps.notify });
    return { id: request.id, request };
  } catch (e) {
    // a limit, a market that is not listed, too much leverage, no key that is switched on: nothing was asked
    const err = new TicketError((e as Error).message);
    if (e instanceof LimitError) (err as TicketError & { limit?: string }).limit = e.scope;
    throw err;
  }
}

/** GET /api/trades/ticket-info: what the ticket needs to show before the user presses Review. Unset is null. */
export async function ticketInfo(userId: string) {
  const [practice, live, acct, rules, bal, takerBps] = await Promise.all([
    config<number>("hl.practice_slippage_bps").then(num, () => null),
    config<number>("hl.max_slippage_bps").then(num, () => null),
    getAccountLimits(userId).then((v) => v.limits, () => null),
    rulesFor(userId).catch(() => ({}) as Awaited<ReturnType<typeof rulesFor>>),
    practiceBalance(userId).catch(() => null),
    config<number>("fees.practice_hl_taker_bps").then(num, () => null),
  ]);
  return {
    slippageBps: { practice, live },
    // the user's own rule (set_rules, Coach page); null when they set none
    userMaxLeverage: fin(rules.maxLeverage),
    // the user's account limit on open position value (Limits page, else its config default); null when there is none
    maxExposureUsd: acct?.maxExposureUsd ?? null,
    // practice USDC: the cash a practice open is paid from, the equity at live marks, and the taker fee a practice perp pays
    cashUsd: bal?.cashUsd ?? null,
    equityUsd: bal?.equityUsd ?? null,
    practiceFeeBps: takerBps,
  };
}

// ---- market data for the ticket

function perpView(c: PerpCtx) {
  const oracle = fin(c.oracle), mark = fin(c.mark);
  return {
    coin: c.coin, mark, mid: fin(c.mid), oracle,
    basisPct: mark !== null && oracle !== null && oracle !== 0 ? ((mark - oracle) / oracle) * 100 : null,
    fundingPctPerHour: fin(c.fundingHourly) === null ? null : c.fundingHourly * 100,
    openInterestUsd: fin(c.openInterestUsd), volume24hUsd: fin(c.dayVolumeUsd), change24hPct: fin(c.change24hPct), maxLeverage: fin(c.maxLeverage),
    source: `hyperliquid ${market.network}`,
  };
}

/** Exact name, then upper case, then the dex prefix kept and the ticker upper-cased (`xyz:nvda`). No guessing beyond that. */
function findPerp(all: Map<string, PerpCtx>, coin: string): PerpCtx | null {
  const i = coin.indexOf(":");
  return all.get(coin) ?? all.get(coin.toUpperCase()) ?? (i > 0 ? all.get(`${coin.slice(0, i)}:${coin.slice(i + 1).toUpperCase()}`) : undefined) ?? null;
}

/** Markets whose name starts with the text, then those that contain it, each by 24h volume. No text: the most traded. */
export function searchPerps(all: Iterable<PerpCtx>, text: string, limit: number) {
  const t = text.trim().toUpperCase();
  const rank = (c: PerpCtx): number => {
    if (!t) return 0;
    const name = c.coin.toUpperCase(), ticker = name.includes(":") ? name.slice(name.indexOf(":") + 1) : name;
    if (name.startsWith(t) || ticker.startsWith(t)) return 0;
    return name.includes(t) ? 1 : -1;
  };
  return [...all]
    .map((c) => ({ c, r: rank(c) }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || (fin(b.c.dayVolumeUsd) ?? 0) - (fin(a.c.dayVolumeUsd) ?? 0))
    .slice(0, limit)
    .map(({ c }) => ({ coin: c.coin, mark: fin(c.mark), maxLeverage: fin(c.maxLeverage), volume24hUsd: fin(c.dayVolumeUsd) }));
}

/** `?limit=` within the configured bounds; anything unreadable falls back to the default. */
async function limitOf(u: URL, defKey: string, maxKey: string): Promise<number> {
  const [def, max] = [Number(await config<number>(defKey)), Number(await config<number>(maxKey))];
  const asked = Number(u.searchParams.get("limit"));
  return Math.min(max, Number.isInteger(asked) && asked > 0 ? asked : def);
}

// ---- watch

const WatchInput = z.object({
  name: z.string().min(1).max(80).describe("a short name the alert carries, e.g. 'BTC above 100k'"),
  signal: Signal.describe("the one thing to watch, same shape as a strategy signal"),
  trigger: z.object({
    op: TriggerOp,
    value: z.number().optional().describe("the threshold; leave out only for op event"),
    windowSecs: z.number().int().positive().optional().describe("needed for change_pct ops"),
    label: z.string().min(1).describe("plain words, e.g. 'BTC above $100,000'"),
  }),
  frequency: z.enum(["once", "every_time"]).describe("once: tell the user the first time and finish. every_time: tell them each time it happens again"),
});

/** The draft of a watch: one signal, one trigger, no actions. Its limits come from config: it never trades, but a draft needs valid ones. */
export async function watchDraft(w: z.infer<typeof WatchInput>) {
  const [budgetUsd, maxPerTradeUsd, maxLeverage, everyTime] = await Promise.all([
    config<number>("watch.budget_usd"), config<number>("watch.max_per_trade_usd"), config<number>("watch.max_leverage"), config<number>("watch.every_time_max_runs"),
  ]);
  return {
    name: w.name,
    thesis: `Tell me when: ${w.trigger.label}`,
    signals: [w.signal],
    triggers: [{ id: "t1", signal: w.signal.id, ...w.trigger }],
    actions: [],
    limits: { budgetUsd: Number(budgetUsd), maxPerTradeUsd: Number(maxPerTradeUsd), maxLeverage: Number(maxLeverage), maxRuns: w.frequency === "once" ? 1 : Number(everyTime) },
    watch: true,
  };
}

// ---- tools

const TicketInput = z.object({
  market: z.string().min(1).max(32).describe("Hyperliquid perp, e.g. ETH, SOL, xyz:NVDA"),
  side: z.enum(["long", "short"]).optional(),
  sizeUsd: z.number().positive().optional().describe("margin in USD, only if the user gave it"),
  leverage: z.number().positive().max(1000).optional(),
  stopPct: z.number().positive().max(100).optional().describe("loss on the position that closes it, only if the user gave it"),
  targetPct: z.number().positive().optional().describe("gain on the position that closes it, only if the user gave it"),
  mode: z.enum(["practice", "live"]).optional().describe("only if the user asked; left out, live when a Hyperliquid wallet is switched on, else practice"),
});

const PortfolioInput = z.object({ mode: z.enum(["practice", "live"]).optional().describe("leave out: live when the user has a wallet switched on, else practice") });

/** Tool definitions the model sees. */
export const tradeToolDefs: Anthropic.Beta.BetaTool[] = [
  {
    name: "quick_trade",
    description: "Show a trade ticket the user fills in and reviews themselves. Use when the user wants to set up a trade by hand or asks for a ticket; pass only the fields they stated. It places nothing and asks nothing.",
    input_schema: schema(TicketInput),
    eager_input_streaming: true,
  },
  {
    name: "my_portfolio",
    description: "Show what the user holds in tome as a card: open positions at the live price, profit and loss, and recent activity. Use when the user asks about their portfolio, positions, balance of trades or how they are doing in tome. Practice and live are never mixed.",
    input_schema: schema(PortfolioInput),
    eager_input_streaming: true,
  },
  {
    name: "watch",
    description: "Save a watch that tells the user when something happens, without trading. Use when the user asks to be told, alerted or pinged when a price, rate, post or headline does something. The user starts it on the card.",
    input_schema: schema(WatchInput),
    eager_input_streaming: true,
  },
];

/** Runs one of this file's tools; null when the name is not ours. */
export async function runTradeTool(name: string, input: unknown, ctx: ToolCtx): Promise<ToolOutput | null> {
  if (name === "quick_trade") {
    const p = TicketInput.safeParse(input);
    if (!p.success) return { result: { error: "invalid ticket", issues: issues(p.error) }, isError: true };
    const c = await market.perp(p.data.market).catch(() => null);
    if (!c) return { result: { error: `${p.data.market} is not a Hyperliquid perp. No ticket was shown.` }, isError: true };
    const t = p.data;
    // live by default when a Hyperliquid wallet is switched on; else practice, and the ticket says why
    const chosen = t.mode ? null : await defaultModeFor(ctx.userId, "hyperliquid");
    const modeNote = chosen && chosen.mode === "practice" ? chosen.reason : null;
    const data = { market: c.coin, side: t.side ?? null, sizeUsd: t.sizeUsd ?? null, leverage: t.leverage ?? null, stopPct: t.stopPct ?? null, targetPct: t.targetPct ?? null, mode: t.mode ?? chosen!.mode, modeNote };
    return {
      result: { shown: true, ticket: data, note: "The user now sees a ticket they fill in and review themselves. NOTHING HAS TRADED and nothing was asked: pressing Review on it makes the usual trade request they then approve or reject." },
      card: { kind: "ticket", data },
    };
  }
  if (name === "my_portfolio") {
    const p = PortfolioInput.safeParse(input ?? {});
    if (!p.success) return { result: { error: "invalid input", issues: issues(p.error) }, isError: true };
    const mode = p.data.mode ?? (await defaultModes(ctx.userId)).mode;
    const data = await portfolio(ctx.userId, mode, Number(await config<number>("strategy.activity_limit")));
    // the chart's points stay on the card: the model needs the figures, not the series
    const { points, activity, ...rest } = data;
    // live: what the user's own wallets hold, read from the venues (none read is said, never guessed)
    const wallets = mode === "live" ? (await tradeMode(ctx.userId).catch(() => null))?.balances ?? null : undefined;
    const extra = wallets === undefined ? {} : { wallets };
    return { result: { ...rest, ...extra, activity: activity.slice(0, 10) }, card: { kind: "portfolio", data: { ...rest, ...extra, points, activity } } };
  }
  if (name === "watch") {
    const p = WatchInput.safeParse(input);
    if (!p.success) return { result: { error: "invalid watch", issues: issues(p.error) }, isError: true };
    const checked = await checkDraft(await watchDraft(p.data));
    if (!checked.ok) return { result: { error: checked.error, issues: checked.issues, note: "Nothing was saved. Fix the watch and call again." }, isError: true };
    // saved like any draft (revision 1), in alerts mode: the only mode a watch can run in
    const row = await one<{ id: string }>(
      `with s as (insert into strategies (user_id, chat_id, draft, mode, status) values ($1,$2,$3,'alerts','draft') returning id, draft)
       insert into strategy_revisions (strategy_id, n, draft, source) select id, 1, draft, 'created' from s returning strategy_id as id`,
      [ctx.userId, ctx.chatId, JSON.stringify(checked.draft)],
    );
    return {
      result: { saved: true, strategyId: row!.id, frequency: p.data.frequency, maxAlerts: checked.draft.limits.maxRuns, note: "Saved as a watch. It is not running yet: the user starts it on the card. It only sends alerts and never trades." },
      card: { kind: "watch", data: { id: row!.id, draft: checked.draft } },
    };
  }
  return null;
}

// ---- portfolio

/** The networks live money sits on (Live = mainnet). A fixed list in code, as in trade-keys.ts: not a limit. */
const MAINNETS = "('mainnet', 'arbitrum', 'base', 'ethereum')";

/**
 * Everything the user holds and did in one mode, across strategies, agents and one-off trades (a one-off
 * position has no strategy, so ownership goes through the position's account). Practice and live are
 * never mixed. The sums are the per-strategy pnl route's, over the whole account.
 */
export async function portfolio(userId: string, mode: "practice" | "live", limit: number) {
  // live is real money: mainnet only (Live = mainnet, owner 2026-12-25). Older testnet live rows are not shown here.
  const net = mode === "live" ? ` and coalesce(p.network, a.network) in ${MAINNETS}` : "";
  const closed = await q<{ ms: string; pnl_usd: string }>(
    `select (extract(epoch from p.closed_at) * 1000)::bigint as ms, p.pnl_usd from positions p join accounts a on a.id = p.account_id
      where a.user_id = $1 and p.mode = $2 and p.closed_at is not null and p.pnl_usd is not null${net} order by p.closed_at, p.id`,
    [userId, mode],
  );
  let sum = 0;
  const points = closed.map((p) => [Number(p.ms), (sum += Number(p.pnl_usd))] as [number, number]);
  const held = await q<any>(
    `select p.id, p.strategy_id, s.draft->>'name' as strategy_name, p.venue, coalesce(p.network, a.network) as network, p.market, p.side, p.size, p.entry_px, p.stop_px, p.target_px, p.opened_at
       from positions p join accounts a on a.id = p.account_id left join strategies s on s.id = p.strategy_id
      where a.user_id = $1 and p.mode = $2 and p.closed_at is null${net} order by p.opened_at desc, p.id`,
    [userId, mode],
  );
  // priced now, from the venue; a position that cannot be priced has no figure, and then neither has the total
  let unrealised: number | null = 0;
  const open = [];
  for (const p of held) {
    let markPx: number | null = null, u: number | null = null;
    try {
      markPx = fin(await markFor(p));
      u = markPx === null ? null : fin(pnlUsd(p.side, Number(p.entry_px), markPx, Number(p.size)));
    } catch { /* not readable right now */ }
    unrealised = unrealised === null || u === null ? null : unrealised + u;
    open.push({
      id: p.id as string, strategyId: (p.strategy_id as string | null) ?? null, strategyName: (p.strategy_name as string | null) ?? null, market: p.market as string, side: p.side as string,
      size: num(p.size), entryPx: num(p.entry_px), stopPx: num(p.stop_px), targetPx: num(p.target_px), markPx, unrealisedUsd: u, openedAt: p.opened_at as Date,
    });
  }
  const orders = await q<any>(
    `select o.id, o.strategy_id, s.draft->>'name' as strategy_name, o.mode, o.market, o.side, o.size_usd, o.leverage, o.status, o.fill_px, o.fill_sz, o.created_at
       from orders o join accounts a on a.id = o.account_id left join strategies s on s.id = o.strategy_id
      where a.user_id = $1 and o.mode = $2${mode === "live" ? ` and a.network in ${MAINNETS}` : ""} order by o.created_at desc limit $3`,
    [userId, mode, limit],
  );
  const requests = await q<any>(
    `select t.id, t.strategy_id, s.draft->>'name' as strategy_name, t.kind, t.status, t.created_at, t."order"->>'market' as market, t."order"->>'side' as side, t."order"->>'size_usd' as size_usd,
            t."order"->>'leverage' as leverage, t."order"->>'mode' as mode, t.result->>'reason' as reason
       from trade_requests t left join strategies s on s.id = t.strategy_id
      where t.user_id = $1 and t."order"->>'mode' = $2${mode === "live" ? ` and coalesce(t."order"->>'network', 'mainnet') in ${MAINNETS}` : ""} order by t.created_at desc limit $3`,
    [userId, mode, limit],
  );
  const activity = [
    ...orders.map((o) => ({ kind: "order" as const, id: o.id, market: o.market, side: o.side, size_usd: num(o.size_usd), leverage: num(o.leverage), status: o.status, fill_px: num(o.fill_px), fill_sz: num(o.fill_sz), mode: o.mode, at: o.created_at as Date, strategyId: o.strategy_id ?? null, strategyName: o.strategy_name ?? null })),
    ...requests.map((t) => ({
      kind: "request" as const, id: t.id, request_kind: t.kind, market: t.market, side: t.side, size_usd: num(t.size_usd), leverage: num(t.leverage), status: t.status, mode: t.mode,
      // why it did not happen, for a refused, expired or failed request only
      reason: ["failed", "rejected", "expired"].includes(t.status) ? (t.reason as string | null) : null,
      at: t.created_at as Date, strategyId: t.strategy_id ?? null, strategyName: t.strategy_name ?? null,
    })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, limit);
  // practice: the one practice USDC balance (cash, and cash plus the open positions at live marks); live has none here
  const bal = mode === "practice" ? await practiceBalance(userId) : null;
  return { mode, realisedUsd: sum, unrealisedUsd: unrealised, closed: closed.length, points, open, activity, cashUsd: bal?.cashUsd ?? null, equityUsd: bal?.equityUsd ?? null };
}

// ---- routes

export function tradeWidgetRoutes(json: Json, body: Body, notify: Notify): [string, RegExp, Handler][] {
  return [
    ["GET", /^\/api\/market\/perp$/, async (req, res) => {
      const coin = new URL(req.url ?? "/", "http://x").searchParams.get("coin") ?? "";
      if (!COIN.test(coin)) return json(res, 400, { error: "coin is required" });
      // a venue that cannot be read is an error (500), not "not listed"
      const hit = findPerp(await market.perps(), coin);
      if (!hit) return json(res, 404, { error: `${coin} is not listed on Hyperliquid` });
      json(res, 200, perpView(hit));
    }],
    ["GET", /^\/api\/market\/search$/, async (req, res) => {
      const u = new URL(req.url ?? "/", "http://x");
      const text = (u.searchParams.get("q") ?? "").slice(0, 32);
      const limit = await limitOf(u, "market.search_limit", "market.search_max");
      json(res, 200, { rows: searchPerps((await market.perps()).values(), text, limit) });
    }],
    ["GET", /^\/api\/trades\/ticket-info$/, async (_q, res, c) => { json(res, 200, await ticketInfo(c.userId)); }],
    ["POST", /^\/api\/trades$/, async (req, res, c) => {
      let b: unknown;
      try { b = await body(req); } catch { return json(res, 400, { error: "The request could not be read." }); }
      try { json(res, 200, await placeTicket(c.userId, b, { notify })); }
      catch (e) {
        if (!(e instanceof TicketError)) throw e;
        const limit = (e as TicketError & { limit?: string }).limit;
        json(res, 400, { error: e.message, ...(e.issues ? { issues: e.issues } : {}), ...(limit ? { limit } : {}) });
      }
    }],
    ["GET", /^\/api\/portfolio$/, async (req, res, c) => {
      const u = new URL(req.url ?? "/", "http://x");
      // no mode asked: the user's default (live when a wallet is switched on, else practice)
      const mode = u.searchParams.get("mode") ?? (await defaultModes(c.userId)).mode;
      if (mode !== "practice" && mode !== "live") return json(res, 400, { error: "mode must be practice or live" });
      json(res, 200, await portfolio(c.userId, mode, await limitOf(u, "strategy.activity_limit", "strategy.activity_max")));
    }],
  ];
}
