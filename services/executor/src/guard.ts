// Limits that are checked before every open, and kill-all.
//
// Strategy limits come from the strategy's own draft (budget, daily loss, expiry). Account limits are
// the user's own, across all their strategies (daily loss, open exposure, running strategies); a limit
// the user has not set falls back to the config default, which may be "none".
//
// Every trade is live (owner 2026-12-26). "Today" is the UTC day. Daily P&L = realised today + unrealised on what is open now.
import type { Limits } from "@tome/core";
import { one, q, config } from "@tome/db";
import { closeOrAsk, type TradeNotify } from "./request.ts";
import { pnlUsd } from "./sizing.ts";
import { markFor } from "./sol.ts";

/** A trade bigger than what the user can spend on its venue right now. The message is what the user reads. */
export class FundsError extends Error {
  haveUsd: number;
  needUsd: number;
  venueName: string;
  constructor(haveUsd: number, needUsd: number, venueName: string) {
    super(`You have ${usdText(haveUsd)} on ${venueName}. Deposit or size down.`);
    this.haveUsd = haveUsd;
    this.needUsd = needUsd;
    this.venueName = venueName;
  }
}

const usdText = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Refuse a trade that needs more than the user can spend on its venue (Hyperliquid withdrawable, Solana USDC, EVM
 * USDC on that chain). When the balance could not be read (`haveUsd` null), nothing is blocked: the venue itself
 * refuses an order it cannot pay for, and a failed read must never stop a trade.
 */
export function checkFunds(x: { haveUsd: number | null; needUsd: number; venueName: string }): void {
  if (x.haveUsd === null || !Number.isFinite(x.haveUsd)) return;
  if (x.haveUsd + 1e-9 < x.needUsd) throw new FundsError(x.haveUsd, x.needUsd, x.venueName);
}

/**
 * Reject trade requests that are still waiting: unanswered ones, and approved ones whose payload no device
 * has signed yet (stop everything, a stopped strategy or agent). Returns how many. An urgent close is left
 * alone: it is itself the consequence of a stop, and a device may be signing it right now.
 */
export async function cancelRequests(scope: { userId?: string; strategyId?: string; agentId?: string }, reason: string): Promise<number> {
  const rows = await q(
    `update trade_requests set status = 'rejected', decided_at = now(), result = $4
      where (status = 'pending' or (status = 'approved' and prepared is not null and submitted_at is null)) and not urgent
        and ($1::uuid is null or user_id = $1) and ($2::uuid is null or strategy_id = $2)
        and ($3::uuid is null or agent_id = $3) returning id`,
    [scope.userId ?? null, scope.strategyId ?? null, scope.agentId ?? null, JSON.stringify({ ok: false, reason })],
  );
  return rows.length;
}

export interface AccountLimits { dailyLossUsd: number | null; maxExposureUsd: number | null; maxRunningStrategies: number | null }
export interface AccountLimitsView { limits: AccountLimits; yours: AccountLimits; defaults: AccountLimits }

/** A refusal caused by a limit. `breach` names a loss limit that is already broken (the caller stops trading). */
export class LimitError extends Error {
  scope: "strategy" | "account";
  breach: "strategy_daily_loss" | "account_daily_loss" | "expired" | null;
  constructor(message: string, scope: "strategy" | "account", breach: LimitError["breach"] = null) {
    super(message);
    this.scope = scope;
    this.breach = breach;
  }
}

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const money = (n: number) => `$${Math.abs(n).toFixed(2)}`;

async function defaults(): Promise<AccountLimits> {
  const [d, e, r] = await Promise.all([
    config<number | null>("limits.account_daily_loss_usd"),
    config<number | null>("limits.account_max_exposure_usd"),
    config<number | null>("limits.account_max_running_strategies"),
  ]);
  return { dailyLossUsd: num(d), maxExposureUsd: num(e), maxRunningStrategies: num(r) };
}

/** The limits in force for a user, what they set themselves, and the defaults behind the rest. */
export async function getAccountLimits(userId: string): Promise<AccountLimitsView> {
  const row = await one<any>("select daily_loss_usd, max_exposure_usd, max_running_strategies from account_limits where user_id = $1", [userId]);
  const yours: AccountLimits = { dailyLossUsd: num(row?.daily_loss_usd), maxExposureUsd: num(row?.max_exposure_usd), maxRunningStrategies: num(row?.max_running_strategies) };
  const d = await defaults();
  return {
    yours,
    defaults: d,
    limits: { dailyLossUsd: yours.dailyLossUsd ?? d.dailyLossUsd, maxExposureUsd: yours.maxExposureUsd ?? d.maxExposureUsd, maxRunningStrategies: yours.maxRunningStrategies ?? d.maxRunningStrategies },
  };
}

