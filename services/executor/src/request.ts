// The one gate every trade goes through (docs/KEYS.md N5): tome always asks first.
//
// requestTrade / requestClose do everything slow at once (limits, the account, market metadata, size, a
// quote) and store a row the user answers. approveTrade flips it atomically, takes one fresh price,
// refuses when the price moved too far from the quote, and calls the executor directly. There is no model
// call anywhere on the approve path. Stops, targets and stop-everything never come through here: they
// were on the card the user approved and fire by themselves.
import { performance } from "node:perf_hooks";
import { PublicKey } from "@solana/web3.js";
import type { Action, Limits } from "@tome/core";
import { one, q, config } from "@tome/db";
import { InfoClient, loadPerpMarket, type Network } from "@tome/hl";
import { market } from "@tome/signals";
import { cpOut } from "@tome/sol";
import { execute, closePosition, hlBuilder, hlLiveAccount, practiceAccount, practiceSlipBps, maxSlipBps, type ExecResult } from "./execute.ts";
import { guardOpenOrKill, LimitError, type KillResult } from "./guard.ts";
import { exitPrices, lamportsForUsd, perpOrderSize, pnlUsd, tokenUsdFromFill, usdOf } from "./sizing.ts";
import { assertDevnet, markFor, poolFor, solLiveAccount, solPracticeAccount, solUsd } from "./sol.ts";
import { keyState } from "./live-account.ts";

export type TradeNotify = (userId: string, event: Record<string, unknown>) => void;
export type TradeSource = "chat" | "strategy" | "agent";
export type TradeStatus = "pending" | "approved" | "rejected" | "expired" | "executed" | "failed";

export interface RequestInput {
  userId: string;
  source: TradeSource;
  strategyId?: string;
  agentId?: string;
  chatId?: string;
  mode: "practice" | "live";
  action: Action;
  limits: Limits;
  /** tome's reasoning, a few short lines; shown on the card */
  plan: string;
  /** bookkeeping for the source: { name, fire } for strategies, { name, cites } for agents */
  meta?: Record<string, unknown>;
}
export interface CloseInput {
  userId: string;
  source: TradeSource;
  strategyId?: string;
  agentId?: string;
  chatId?: string;
  positionIds: string[];
  /** why the positions are being closed; becomes the close reason on the position */
  reason: string;
  plan: string;
  actionId?: string;
  meta?: Record<string, unknown>;
}
export interface TradeDeps {
  notify?: TradeNotify;
  /** the price approve compares with the quote; tests replace it */
  price?: (order: Record<string, any>) => Promise<number>;
}

const short = (s: string) => (s.length > 12 ? `${s.slice(0, 6)}...${s.slice(-4)}` : s);
const money = (n: unknown) => (n !== null && Number.isFinite(Number(n)) ? `$${Number(Number(n).toFixed(2))}` : "an unset amount");
const planText = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 400) || "No plan was given.";

/** One plain line for notifications: what is being asked. */
export function summarize(kind: string, o: Record<string, any>): string {
  const name = o.venue === "solana" ? short(String(o.market)) : String(o.market);
  if (kind === "close") return `Close ${name}${o.side ? ` ${o.side}` : ""} (${o.mode})`;
  if (o.venue === "solana") return `Buy ${name} with ${money(o.size_usd)} (${o.mode})`;
  return `${o.side === "short" ? "Short" : "Long"} ${name} ${o.leverage}x with ${money(o.size_usd)} margin (${o.mode})`;
}

/** What the API and the card see: the row without the executor's internals. */
export function tradeView(r: any) {
  const { action: _a, limits: _l, ...order } = r.order ?? {};
  return {
    id: r.id as string, source: r.source as TradeSource, kind: r.kind as "open" | "close", strategyId: r.strategy_id, agentId: r.agent_id, chatId: r.chat_id,
    name: (r.meta?.name as string | undefined) ?? null, order, plan: r.plan as string, quote: r.quote, exits: r.exits, status: r.status as TradeStatus,
    expiresAt: r.expires_at, decidedAt: r.decided_at, executedAt: r.executed_at, result: r.result, latencyMs: r.latency_ms as number | null, createdAt: r.created_at,
    summary: summarize(r.kind, r.order ?? {}), serverNow: new Date().toISOString(),
  };
}
export type TradeView = ReturnType<typeof tradeView>;

