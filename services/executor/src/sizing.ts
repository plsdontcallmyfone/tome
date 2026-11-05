// Pure order math, tested: size from USD and leverage, aggressive IOC price, stop/target prices.
import { roundPerpPrice, roundSize } from "@tome/hl";

export function perpOrderSize(usd: number, leverage: number, px: number, szDecimals: number): number {
  const sz = roundSize((usd * leverage) / px, szDecimals);
  if (!(sz > 0)) throw new Error(`size rounds to zero ($${usd} x${leverage} at ${px})`);
  return sz;
}

/** An IOC limit that crosses the book by `slipBps`, rounded to Hyperliquid's price rules. */
export function iocPrice(px: number, isBuy: boolean, szDecimals: number, slipBps = 100): number {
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
