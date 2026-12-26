// The deterministic executor for what needs no key: alerts. Every trade is live (owner 2026-12-26: practice mode
// is gone), and the server holds no key, so it cannot sign (docs/VAULT.md V2): a live order is prepared, signed on
// the user's device and relayed by sign.ts, driven by request.ts (approve, then submit). Closing a live position is
// the same: callers that must close raise a close request the device signs (request.ts closeOrAsk).
import type { Action, Limits, StrategyMode } from "@tome/core";
import { q, config, db } from "@tome/db";
import type { BuilderFee, Network } from "@tome/hl";
import { checkMainnetGate, withDefaultNetwork } from "./mainnet.ts";
import { pnlUsd } from "./sizing.ts";
import { NEEDS_DEVICE, keyState, liveAccount, noKeyMessage } from "./live-account.ts";

export interface ExecInput {
  /** absent for a one-off trade asked for in chat */
  strategyId?: string;
  userId: string;
  mode: StrategyMode;
  action: Action;
  limits: Limits;
}

export interface ExecResult {
  ok: boolean;
  status: "filled" | "rejected" | "alert";
  detail: string;
  orderId?: string;
  positionId?: string;
}

/** How far a live IOC order may cross the book (config hl.max_slippage_bps). */
export const maxSlipBps = async () => Number(await config<number>("hl.max_slippage_bps"));

/**
 * The Hyperliquid account live orders go through: a registered signer that is switched on. Throws when the
 * user's keys are all switched off.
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

/** Alerts mode only tells the user; anything else is a live order, which only the user's device can sign. */
export async function execute(x: ExecInput): Promise<ExecResult> {
  const a = await withDefaultNetwork(x.action);
  if (x.mode === "alerts") return { ok: true, status: "alert", detail: `alert: ${a.label}` };
  return { ok: false, status: "rejected", detail: `a live order is signed on your device: ${NEEDS_DEVICE}` };
}

/** The server cannot close a position: only the user's device can sign the close (request.ts closeOrAsk asks for it). */
export async function closePosition(p: any, _reason: string): Promise<string> {
  return `close ${p.market} not possible: ${NEEDS_DEVICE}`;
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