async function insert(x: { userId: string; source: TradeSource; strategyId?: string; agentId?: string; chatId?: string; meta?: Record<string, unknown> }, kind: "open" | "close", order: unknown, plan: string, quote: unknown, exits: unknown): Promise<any> {
  const ttl = Number(await config<number>("trade.approval_ttl_secs"));
  return one<any>(
    `insert into trade_requests (user_id, source, strategy_id, agent_id, chat_id, kind, "order", plan, quote, exits, meta, expires_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, now() + make_interval(secs => $12)) returning *`,
    [x.userId, x.source, x.strategyId ?? null, x.agentId ?? null, x.chatId ?? null, kind, JSON.stringify(order), planText(plan), JSON.stringify(quote), JSON.stringify(exits), JSON.stringify(x.meta ?? {}), ttl],
  );
}

function announce(row: any, notify?: TradeNotify) {
  const v = tradeView(row);
  notify?.(row.user_id, {
    type: "trade_request", requestId: row.id, source: row.source, kind: row.kind, mode: row.order.mode, strategyId: row.strategy_id, agentId: row.agent_id, name: v.name,
    summary: v.summary, plan: row.plan, expiresAt: row.expires_at, detail: `${v.summary}. ${row.plan} Nothing trades until you approve; the request expires at ${new Date(row.expires_at).toISOString().slice(11, 19)} UTC.`,
  });
}

/** A refusal before the request could be made is kept as a failed row, so the history shows it and a strategy does not ask again at once. */
async function recordRefusal(x: RequestInput, why: string): Promise<void> {
  const a = x.action;
  await q(
    `insert into trade_requests (user_id, source, strategy_id, agent_id, chat_id, kind, "order", plan, meta, status, expires_at, decided_at, result)
     values ($1,$2,$3,$4,$5,'open',$6,$7,$8,'failed', now(), now(), $9)`,
    [x.userId, x.source, x.strategyId ?? null, x.agentId ?? null, x.chatId ?? null, JSON.stringify({ venue: a.venue, mode: x.mode, market: a.market, side: a.side ?? "long", size_usd: "usd" in a.size ? a.size.usd : (x.limits.budgetUsd * a.size.pctOfBudget) / 100, leverage: a.leverage ?? 1, action: a, limits: x.limits }),
      planText(x.plan), JSON.stringify(x.meta ?? {}), JSON.stringify({ ok: false, reason: why, stage: "request" })],
  ).catch(() => {});
}

/**
 * Ask the user to approve an open. Runs the same checks an open runs (limits, the venue's rules, the
 * account), resolves everything the executor will need, stores the request and tells the user.
 * Throws (LimitError or a plain refusal) when the trade could not be placed anyway; nothing is asked then.
 */
export async function requestTrade(x: RequestInput, deps: TradeDeps = {}): Promise<TradeView> {
  let row: any;
  try {
    const built = x.action.venue === "solana" ? await resolveSol(x) : await resolveHl(x);
    row = await insert(x, "open", built.order, x.plan, built.quote, built.exits);
  } catch (e) {
    // a second request for the same strategy action while one is still waiting is not an error worth keeping
    if ((e as { code?: string }).code === "23505") throw new Error("a request for this trade is already waiting for your answer");
    await recordRefusal(x, (e as Error).message);
    throw e;
  }
  announce(row, deps.notify);
  return tradeView(row);
}

