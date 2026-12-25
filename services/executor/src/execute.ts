// The deterministic executor for everything that needs no key: alerts and practice trades. It takes a
// validated Action, re-checks the limits and simulates the fill.
//
// Live orders do not pass through here any more (docs/VAULT.md V2). The server holds no key, so it cannot
// sign: a live order is prepared, signed on the user's device and relayed by sign.ts, driven by
// request.ts (approve, then submit). Closing a live position is the same: closePosition() below only
// closes practice positions and says so for a live one; callers that must close live positions raise a
// close request the device signs (request.ts closeOrAsk).
import { pluginFor } from "./venues.ts";
import { checkMainnetGate, withDefaultNetwork } from "./mainnet.ts";
import type { Action, Limits, StrategyMode } from "@tome/core";
import { one, q, config, db } from "@tome/db";
import type { BuilderFee, Network } from "@tome/hl";
import { market } from "@tome/signals";
import { exitPrices, perpOrderSize, pnlUsd, usdOf } from "./sizing.ts";
import { closeSolPosition, executeSol } from "./sol.ts";
import { guardOpenOrKill } from "./guard.ts";
import { NEEDS_DEVICE, keyState, liveAccount, noKeyMessage } from "./live-account.ts";
import { chargeOpen, closePracticePosition, inTx, liquidationPrice, maintenanceRate, practiceFeeUsd } from "./practice-cash.ts";

