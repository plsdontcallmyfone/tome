// The deterministic executor. It takes a validated Action from a running strategy and the account
// it trades for, re-checks the strategy's limits, and either simulates the fill (practice) or signs
// with the user's trading-only agent key (live). The model never reaches this code with raw input.
import type { Action, Limits, StrategyMode } from "@tome/core";
import { one, q, config } from "@tome/db";
import {
  ExchangeClient, InfoClient, assertAgentMaySend, limitOrderWire, loadPerpMarket, orderAction, updateLeverageAction, type Network,
} from "@tome/hl";
import { market } from "@tome/signals";
import { unseal } from "./keys.ts";
import { exitPrices, iocPrice, perpOrderSize, pnlUsd } from "./sizing.ts";

export interface ExecInput {
  strategyId: string;
  userId: string;
  mode: StrategyMode;
  action: Action;
  limits: Limits;
}

export interface ExecResult {
  ok: boolean;
  status: "practice" | "filled" | "rejected" | "alert";
  detail: string;
  orderId?: string;
  positionId?: string;
}

const PRACTICE_SLIP_BPS = 5;

function usdOf(a: Action, limits: Limits): number {
  const usd = "usd" in a.size ? a.size.usd : (limits.budgetUsd * a.size.pctOfBudget) / 100;
  if (usd > limits.maxPerTradeUsd) throw new Error(`size $${usd} above the per-trade limit $${limits.maxPerTradeUsd}`);
  return usd;
}

async function hlAccount(userId: string) {
  const net = await config<Network>("hl.network");
  const acct = await one<any>("select * from accounts where user_id = $1 and venue = 'hyperliquid' and network = $2 order by created_at desc limit 1", [userId, net]);
  return { net, acct };
}