async function resolveHl(x: RequestInput) {
  const a = x.action;
  if (a.venue !== "hyperliquid") throw new Error(`${a.venue} is not a venue tome trades on`);
  if (a.kind !== "open" || !a.side) throw new Error("a Hyperliquid trade request needs a side (long or short)");
  const lev = Math.min(a.leverage ?? 1, x.limits.maxLeverage);
  const usd = usdOf(a, x.limits);
  const ctx = await market.perp(a.market);
  if (lev > ctx.maxLeverage) throw new Error(`${a.market} allows at most ${ctx.maxLeverage}x`);
  await guardOpenOrKill({ strategyId: x.strategyId, userId: x.userId, mode: x.mode, limits: x.limits, usd, leverage: lev });
  let accountId: string, label: string, network: string, px: number, source: string, szDecimals = ctx.szDecimals, assetIndex: number | undefined;
  let slip: number, estSlip: number | null = null, feeUsd: number | null = null, feeNote: string | null = null;
  if (x.mode === "practice") {
    accountId = await practiceAccount(x.userId);
    label = "Practice account";
    network = market.network;
    px = ctx.mid ?? ctx.mark;
    source = `Hyperliquid ${market.network} ${market.live ? "live feed" : "snapshot"}`;
    slip = await practiceSlipBps();
    estSlip = slip; // a practice fill applies exactly this
  } else {
    const { net, acct } = await hlLiveAccount(x.userId);
    await hlBuilder(acct); // an older connection must have approved the builder fee
    accountId = acct.id;
    label = acct.key_label ? `${acct.key_label} (Hyperliquid ${short(String(acct.address))})` : `Hyperliquid ${short(String(acct.address))}`;
    network = net;
    const info = InfoClient.forNetwork(net);
    const m = await loadPerpMarket(info, a.market);
    assetIndex = m.assetIndex; szDecimals = m.szDecimals;
    px = Number((await info.allMids())[a.market]);
    if (!Number.isFinite(px)) throw new Error(`no ${net} mid for ${a.market}`);
    source = `Hyperliquid ${net}`;
    slip = await maxSlipBps();
    const builder = (await config<string | null>("fees.builder_address").catch(() => null)) ?? null;
    if (builder) {
      // tome's builder fee is in tenths of a basis point of the position value; the venue's own fee depends on the user's tier and is not estimated
      const tenths = Number(await config<number>("fees.hl_perp_builder_tenths_bp"));
      feeUsd = (usd * lev * tenths) / 100_000;
      feeNote = "tome fee; Hyperliquid's own fee is added by the venue";
    }
  }
  const size = perpOrderSize(usd, lev, px, szDecimals);
  const ex = exitPrices(px, a.side, lev, a.stopPct, a.targetPct);
  return {
    order: { venue: "hyperliquid", network, mode: x.mode, market: a.market, resolved_market: ctx.coin, side: a.side, size_usd: usd, leverage: lev, notional_usd: usd * lev, size, account_id: accountId, account_label: label, max_slippage_bps: slip, asset_index: assetIndex ?? null, sz_decimals: szDecimals, action: a, limits: x.limits },
    quote: { px, at: new Date().toISOString(), source, est_fee_usd: feeUsd, fee_note: feeNote, est_slippage_bps: estSlip, route: null },
    exits: { stop_pct: a.stopPct ?? null, target_pct: a.targetPct ?? null, stop_px: ex.stop, target_px: ex.target },
  };
}

/** USD per token a buy of `usd` gets from the devnet pool right now, and how far that is from the pool's spot price. */
async function solBuyQuote(mintStr: string, usd: number) {
  const mint = new PublicKey(mintStr);
  const [su, pool] = await Promise.all([solUsd(), poolFor(mint)]);
  const lamports = lamportsForUsd(usd, su);
  const out = cpOut(pool.reserveQuote, pool.reserveBase, lamports);
  if (out <= 0n) throw new Error("the pool quotes nothing for this size");
  const f = tokenUsdFromFill(lamports, out, pool.decimals, su);
  const spot = Number(pool.reserveQuote) / 1e9 / (Number(pool.reserveBase) / 10 ** pool.decimals);
  return { px: f.usd, tokens: f.tokens, impactBps: spot > 0 ? (f.solPerToken / spot - 1) * 10_000 : null };
}

