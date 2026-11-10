// The deterministic executor. It takes a validated Action from a running strategy and the account
// it trades for, re-checks the strategy's limits, and either simulates the fill (practice) or signs
// with the user's trading-only agent key (live). The model never reaches this code with raw input.
import type { Action, Limits, StrategyMode } from "@tome/core";
import { one, q, config, db } from "@tome/db";
import {
  ExchangeClient, InfoClient, assertAgentMaySend, limitOrderWire, loadPerpMarket, orderAction, updateLeverageAction, type Network,
} from "@tome/hl";
import { market } from "@tome/signals";
import { unseal } from "./keys.ts";
import { exitPrices, iocPrice, perpOrderSize, pnlUsd, usdOf } from "./sizing.ts";
import { closeSolPosition, executeSol } from "./sol.ts";
import { guardOpenOrKill } from "./guard.ts";

export interface ExecInput {
  /** absent for a one-off trade asked for in chat */
  strategyId?: string;
  userId: string;
  mode: StrategyMode;
  action: Action;
  limits: Limits;
  /** resolved when the trade request was made (request.ts), so approve does no slow lookups */
  prepared?: { px?: number; assetIndex?: number; szDecimals?: number };
  /** called at the moment the order leaves (live: just before the POST; practice: just before the fill is written) */
  onSend?: () => void;
}

export interface ExecResult {
  ok: boolean;
  status: "practice" | "filled" | "rejected" | "alert";
  detail: string;
  orderId?: string;
  positionId?: string;
}

/** Slippage applied to practice fills (config hl.practice_slippage_bps). */
export const practiceSlipBps = async () => Number(await config<number>("hl.practice_slippage_bps"));
/** How far a live IOC order may cross the book (config hl.max_slippage_bps). */
export const maxSlipBps = async () => Number(await config<number>("hl.max_slippage_bps"));

export async function hlAccount(userId: string) {
  const net = await config<Network>("hl.network");
  const acct = await one<any>("select * from accounts where user_id = $1 and venue = 'hyperliquid' and network = $2 order by created_at desc limit 1", [userId, net]);
  return { net, acct };
}