/** Set the user's own limits. A null clears that limit back to the default. */
export async function setAccountLimits(userId: string, l: Partial<AccountLimits>): Promise<AccountLimitsView> {
  const cur = (await getAccountLimits(userId)).yours;
  const next = { ...cur, ...l };
  for (const [k, v] of Object.entries(next)) if (v !== null && !(Number(v) > 0)) throw new Error(`${k} must be above zero, or empty for no limit`);
  if (next.maxRunningStrategies !== null && !Number.isInteger(next.maxRunningStrategies)) throw new Error("maxRunningStrategies must be a whole number");
  await q(
    `insert into account_limits (user_id, daily_loss_usd, max_exposure_usd, max_running_strategies) values ($1,$2,$3,$4)
     on conflict (user_id) do update set daily_loss_usd = $2, max_exposure_usd = $3, max_running_strategies = $4, updated_at = now()`,
    [userId, next.dailyLossUsd, next.maxExposureUsd, next.maxRunningStrategies],
  );
  return getAccountLimits(userId);
}

export interface DayPnl { realisedUsd: number; unrealisedUsd: number; totalUsd: number; exposureUsd: number; open: number; unpriced: number }

/**
 * Today's P&L and open exposure for one strategy or for a user's whole account (live positions only).
 * A position whose price cannot be read right now is counted in `unpriced` and left out of unrealised.
 */
export async function dayPnl(scope: { strategyId: string } | { userId: string }): Promise<DayPnl> {
  // account scope goes through the position's account, so one-off trades (no strategy) count too
  const where = "strategyId" in scope ? "p.strategy_id = $1" : "a.user_id = $1 and p.mode = 'live'";
  const args = "strategyId" in scope ? [scope.strategyId] : [scope.userId];
  const realised = await one<{ s: string | null }>(
    `select sum(p.pnl_usd) as s from positions p join accounts a on a.id = p.account_id
      where ${where} and p.closed_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'`,
    args,
  );
  const open = await q<any>(`select p.* from positions p join accounts a on a.id = p.account_id where ${where} and p.closed_at is null`, args);
  let unrealised = 0, exposure = 0, unpriced = 0;
  for (const p of open) {
    const entry = Number(p.entry_px), size = Number(p.size);
    exposure += entry * size;
    try { unrealised += pnlUsd(p.side, entry, await markFor(p), size); } catch { unpriced++; }
  }
  const realisedUsd = Number(realised?.s ?? 0);
  return { realisedUsd, unrealisedUsd: unrealised, totalUsd: realisedUsd + unrealised, exposureUsd: exposure, open: open.length, unpriced };
}

/** Margin a strategy has at work right now (open positions). */
export async function budgetUsed(strategyId: string): Promise<number> {
  const r = await one<{ s: string | null }>("select sum(coalesce(margin_usd, entry_px * size)) as s from positions where strategy_id = $1 and closed_at is null", [strategyId]);
  return Number(r?.s ?? 0);
}

export interface OpenCheck { strategyId?: string; userId: string; limits: Limits; usd: number; leverage: number; notify?: TradeNotify }