async function resolveSol(x: RequestInput) {
  const a = x.action;
  await assertDevnet();
  if (a.kind !== "buy" && a.kind !== "open") throw new Error("a Solana trade request is a buy");
  if (a.side === "short") throw new Error("Solana is spot only: tome can buy and sell tokens there, not short them");
  try { new PublicKey(a.market); } catch { throw new Error(`${a.market} is not a Solana token address`); }
  const usd = usdOf(a, x.limits);
  await guardOpenOrKill({ strategyId: x.strategyId, userId: x.userId, mode: x.mode, limits: x.limits, usd, leverage: 1 });
  const qd = await solBuyQuote(a.market, usd);
  let accountId: string, label: string, slip: number;
  if (x.mode === "practice") {
    accountId = await solPracticeAccount(x.userId);
    label = "Practice account";
    slip = Number(await config<number>("sol.practice_slippage_bps"));
  } else {
    const acct = await solLiveAccount(x.userId);
    accountId = acct.id;
    label = keyState(acct) === "on" ? `${acct.key_label} (Solana ${short(String(acct.address))})` : `Solana vault ${short(String(acct.mandate))}`;
    slip = Number(await config<number>("sol.max_slippage_bps"));
  }
  const ex = exitPrices(qd.px, "long", 1, a.stopPct, a.targetPct);
  return {
    order: { venue: "solana", network: "devnet", mode: x.mode, market: a.market, side: "long", size_usd: usd, leverage: 1, notional_usd: usd, size: qd.tokens, account_id: accountId, account_label: label, max_slippage_bps: slip, action: a, limits: x.limits },
    // the pool's own fee is inside the quoted price, so the price impact below already includes it
    quote: { px: qd.px, at: new Date().toISOString(), source: "devnet pool quote", est_fee_usd: null, fee_note: null, est_slippage_bps: qd.impactBps, route: "testamm pool on Solana devnet (the only venue there)" },
    exits: { stop_pct: a.stopPct ?? null, target_pct: a.targetPct ?? null, stop_px: ex.stop, target_px: ex.target },
  };
}

/** Ask the user to approve closing positions early (an agent's or a strategy's decision, not a stop or target). */
export async function requestClose(x: CloseInput, deps: TradeDeps = {}): Promise<TradeView | null> {
  const open = await q<any>(
    `select p.*, a.address, a.mandate from positions p join accounts a on a.id = p.account_id
      where p.id = any($1::uuid[]) and a.user_id = $2 and p.closed_at is null order by p.opened_at`,
    [x.positionIds, x.userId],
  );
  if (open.length === 0) return null;
  const p0 = open[0];
  let mark: number | null = null, pnl: number | null = null;
  try {
    mark = await markFor(p0);
    pnl = 0;
    for (const p of open) pnl += pnlUsd(p.side, Number(p.entry_px), p.market === p0.market ? mark : await markFor(p), Number(p.size));
  } catch { mark = null; pnl = null; }
  const label = p0.address === "practice" ? "Practice account" : p0.venue === "solana" ? `Solana vault ${short(String(p0.mandate ?? p0.address))}` : `Hyperliquid ${short(String(p0.address))}`;
  const order = {
    venue: p0.venue, network: p0.venue === "solana" ? "devnet" : p0.mode === "practice" ? market.network : await config<Network>("hl.network"), mode: p0.mode, market: p0.market, side: p0.side,
    size_usd: open.reduce((s, p) => s + Number(p.margin_usd ?? Number(p.entry_px) * Number(p.size)), 0), leverage: null, size: open.reduce((s, p) => s + Number(p.size), 0),
    account_id: p0.account_id, account_label: label, max_slippage_bps: p0.venue === "solana" ? Number(await config<number>(p0.mode === "practice" ? "sol.practice_slippage_bps" : "sol.max_slippage_bps")) : p0.mode === "practice" ? await practiceSlipBps() : await maxSlipBps(),
    position_ids: open.map((p) => p.id), reason: x.reason, action: { id: x.actionId ?? `close-${p0.market}` },
  };
  const quote = { px: mark, at: new Date().toISOString(), source: p0.venue === "solana" ? "devnet pool quote" : `Hyperliquid ${market.network}`, est_fee_usd: null, fee_note: null, est_slippage_bps: null, route: null, entry_px: Number(p0.entry_px), est_pnl_usd: pnl };
  let row: any;
  try {
    row = await insert(x, "close", order, x.plan, quote, null);
  } catch (e) {
    if ((e as { code?: string }).code === "23505") return null; // already asked
    throw e;
  }
  announce(row, deps.notify);
  return tradeView(row);
}