export interface ExecInput {
  /** absent for a one-off trade asked for in chat */
  strategyId?: string;
  userId: string;
  mode: StrategyMode;
  action: Action;
  limits: Limits;
  /** resolved when the trade request was made (request.ts), so approve does no slow lookups */
  prepared?: { px?: number; assetIndex?: number; szDecimals?: number; maxLeverage?: number };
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

/**
 * The Hyperliquid account live orders go through: a registered signer that is switched on. Never the
 * practice row. Throws when the user's keys are all switched off.
 */
export async function hlAccount(userId: string, network?: Network | null) {
  const net = network ?? (await config<Network>("hl.network"));
  return { net, acct: await liveAccount(userId, "hyperliquid", net) };
}

/**
 * The account for a live order, or the refusal the user reads. Live is Hyperliquid mainnet (owner 2026-12-25): its
 * switch hl.mainnet_enabled is checked here and by the caller again at prepare (mainnet.ts checkMainnetGate; tome
 * adds no caps). The testnet stays reachable only for keys registered before the switch.
 */
export async function hlLiveAccount(userId: string, network?: Network | null) {
  const { net, acct } = await hlAccount(userId, network);
  if (net !== "testnet" && net !== "mainnet") throw new Error(`Hyperliquid trades run on mainnet, not ${String(net)}`);
  if (net === "mainnet") await checkMainnetGate("hyperliquid");
  if (!acct || keyState(acct) !== "on") throw new Error(net === "mainnet" ? "Add your Hyperliquid key to your device vault and switch it on in Keys before trading live." : noKeyMessage("hyperliquid"));
  return { net, acct };
}

/**
 * The builder fee attached to an order. tome never asks for the account's own approval signature, so an
 * order carries the fee only when Hyperliquid already reports the approval (read when the signer was
 * registered); otherwise it goes without it.
 */
export async function hlBuilder(acct: any): Promise<BuilderFee | null> {
  if (!acct.builder_fee_approved) return null;
  const builder = (await config<string | null>("fees.builder_address").catch(() => null)) ?? null;
  return builder ? { b: builder, f: await config<number>("fees.hl_perp_builder_tenths_bp") } : null;
}

export async function execute(x: ExecInput): Promise<ExecResult> {
  const a = await withDefaultNetwork(x.action);
  x = { ...x, action: a };
  if (x.mode === "alerts") return { ok: true, status: "alert", detail: `alert: ${a.label}` };
  // Solana spot practice fills live in sol.ts; everything below is Hyperliquid perps
  const plugin = pluginFor({ venue: a.venue, network: a.network ?? null, market: a.market });
  if (plugin) {
    if (x.mode === "live") return { ok: false, status: "rejected", detail: `a live order is signed on your device: ${NEEDS_DEVICE}` };
    if (a.kind === "close" || a.kind === "sell") return closeStrategyPositions(x, a.label);
    x.onSend?.(); // a practice fill has no network leg: the order "leaves" now, so approve latency is measured
    return plugin.executePractice({ userId: x.userId, strategyId: x.strategyId, action: a, limits: x.limits });
  }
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
  // practice: the open is paid from the practice USDC balance, margin plus the taker fee on the position value
  const estFee = x.mode === "practice" ? await practiceFeeUsd("hl_perp", usd * lev) : 0;
  await guardOpenOrKill({ strategyId: x.strategyId, userId: x.userId, mode: x.mode, limits: x.limits, usd, leverage: lev, feeUsd: estFee });

  if (x.mode === "practice") {
    const px = (pre?.px ?? ctx!.mid ?? ctx!.mark) * (1 + ((isBuy ? 1 : -1) * (await practiceSlipBps())) / 10_000);
    const sz = perpOrderSize(usd, lev, px, pre?.szDecimals ?? ctx!.szDecimals);
    const { stop, target } = exitPrices(px, a.side!, lev, a.stopPct, a.targetPct);
    const maxLev = ctx?.maxLeverage ?? x.prepared?.maxLeverage ?? (await market.perp(a.market)).maxLeverage;
    const liq = liquidationPrice(a.side!, px, sz, usd, await maintenanceRate(maxLev));
    const fee = await practiceFeeUsd("hl_perp", px * sz);
    const accountId = await practiceAccount(x.userId);
    x.onSend?.();
    const { order, pos } = await inTx(async (c) => {
      const order = (await c.query<{ id: string }>(
        `insert into orders (strategy_id, account_id, mode, venue, market, side, size_usd, leverage, request, status, fill_px, fill_sz)
         values ($1,$2,'practice','hyperliquid',$3,$4,$5,$6,$7,'practice',$8,$9) returning id`,
        [x.strategyId ?? null, accountId, a.market, a.side, usd, lev, JSON.stringify({ action: a, priceSource: market.network, feeUsd: fee }), px, sz],
      )).rows[0]!;
      // network: the practice account's (testnet); prices come from market.network, recorded on the order
      const pos = (await c.query<{ id: string }>(
        `insert into positions (strategy_id, account_id, mode, venue, network, market, side, entry_px, size, stop_px, target_px, margin_usd, cost_usd, liq_px)
         values ($1,$2,'practice','hyperliquid','testnet',$3,$4,$5,$6,$7,$8,$9,$9,$10) returning id`,
        [x.strategyId ?? null, accountId, a.market, a.side, px, sz, stop, target, usd, liq],
      )).rows[0]!;
      await chargeOpen(c, { userId: x.userId, costUsd: usd, feeUsd: fee, positionId: pos.id, orderId: order.id });
      return { order, pos };
    });
    return { ok: true, status: "practice", detail: `practice ${a.side} ${sz} ${a.market} at ${px.toFixed(4)} (${lev}x, $${usd}, fee $${fee.toFixed(2)})`, orderId: order.id, positionId: pos.id };
  }

  // live: the server cannot sign. request.ts prepares the order and the device signs it.
  return { ok: false, status: "rejected", detail: `a live order is signed on your device: ${NEEDS_DEVICE}` };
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

/** Close every open practice position of a strategy at the current price. Live ones need the device (request.ts closeOrAsk). */
export async function closeStrategyPositions(x: { strategyId?: string; userId: string }, reason: string): Promise<ExecResult> {
  if (!x.strategyId) return { ok: false, status: "rejected", detail: "nothing to close: this trade does not belong to a strategy" };
  const open = await q<any>("select p.* from positions p where p.strategy_id = $1 and p.closed_at is null", [x.strategyId]);
  const notes: string[] = [];
  for (const p of open) notes.push(await closePosition(p, reason));
  return { ok: true, status: open.some((p) => p.mode === "live") ? "filled" : "practice", detail: notes.join("; ") || "nothing open" };
}

export async function closePosition(p: any, reason: string): Promise<string> {
  const plugin = pluginFor({ venue: p.venue, network: p.network ?? null, market: p.market });
  if (plugin) return plugin.closePosition(p, reason);
  if (p.venue === "solana") return closeSolPosition(p, reason);
  const isLong = p.side === "long";
  if (p.mode === "practice") {
    const ctx = await market.perp(p.market);
    const px = (ctx.mid ?? ctx.mark) * (1 + ((isLong ? -1 : 1) * (await practiceSlipBps())) / 10_000);
    const pnl = pnlUsd(p.side, Number(p.entry_px), px, Number(p.size));
    await closePracticePosition(p, px, pnl, { feeUsd: await practiceFeeUsd("hl_perp", px * Number(p.size)) });
    return `closed ${p.market} (${reason}) at ${px.toFixed(4)}, ${pnl >= 0 ? "+" : ""}$${pnl.toFixed(2)}`;
  }
  // live: only the user's device can sign the close
  return `close ${p.market} not possible: ${NEEDS_DEVICE}`;
}

/**
 * A practice perp whose mark reached its liquidation price (positions.liq_px): closed at that price, as
 * Hyperliquid would, so the loss stays inside the margin. What is left of the margin, less the taker fee, comes
 * back as a 'liquidation' ledger row. Returns null when nothing was liquidated.
 */
export async function liquidatePractice(p: any, mark: number): Promise<string | null> {
  if (p.mode !== "practice" || p.venue !== "hyperliquid" || p.liq_px === null || p.liq_px === undefined) return null;
  if (pluginFor({ venue: p.venue, network: p.network ?? null, market: p.market })) return null;
  const liq = Number(p.liq_px);
  if (!(p.side === "long" ? mark <= liq : mark >= liq)) return null;
  const pnl = pnlUsd(p.side, Number(p.entry_px), liq, Number(p.size));
  const done = await closePracticePosition(p, liq, pnl, { kind: "liquidation", feeUsd: await practiceFeeUsd("hl_perp", liq * Number(p.size)) });
  if (!done) return null;
  return `liquidated ${p.market} at ${+liq.toPrecision(7)} (mark ${+mark.toPrecision(7)}), -$${Math.abs(pnl).toFixed(2)}`;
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