export async function execute(x: ExecInput): Promise<ExecResult> {
  const a = x.action;
  if (x.mode === "alerts") return { ok: true, status: "alert", detail: `alert: ${a.label}` };
  if (a.venue !== "hyperliquid") return { ok: false, status: "rejected", detail: "Solana execution comes with the mandate deploy" };
  if (a.kind !== "open") return closeStrategyPositions(x, a.label);

  const lev = Math.min(a.leverage ?? 1, x.limits.maxLeverage);
  const usd = usdOf(a, x.limits);
  const ctx = await market.perp(a.market);
  if (lev > ctx.maxLeverage) throw new Error(`${a.market} allows at most ${ctx.maxLeverage}x`);
  const isBuy = a.side === "long";
  const { net, acct } = await hlAccount(x.userId);

  if (x.mode === "practice") {
    if (!acct && x.mode !== "practice") throw new Error("no Hyperliquid account connected");
    const px = (ctx.mid ?? ctx.mark) * (1 + ((isBuy ? 1 : -1) * PRACTICE_SLIP_BPS) / 10_000);
    const sz = perpOrderSize(usd, lev, px, ctx.szDecimals);
    const { stop, target } = exitPrices(px, a.side!, lev, a.stopPct, a.targetPct);
    const accountId = await practiceAccount(x.userId);
    const order = await one<{ id: string }>(
      `insert into orders (strategy_id, account_id, mode, venue, market, side, size_usd, leverage, request, status, fill_px, fill_sz)
       values ($1,$2,'practice','hyperliquid',$3,$4,$5,$6,$7,'practice',$8,$9) returning id`,
      [x.strategyId, accountId, a.market, a.side, usd, lev, JSON.stringify({ action: a, priceSource: market.network }), px, sz],
    );
    const pos = await one<{ id: string }>(
      `insert into positions (strategy_id, account_id, mode, venue, market, side, entry_px, size, stop_px, target_px)
       values ($1,$2,'practice','hyperliquid',$3,$4,$5,$6,$7,$8) returning id`,
      [x.strategyId, accountId, a.market, a.side, px, sz, stop, target],
    );
    return { ok: true, status: "practice", detail: `practice ${a.side} ${sz} ${a.market} at ${px.toFixed(4)} (${lev}x, $${usd})`, orderId: order!.id, positionId: pos!.id };
  }

  // live
  if (!acct?.agent_key_enc) throw new Error("connect Hyperliquid and approve the tome agent first");
  if (!acct.builder_fee_approved) throw new Error("approve the tome builder fee first");
  const agentKey = unseal(acct.agent_key_enc);
  const ex = ExchangeClient.forNetwork(agentKey, net);
  const info = InfoClient.forNetwork(net);
  const m = await loadPerpMarket(info, a.market);
  const mids = await info.allMids();
  const venuePx = Number(mids[a.market]);
  if (!Number.isFinite(venuePx)) throw new Error(`no ${net} mid for ${a.market}`);
  const sz = perpOrderSize(usd, lev, venuePx, m.szDecimals);
  const lv = updateLeverageAction(m.assetIndex, true, Math.round(lev));
  assertAgentMaySend(lv);
  const lvRes = await ex.postL1(lv);
  if (lvRes.status !== "ok") return { ok: false, status: "rejected", detail: `leverage: ${JSON.stringify(lvRes.response ?? lvRes)}` };
  const builder = (await config<string | null>("fees.builder_address").catch(() => null)) ?? null;
  const fee = await config<number>("fees.hl_perp_builder_tenths_bp");
  const act = orderAction(
    [limitOrderWire({ asset: m.assetIndex, isBuy, px: iocPrice(venuePx, isBuy, m.szDecimals), sz, tif: "Ioc" })],
    "na",
    builder ? { b: builder, f: fee } : null,
  );
  assertAgentMaySend(act);
  const res = await ex.postL1(act);
  const st = res?.response?.data?.statuses?.[0];
  const filled = st?.filled;
  const order = await one<{ id: string }>(
    `insert into orders (strategy_id, account_id, mode, venue, market, side, size_usd, leverage, request, response, status, fill_px, fill_sz)
     values ($1,$2,'live','hyperliquid',$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
    [x.strategyId, acct.id, a.market, a.side, usd, lev, JSON.stringify(act), JSON.stringify(res), filled ? "filled" : "rejected", filled?.avgPx ?? null, filled?.totalSz ?? null],
  );
  if (!filled) return { ok: false, status: "rejected", detail: JSON.stringify(st ?? res), orderId: order!.id };
  const entry = Number(filled.avgPx);
  const { stop, target } = exitPrices(entry, a.side!, lev, a.stopPct, a.targetPct);
  const pos = await one<{ id: string }>(
    `insert into positions (strategy_id, account_id, mode, venue, market, side, entry_px, size, stop_px, target_px)
     values ($1,$2,'live','hyperliquid',$3,$4,$5,$6,$7,$8) returning id`,
    [x.strategyId, acct.id, a.market, a.side, entry, Number(filled.totalSz), stop, target],
  );
  return { ok: true, status: "filled", detail: `${a.side} ${filled.totalSz} ${a.market} at ${entry} on ${net}`, orderId: order!.id, positionId: pos!.id };
}

/** Practice trades need an account row; it is a bookkeeping account with no keys. */
async function practiceAccount(userId: string): Promise<string> {
  const row = await one<{ id: string }>(
    `insert into accounts (user_id, venue, network, address) values ($1,'hyperliquid','testnet','practice')
     on conflict (user_id, venue, network, address) do update set address = excluded.address returning id`,
    [userId],
  );
  return row!.id;
}

/** Close every open position of a strategy at the current price (practice) or reduce-only IOC (live). */
export async function closeStrategyPositions(x: { strategyId: string; userId: string }, reason: string): Promise<ExecResult> {
  const open = await q<any>("select p.*, a.agent_key_enc from positions p join accounts a on a.id = p.account_id where p.strategy_id = $1 and p.closed_at is null", [x.strategyId]);
  const notes: string[] = [];
  for (const p of open) notes.push(await closePosition(p, reason));
  return { ok: true, status: open.some((p) => p.mode === "live") ? "filled" : "practice", detail: notes.join("; ") || "nothing open" };
}

export async function closePosition(p: any, reason: string): Promise<string> {
  const isLong = p.side === "long";
  if (p.mode === "practice") {
    const ctx = await market.perp(p.market);
    const px = (ctx.mid ?? ctx.mark) * (1 + ((isLong ? -1 : 1) * PRACTICE_SLIP_BPS) / 10_000);
    const pnl = pnlUsd(p.side, Number(p.entry_px), px, Number(p.size));
    await q("update positions set closed_at = now(), exit_px = $2, pnl_usd = $3 where id = $1", [p.id, px, pnl]);
    return `closed ${p.market} (${reason}) at ${px.toFixed(4)}, ${pnl >= 0 ? "+" : ""}$${pnl.toFixed(2)}`;
  }
  const net = await config<Network>("hl.network");
  const ex = ExchangeClient.forNetwork(unseal(p.agent_key_enc), net);
  const info = InfoClient.forNetwork(net);
  const m = await loadPerpMarket(info, p.market);
  const venuePx = Number((await info.allMids())[p.market]);
  const act = orderAction([limitOrderWire({ asset: m.assetIndex, isBuy: !isLong, px: iocPrice(venuePx, !isLong, m.szDecimals), sz: Number(p.size), tif: "Ioc", reduceOnly: true })]);
  assertAgentMaySend(act);
  const res = await ex.postL1(act);
  const filled = res?.response?.data?.statuses?.[0]?.filled;
  if (!filled) return `close ${p.market} rejected: ${JSON.stringify(res?.response ?? res)}`;
  const px = Number(filled.avgPx);
  const pnl = pnlUsd(p.side, Number(p.entry_px), px, Number(filled.totalSz));
  await q("update positions set closed_at = now(), exit_px = $2, pnl_usd = $3 where id = $1", [p.id, px, pnl]);
  return `closed ${p.market} (${reason}) at ${px}, ${pnl >= 0 ? "+" : ""}$${pnl.toFixed(2)}`;
}