/** The price an approve is checked against: the live feed when it is on, a fresh read otherwise. */
async function livePrice(o: Record<string, any>): Promise<number> {
  if (o.venue === "solana") return (await solBuyQuote(o.market, Number(o.size_usd))).px;
  if (o.mode === "practice" || o.network === market.network) {
    // the websocket mid when the feed is on (no network wait); a fresh REST read otherwise
    const now = market.midNow(String(o.resolved_market ?? o.market));
    if (now !== null) return now;
    const c = await market.perp(o.market);
    return c.mid ?? c.mark;
  }
  const px = Number((await InfoClient.forNetwork(o.network as Network).allMids())[o.market]);
  if (!Number.isFinite(px)) throw new Error(`no ${o.network} mid for ${o.market}`);
  return px;
}

async function finish(row: any, status: "executed" | "failed", result: Record<string, unknown>, latencyMs: number | null, notify?: TradeNotify): Promise<any> {
  const done = await one<any>(
    "update trade_requests set status = $2, result = $3, latency_ms = $4, executed_at = case when $2 = 'executed' then now() else executed_at end where id = $1 returning *",
    [row.id, status, JSON.stringify(result), latencyMs],
  );
  notify?.(row.user_id, { type: "trade_update", requestId: row.id, status });
  return done;
}

const fail = async (row: any, why: string, notify?: TradeNotify, extra: Record<string, unknown> = {}) => {
  const done = await finish(row, "failed", { ok: false, reason: why, ...extra }, null, notify);
  notify?.(row.user_id, { type: "action", requestId: row.id, strategyId: row.strategy_id, actionId: row.order?.action?.id, ok: false, status: "rejected", detail: `${summarize(row.kind, row.order)} was not placed: ${why}` });
  return done;
};

/**
 * The user said yes. Atomic (a second approve changes nothing), no model call, nothing slow: one price,
 * the drift check, then the executor. Returns the request as it stands afterwards.
 */
