// Pure order math, tested: size from USD and leverage, aggressive IOC price, stop/target prices.
import type { Action, Limits } from "@tome/core";
import { roundPerpPrice, roundSize } from "@tome/hl";

/** The USD an action commits, checked against the strategy's per-trade limit. */
export function usdOf(a: Action, limits: Limits): number {
  const usd = "usd" in a.size ? a.size.usd : (limits.budgetUsd * a.size.pctOfBudget) / 100;
  if (usd > limits.maxPerTradeUsd) throw new Error(`size $${usd} above the per-trade limit $${limits.maxPerTradeUsd}`);
  return usd;
}

/** Lamports of SOL worth `usd` at `solUsd`. */
export function lamportsForUsd(usd: number, solUsd: number): bigint {
  if (!(solUsd > 0)) throw new Error("no SOL price");
  const l = BigInt(Math.floor((usd / solUsd) * 1e9));
  if (l <= 0n) throw new Error(`$${usd} is too small to trade`);
  return l;
}

/** USD per whole token from a fill: SOL moved, raw token units moved, token decimals, SOL price. */
export function tokenUsdFromFill(lamports: bigint, rawTokens: bigint, decimals: number, solUsd: number): { tokens: number; solPerToken: number; usd: number } {
  const tokens = Number(rawTokens) / 10 ** decimals;
  if (!(tokens > 0)) throw new Error("the fill returned no tokens");
  const solPerToken = Number(lamports) / 1e9 / tokens;
  return { tokens, solPerToken, usd: solPerToken * solUsd };
}

export function perpOrderSize(usd: number, leverage: number, px: number, szDecimals: number): number {
  const sz = roundSize((usd * leverage) / px, szDecimals);
  if (!(sz > 0)) throw new Error(`size rounds to zero ($${usd} x${leverage} at ${px})`);
  return sz;
}

/** An IOC limit that crosses the book by `slipBps` (config hl.max_slippage_bps), rounded to Hyperliquid's price rules. */
export function iocPrice(px: number, isBuy: boolean, szDecimals: number, slipBps: number): number {
  const p = isBuy ? px * (1 + slipBps / 10_000) : px * (1 - slipBps / 10_000);
  return roundPerpPrice(p, szDecimals);
}

/** stopPct / targetPct are loss / gain on the POSITION (margin), so price moves by pct / leverage. */
export function exitPrices(entry: number, side: "long" | "short", leverage: number, stopPct?: number, targetPct?: number) {
  const dir = side === "long" ? 1 : -1;
  return {
    stop: stopPct ? entry * (1 - (dir * stopPct) / 100 / leverage) : null,
    target: targetPct ? entry * (1 + (dir * targetPct) / 100 / leverage) : null,
  };
}

export function exitHit(side: "long" | "short", mark: number, stop: number | null, target: number | null): "stop" | "target" | null {
  if (side === "long") {
    if (stop !== null && mark <= stop) return "stop";
    if (target !== null && mark >= target) return "target";
  } else {
    if (stop !== null && mark >= stop) return "stop";
    if (target !== null && mark <= target) return "target";
  }
  return null;
}

export function pnlUsd(side: "long" | "short", entry: number, exit: number, size: number): number {
  return (side === "long" ? exit - entry : entry - exit) * size;
}