export async function execute(x: ExecInput): Promise<ExecResult> {
  const a = x.action;
  if (x.mode === "alerts") return { ok: true, status: "alert", detail: `alert: ${a.label}` };
  // Solana spot goes through the user's mandate vault (sol.ts); everything below is Hyperliquid perps
  if (a.venue === "solana") return executeSol(x);
  if (a.venue !== "hyperliquid") return { ok: false, status: "rejected", detail: `${a.venue} is not a venue tome trades on` };
  if (a.kind !== "open") return closeStrategyPositions(x, a.label);

  const lev = Math.min(a.leverage ?? 1, x.limits.maxLeverage);
  const usd = usdOf(a, x.limits);
  // an approved request already has its price and the market's size rules (and passed the leverage check
  // when it was made), so nothing is read from the venue here
  const pre = x.prepared?.px !== undefined && x.prepared.szDecimals !== undefined ? { px: x.prepared.px, szDecimals: x.prepared.szDecimals } : null;
  const ctx = pre ? null : await market.perp(a.market);
  if (ctx && lev > ctx.maxLeverage) throw new Error(`${a.market} allows at most ${ctx.maxLeverage}x`);
  const isBuy = a.side === "long";
  // strategy budget, daily loss and expiry, then the user's account limits (guard.ts)
  await guardOpenOrKill({ strategyId: x.strategyId, userId: x.userId, mode: x.mode, limits: x.limits, usd, leverage: lev });
  const { net, acct } = await hlAccount(x.userId);

  if (x.mode === "practice") {
    const px = (pre?.px ?? ctx!.mid ?? ctx!.mark) * (1 + ((isBuy ? 1 : -1) * (await practiceSlipBps())) / 10_000);
    const sz = perpOrderSize(usd, lev, px, pre?.szDecimals ?? ctx!.szDecimals);
    const { stop, target } = exitPrices(px, a.side!, lev, a.stopPct, a.targetPct);
    const accountId = await practiceAccount(x.userId);
    x.onSend?.();
    const order = await one<{ id: string }>(
      `insert into orders (strategy_id, account_id, mode, venue, market, side, size_usd, leverage, request, status, fill_px, fill_sz)
       values ($1,$2,'practice','hyperliquid',$3,$4,$5,$6,$7,'practice',$8,$9) returning id`,
      [x.strategyId ?? null, accountId, a.market, a.side, usd, lev, JSON.stringify({ action: a, priceSource: market.network }), px, sz],
    );
    const pos = await one<{ id: string }>(
      `insert into positions (strategy_id, account_id, mode, venue, market, side, entry_px, size, stop_px, target_px, margin_usd)
       values ($1,$2,'practice','hyperliquid',$3,$4,$5,$6,$7,$8,$9) returning id`,
      [x.strategyId ?? null, accountId, a.market, a.side, px, sz, stop, target, usd],
    );
    return { ok: true, status: "practice", detail: `practice ${a.side} ${sz} ${a.market} at ${px.toFixed(4)} (${lev}x, $${usd})`, orderId: order!.id, positionId: pos!.id };
  }

  // live
  if (!acct?.agent_key_enc) throw new Error("connect Hyperliquid and approve the tome agent first");
  if (!acct.builder_fee_approved) throw new Error("approve the tome builder fee first");
  const agentKey = unseal(acct.agent_key_enc);
  const ex = ExchangeClient.forNetwork(agentKey, net);
  const info = InfoClient.forNetwork(net);
  // an approved request carries the market metadata and a fresh price, so nothing is looked up here
  const p = x.prepared;
  const m = p?.assetIndex !== undefined && p.szDecimals !== undefined ? { assetIndex: p.assetIndex, szDecimals: p.szDecimals } : await loadPerpMarket(info, a.market);
  const venuePx = p?.px ?? Number((await info.allMids())[a.market]);
  if (!Number.isFinite(venuePx)) throw new Error(`no ${net} mid for ${a.market}`);
  const slip = await maxSlipBps();
  const sz = perpOrderSize(usd, lev, venuePx, m.szDecimals);
  const lv = updateLeverageAction(m.assetIndex, true, Math.round(lev));
  assertAgentMaySend(lv);
  const lvRes = await ex.postL1(lv);
  if (lvRes.status !== "ok") return { ok: false, status: "rejected", detail: `leverage: ${JSON.stringify(lvRes.response ?? lvRes)}` };
  const builder = (await config<string | null>("fees.builder_address").catch(() => null)) ?? null;
  const fee = await config<number>("fees.hl_perp_builder_tenths_bp");
  const act = orderAction(
    [limitOrderWire({ asset: m.assetIndex, isBuy, px: iocPrice(venuePx, isBuy, m.szDecimals, slip), sz, tif: "Ioc" })],
    "na",
    builder ? { b: builder, f: fee } : null,
  );
  assertAgentMaySend(act);
  x.onSend?.();
  const res = await ex.postL1(act);
  const st = res?.response?.data?.statuses?.[0];
  const filled = st?.filled;
  const order = await one<{ id: string }>(
    `insert into orders (strategy_id, account_id, mode, venue, market, side, size_usd, leverage, request, response, status, fill_px, fill_sz)
     values ($1,$2,'live','hyperliquid',$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
    [x.strategyId ?? null, acct.id, a.market, a.side, usd, lev, JSON.stringify(act), JSON.stringify(res), filled ? "filled" : "rejected", filled?.avgPx ?? null, filled?.totalSz ?? null],
  );
  if (!filled) return { ok: false, status: "rejected", detail: JSON.stringify(st ?? res), orderId: order!.id };
  const entry = Number(filled.avgPx);
  const { stop, target } = exitPrices(entry, a.side!, lev, a.stopPct, a.targetPct);
  const pos = await one<{ id: string }>(
    `insert into positions (strategy_id, account_id, mode, venue, market, side, entry_px, size, stop_px, target_px, margin_usd)
     values ($1,$2,'live','hyperliquid',$3,$4,$5,$6,$7,$8,$9) returning id`,
    // a partial fill commits margin in proportion to what filled
    [x.strategyId ?? null, acct.id, a.market, a.side, entry, Number(filled.totalSz), stop, target, (usd * Number(filled.totalSz)) / sz],
  );
  return { ok: true, status: "filled", detail: `${a.side} ${filled.totalSz} ${a.market} at ${entry} on ${net}`, orderId: order!.id, positionId: pos!.id };
}

/** Practice trades need an account row; it is a bookkeeping account with no keys. */
export async function practiceAccount(userId: string): Promise<string> {
  const row = await one<{ id: string }>(
    `insert into accounts (user_id, venue, network, address) values ($1,'hyperliquid','testnet','practice')
     on conflict (user_id, venue, network, address) do update set address = excluded.address returning id`,
    [userId],
  );
  return row!.id;
}

/** Close every open position of a strategy at the current price (practice) or reduce-only IOC (live). */
export async function closeStrategyPositions(x: { strategyId?: string; userId: string }, reason: string): Promise<ExecResult> {
  if (!x.strategyId) return { ok: false, status: "rejected", detail: "nothing to close: this trade does not belong to a strategy" };
  const open = await q<any>("select p.*, a.agent_key_enc from positions p join accounts a on a.id = p.account_id where p.strategy_id = $1 and p.closed_at is null", [x.strategyId]);
  const notes: string[] = [];
  for (const p of open) notes.push(await closePosition(p, reason));
  return { ok: true, status: open.some((p) => p.mode === "live") ? "filled" : "practice", detail: notes.join("; ") || "nothing open" };
}

export async function closePosition(p: any, reason: string): Promise<string> {
  if (p.venue === "solana") return closeSolPosition(p, reason);
  const isLong = p.side === "long";
  if (p.mode === "practice") {
    const ctx = await market.perp(p.market);
    const px = (ctx.mid ?? ctx.mark) * (1 + ((isLong ? -1 : 1) * (await practiceSlipBps())) / 10_000);
    const pnl = pnlUsd(p.side, Number(p.entry_px), px, Number(p.size));
    await q("update positions set closed_at = now(), exit_px = $2, pnl_usd = $3 where id = $1", [p.id, px, pnl]);
    return `closed ${p.market} (${reason}) at ${px.toFixed(4)}, ${pnl >= 0 ? "+" : ""}$${pnl.toFixed(2)}`;
  }
  const net = await config<Network>("hl.network");
  const ex = ExchangeClient.forNetwork(unseal(p.agent_key_enc), net);
  const info = InfoClient.forNetwork(net);
  const m = await loadPerpMarket(info, p.market);
  const venuePx = Number((await info.allMids())[p.market]);
  const act = orderAction([limitOrderWire({ asset: m.assetIndex, isBuy: !isLong, px: iocPrice(venuePx, !isLong, m.szDecimals, await maxSlipBps()), sz: Number(p.size), tif: "Ioc", reduceOnly: true })]);
  assertAgentMaySend(act);
  const res = await ex.postL1(act);
  const filled = res?.response?.data?.statuses?.[0]?.filled;
  if (!filled) return `close ${p.market} rejected: ${JSON.stringify(res?.response ?? res)}`;
  return applyHlClose(p, { avgPx: Number(filled.avgPx), totalSz: Number(filled.totalSz) }, reason);
}

/**
 * Record what a reduce-only close actually filled. A full fill closes the position. A partial fill
 * closes only that part (as its own closed row, with its realised P&L) and leaves the rest open at
 * the same entry, stop and target, so the watcher keeps working on it.
 */
export async function applyHlClose(p: any, fill: { avgPx: number; totalSz: number }, reason: string): Promise<string> {
  const size = Number(p.size), entry = Number(p.entry_px);
  const done = Math.min(fill.totalSz, size);
  const pnl = pnlUsd(p.side, entry, fill.avgPx, done);
  const sign = pnl >= 0 ? "+" : "";
  // sizes are venue lot multiples; anything within a billionth of the whole position is the whole position
  if (size - done <= size * 1e-9) {
    await q("update positions set closed_at = now(), exit_px = $2, pnl_usd = $3 where id = $1", [p.id, fill.avgPx, pnl]);
    return `closed ${p.market} (${reason}) at ${fill.avgPx}, ${sign}$${pnl.toFixed(2)}`;
  }
  const share = done / size;
  const margin = p.margin_usd === null || p.margin_usd === undefined ? null : Number(p.margin_usd);
  const c = await db().connect();
  try {
    await c.query("begin");
    await c.query(
      `insert into positions (strategy_id, account_id, mode, venue, market, side, entry_px, size, stop_px, target_px, opened_at, closed_at, exit_px, pnl_usd, margin_usd)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now(),$12,$13,$14)`,
      [p.strategy_id, p.account_id, p.mode, p.venue, p.market, p.side, entry, done, p.stop_px, p.target_px, p.opened_at, fill.avgPx, pnl, margin === null ? null : margin * share],
    );
    await c.query("update positions set size = $2, margin_usd = $3 where id = $1", [p.id, size - done, margin === null ? null : margin * (1 - share)]);
    await c.query("commit");
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
  }
  return `closed part of ${p.market} (${reason}): ${done} of ${size} at ${fill.avgPx}, ${sign}$${pnl.toFixed(2)}; ${+(size - done).toPrecision(12)} still open`;
}