export async function approveTrade(id: string, userId: string, deps: TradeDeps = {}): Promise<TradeView> {
  const t0 = performance.now();
  const row = await one<any>(
    "update trade_requests set status = 'approved', decided_at = now() where id = $1 and user_id = $2 and status = 'pending' and expires_at > now() returning *",
    [id, userId],
  );
  if (!row) {
    const cur = await one<any>("select * from trade_requests where id = $1 and user_id = $2", [id, userId]);
    if (!cur) throw new Error("no such trade request");
    if (cur.status === "pending") return tradeView((await expireOne(cur.id, deps.notify)) ?? (await one<any>("select * from trade_requests where id = $1", [id])));
    return tradeView(cur); // already answered: approving twice is safe
  }
  const o = row.order as Record<string, any>;
  try {
    if (row.kind === "close") return tradeView(await runClose(row, t0, deps.notify));
    // one fresh price; the limits are checked again inside the executor (guardOpenOrKill), on current numbers
    const fresh = await (deps.price ?? livePrice)(o);
    const quoted = Number(row.quote?.px);
    const drift = (Math.abs(fresh - quoted) / quoted) * 10_000;
    const maxDrift = Number(await config<number>("trade.max_drift_bps"));
    if (!(drift <= maxDrift)) {
      return tradeView(await fail(row, `The price moved ${(drift / 100).toFixed(2)}% since you were asked (from ${+quoted.toPrecision(7)} to ${+fresh.toPrecision(7)}), more than the ${(maxDrift / 100).toFixed(2)}% allowed. Nothing was traded.`, deps.notify, { drift_bps: Math.round(drift), quoted_px: quoted, fresh_px: fresh }));
    }
    let sentAt: number | null = null;
    const r = await execute({
      strategyId: row.strategy_id ?? undefined, userId, mode: o.mode, action: o.action as Action, limits: o.limits as Limits,
      prepared: { px: fresh, assetIndex: o.asset_index ?? undefined, szDecimals: o.sz_decimals ?? undefined },
      onSend: () => { sentAt ??= performance.now(); },
    });
    const total = Math.round(performance.now() - t0);
    const latency = sentAt === null ? null : Math.max(0, Math.round(sentAt - t0));
    if (!r.ok || !r.positionId) return tradeView(await fail(row, r.detail, deps.notify, { orderId: r.orderId ?? null, total_ms: total }));
    const pos = await one<any>("select entry_px, size, stop_px, target_px from positions where id = $1", [r.positionId]);
    const done = await finish(row, "executed", {
      ok: true, status: r.status, detail: r.detail, orderId: r.orderId, positionId: r.positionId, fill_px: Number(pos.entry_px), fill_sz: Number(pos.size),
      stop_px: pos.stop_px === null ? null : Number(pos.stop_px), target_px: pos.target_px === null ? null : Number(pos.target_px), fresh_px: fresh, drift_bps: Math.round(drift), total_ms: total,
    }, latency, deps.notify);
    console.log(`[trade] ${row.id} ${o.mode} ${o.market}: approve to order sent ${latency} ms, done in ${total} ms`);
    await afterOpen(done, r);
    deps.notify?.(userId, { type: "action", requestId: row.id, strategyId: row.strategy_id, actionId: o.action?.id, latencyMs: latency, ...r });
    if (row.source === "agent") deps.notify?.(userId, { type: "agent", agentId: row.agent_id, name: row.meta?.name, mode: o.mode, outcome: "opened", detail: r.detail, positionId: r.positionId, requestId: row.id });
    return tradeView(done);
  } catch (e) {
    const why = (e as Error).message;
    const done = await fail(row, why, deps.notify);
    if (e instanceof LimitError) {
      deps.notify?.(userId, { type: "limit", scope: e.scope, breach: e.breach, strategyId: row.strategy_id, name: row.meta?.name, actionId: o.action?.id, detail: why });
      const killed = (e as LimitError & { killed?: KillResult }).killed;
      if (killed) deps.notify?.(userId, { type: "kill", reason: "account daily loss limit", mode: o.mode, detail: `Everything in ${o.mode} was stopped and closed: ${why}.`, ...killed });
    }
    return tradeView(done);
  }
}

/** What an executed open means for where it came from: a strategy's run is counted now, an agent's citations are stored. */
async function afterOpen(row: any, r: ExecResult): Promise<void> {
  if (row.source === "strategy" && row.strategy_id) await countRun(row);
  if (row.source === "agent" && row.strategy_id) {
    for (const c of (row.meta?.cites ?? []) as { ideaId: string; w: number }[]) {
      await q("insert into citations (strategy_id, position_id, idea_id, w) values ($1,$2,$3,$4)", [row.strategy_id, r.positionId, c.ideaId, c.w]);
    }
    if (row.meta?.tickId) await q("update agent_ticks set outcome = 'opened', position_id = $2, detail = $3 where id = $1", [row.meta.tickId, r.positionId, `${r.detail}. ${row.plan}`.slice(0, 2000)]);
  }
}