/** Throws a LimitError when opening `usd` of margin at `leverage` would break a strategy or account limit. */
export async function guardOpen(x: OpenCheck): Promise<void> {
  const L = x.limits;
  if (L.expiresAt && Date.now() >= Date.parse(L.expiresAt)) throw new LimitError(`this strategy expired on ${L.expiresAt.slice(0, 10)}`, "strategy", "expired");
  // a one-off trade (no strategy) has nothing at work before it; its own size is its budget
  const used = x.strategyId ? await budgetUsed(x.strategyId) : 0;
  if (used + x.usd > L.budgetUsd + 1e-9) throw new LimitError(`${money(x.usd)} more would put ${money(used + x.usd)} at work, above this strategy's budget of ${money(L.budgetUsd)}`, "strategy");
  if (L.dailyLossUsd !== undefined && x.strategyId) {
    const d = await dayPnl({ strategyId: x.strategyId });
    if (d.totalUsd <= -L.dailyLossUsd) throw new LimitError(`this strategy is down ${money(d.totalUsd)} today, at its daily loss limit of ${money(L.dailyLossUsd)}`, "strategy", "strategy_daily_loss");
  }
  const { limits: A } = await getAccountLimits(x.userId);
  if (A.maxRunningStrategies !== null) {
    const n = await runningStrategies(x.userId);
    if (n > A.maxRunningStrategies) throw new LimitError(`you have ${n} strategies running, above your limit of ${A.maxRunningStrategies}`, "account");
  }
  if (A.dailyLossUsd === null && A.maxExposureUsd === null) return;
  const d = await dayPnl({ userId: x.userId });
  if (A.dailyLossUsd !== null && d.totalUsd <= -A.dailyLossUsd) throw new LimitError(`your account is down ${money(d.totalUsd)} today, at your daily loss limit of ${money(A.dailyLossUsd)}`, "account", "account_daily_loss");
  const notional = x.usd * x.leverage;
  if (A.maxExposureUsd !== null && d.exposureUsd + notional > A.maxExposureUsd + 1e-9) throw new LimitError(`this would bring your open positions to ${money(d.exposureUsd + notional)}, above your limit of ${money(A.maxExposureUsd)}`, "account");
}

/**
 * guardOpen, plus the consequence of an account loss breach: everything is stopped (open positions become
 * urgent close requests) before the refusal is returned. The LimitError carries what was closed in `killed`.
 */
export async function guardOpenOrKill(x: OpenCheck): Promise<void> {
  try {
    await guardOpen(x);
  } catch (e) {
    if (e instanceof LimitError && e.breach === "account_daily_loss") {
      (e as LimitError & { killed?: KillResult }).killed = await killAll(x.userId, { reason: "account daily loss limit", notify: x.notify });
    }
    throw e;
  }
}

export async function runningStrategies(userId: string): Promise<number> {
  return (await one<{ n: number }>("select count(*)::int as n from strategies where user_id = $1 and status = 'running'", [userId]))!.n;
}

/** Why the user may not start one more strategy, or null when they may. */
export async function startRefusal(userId: string): Promise<string | null> {
  const { limits } = await getAccountLimits(userId);
  if (limits.maxRunningStrategies === null) return null;
  const n = await runningStrategies(userId);
  return n >= limits.maxRunningStrategies ? `You already have ${n} strategies running, and your limit is ${limits.maxRunningStrategies}. Stop one first or raise the limit.` : null;
}

export interface KillResult {
  strategiesStopped: number; agentsHalted: number; requestsCancelled: number; closed: string[]; failed: string[];
  /** close requests raised for live positions: each still needs a signature from a device that holds the key */
  needsSignature: number;
  /** the ids of those requests (POST /api/trades/:id/approve, sign, then /submit) */
  signRequests: string[];
}

/**
 * Stop everything for a user: every running strategy, their agents, every waiting request, and every open
 * position. Strategies, agents and requests stop at once, on the server. A position can only be closed by a
 * signature from the user's device, so each becomes an urgent close request; `needsSignature` says how many
 * are waiting for one.
 */
export async function killAll(userId: string, opts: { reason?: string; notify?: TradeNotify } = {}): Promise<KillResult> {
  const reason = opts.reason ?? "stopped by you";
  const stopped = await q<{ id: string }>("update strategies set status = 'stopped', stopped_at = now() where user_id = $1 and status = 'running' returning id", [userId]);
  const halted = await q("update agents set status = 'halted', halted_reason = $2 where user_id = $1 and status = 'running' returning id", [userId, opts.reason ?? "stopped by the account"]);
  const open = await q<any>(
    "select p.*, a.user_id from positions p join accounts a on a.id = p.account_id where a.user_id = $1 and p.closed_at is null",
    [userId],
  );
  // a request still waiting for an answer or a signature dies with the stop: nothing may open after "stop everything"
  const cancelled = await cancelRequests({ userId }, "everything was stopped");
  const r = await closeOrAsk(open, reason, { notify: opts.notify, plan: `Everything was stopped (${reason}). This position is still open on the venue, and only a device that holds its key can sign the close.` });
  return { strategiesStopped: stopped.length, agentsHalted: halted.length, requestsCancelled: cancelled, closed: r.closed, failed: r.failed, needsSignature: r.asked.length, signRequests: r.asked.map((t) => t.id) };
}