/** A run is counted when a request of that firing executes, once per firing however many actions it has. */
async function countRun(row: any): Promise<void> {
  const fire = String(row.meta?.fire ?? row.id);
  const s = await one<{ runs: number; draft: any }>(
    `update strategies set runs = runs + 1 where id = $1 and not exists (
       select 1 from trade_requests t where t.strategy_id = $1 and t.id <> $2 and t.status = 'executed' and coalesce(t.meta->>'fire', t.id::text) = $3)
     returning runs, draft`,
    [row.strategy_id, row.id, fire],
  );
  if (!s) return;
  const max = Number(s.draft?.limits?.maxRuns ?? 1);
  if (s.runs < max) return;
  const open = await one("select 1 from positions where strategy_id = $1 and closed_at is null", [row.strategy_id]);
  const waiting = await one("select 1 from trade_requests where strategy_id = $1 and status in ('pending','approved') and id <> $2", [row.strategy_id, row.id]);
  if (!open && !waiting) await q("update strategies set status = 'done', stopped_at = now() where id = $1 and status = 'running'", [row.strategy_id]);
}

async function runClose(row: any, t0: number, notify?: TradeNotify): Promise<any> {
  const o = row.order as Record<string, any>;
  const open = await q<any>(
    "select p.*, a.agent_key_enc from positions p join accounts a on a.id = p.account_id where p.id = any($1::uuid[]) and a.user_id = $2 and p.closed_at is null",
    [o.position_ids, row.user_id],
  );
  if (open.length === 0) return fail(row, "the position is already closed", notify);
  const sentAt = performance.now();
  const notes: string[] = [];
  for (const p of open) notes.push(await closePosition(p, o.reason ?? "closed early"));
  const total = Math.round(performance.now() - t0);
  const detail = notes.join("; ");
  if (notes.every((n) => /rejected|not possible/.test(n))) return fail(row, detail, notify, { total_ms: total });
  const closed = await q<any>("select id, exit_px, pnl_usd, size from positions where id = any($1::uuid[]) and closed_at is not null", [o.position_ids]);
  const done = await finish(row, "executed", {
    ok: true, status: o.mode === "practice" ? "practice" : "filled", detail, fill_px: closed[0]?.exit_px === undefined || closed[0]?.exit_px === null ? null : Number(closed[0].exit_px),
    fill_sz: closed.reduce((s, p) => s + Number(p.size), 0), pnl_usd: closed.reduce((s, p) => s + Number(p.pnl_usd ?? 0), 0), total_ms: total,
  }, Math.max(0, Math.round(sentAt - t0)), notify);
  if (row.source === "strategy" && row.strategy_id) await countRun(done);
  for (const p of open) notify?.(row.user_id, { type: "exit", requestId: row.id, strategyId: row.strategy_id, positionId: p.id, reason: o.reason ?? "closed early", detail });
  if (row.source === "agent") {
    notify?.(row.user_id, { type: "agent", agentId: row.agent_id, name: row.meta?.name, mode: o.mode, outcome: "closed", detail, requestId: row.id });
    if (row.meta?.tickId) await q("update agent_ticks set outcome = 'closed', detail = $2 where id = $1", [row.meta.tickId, `${detail}. ${row.plan}`.slice(0, 2000)]);
  }
  return done;
}

/** The user said no. Nothing trades. */
export async function rejectTrade(id: string, userId: string, deps: TradeDeps = {}): Promise<TradeView> {
  const row = await one<any>(
    "update trade_requests set status = 'rejected', decided_at = now(), result = $3 where id = $1 and user_id = $2 and status = 'pending' returning *",
    [id, userId, JSON.stringify({ ok: false, reason: "rejected by you" })],
  );
  if (!row) {
    const cur = await one<any>("select * from trade_requests where id = $1 and user_id = $2", [id, userId]);
    if (!cur) throw new Error("no such trade request");
    return tradeView(cur);
  }
  deps.notify?.(userId, { type: "trade_update", requestId: id, status: "rejected" });
  return tradeView(row);
}

function announceExpiry(row: any, notify?: TradeNotify) {
  notify?.(row.user_id, { type: "trade_expired", requestId: row.id, strategyId: row.strategy_id, agentId: row.agent_id, name: row.meta?.name, detail: `${summarize(row.kind, row.order)} was not answered in time, so nothing was traded.` });
  notify?.(row.user_id, { type: "trade_update", requestId: row.id, status: "expired" });
}

async function expireOne(id: string, notify?: TradeNotify): Promise<any | null> {
  const row = await one<any>("update trade_requests set status = 'expired', result = $2 where id = $1 and status = 'pending' and expires_at <= now() returning *", [id, JSON.stringify({ ok: false, reason: "not answered in time" })]);
  if (row) announceExpiry(row, notify);
  return row;
}

/**
 * The sweeper (the engine loop runs it): unanswered requests past their time expire, and an approved
 * request that never finished (the process died mid-order) is marked failed so nothing waits on it.
 */
export async function expireTrades(notify?: TradeNotify, userId?: string): Promise<number> {
  const rows = await q<any>(
    "update trade_requests set status = 'expired', result = $2 where status = 'pending' and expires_at <= now() and ($1::uuid is null or user_id = $1) returning *",
    [userId ?? null, JSON.stringify({ ok: false, reason: "not answered in time" })],
  );
  for (const r of rows) announceExpiry(r, notify);
  const stuckSecs = Number(await config<number>("trade.stuck_after_secs"));
  const stuck = await q<any>(
    `update trade_requests set status = 'failed', result = $2 where status = 'approved' and decided_at < now() - make_interval(secs => $3) and ($1::uuid is null or user_id = $1) returning *`,
    [userId ?? null, JSON.stringify({ ok: false, reason: "it was interrupted before it finished; check your positions before trying again" }), stuckSecs],
  );
  for (const r of stuck) notify?.(r.user_id, { type: "action", requestId: r.id, strategyId: r.strategy_id, ok: false, status: "rejected", detail: `${summarize(r.kind, r.order)} was interrupted before it finished. Check your positions before trying again.` });
  return rows.length;
}

export async function getTrade(id: string, userId: string): Promise<TradeView | null> {
  const cur = await one<any>("select * from trade_requests where id = $1 and user_id = $2", [id, userId]);
  if (!cur) return null;
  if (cur.status === "pending" && new Date(cur.expires_at).getTime() <= Date.now()) return tradeView((await expireOne(id)) ?? (await one<any>("select * from trade_requests where id = $1", [id])));
  return tradeView(cur);
}

export async function listTrades(userId: string, o: { status?: TradeStatus; limit?: number } = {}): Promise<TradeView[]> {
  const rows = await q<any>(
    `select * from trade_requests where user_id = $1 and ($2::text is null or status = $2) and (status <> 'pending' or expires_at > now())
      order by created_at desc limit $3`,
    [userId, o.status ?? null, Math.min(Math.max(o.limit ?? 30, 1), 100)],
  );
  return rows.map(tradeView);
}

/**
 * Why a strategy should not ask right now, or null when it may: a request is still waiting, or the last
 * one was rejected, expired or failed less than trade.reask_cooldown_secs ago.
 */
export async function strategyHold(strategyId: string): Promise<string | null> {
  const last = await one<any>("select status, expires_at, coalesce(decided_at, expires_at) as at, expires_at <= now() as late from trade_requests where strategy_id = $1 order by created_at desc limit 1", [strategyId]);
  if (!last) return null;
  if (last.status === "approved" || (last.status === "pending" && !last.late)) return "waiting for your answer on a trade request";
  if (last.status === "executed") return null;
  const cool = Number(await config<number>("trade.reask_cooldown_secs"));
  const since = (Date.now() - new Date(last.status === "pending" ? last.expires_at : last.at).getTime()) / 1000;
  return since < cool ? `the last request was ${last.status === "pending" ? "expired" : last.status}; asking again in ${Math.ceil(cool - since)} s` : null;
}
