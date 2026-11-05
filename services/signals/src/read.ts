// Reads the current value of a Signal. Each kind either returns a real number from a live source or
// says plainly that it is not wired yet; the engine never invents a value.
import type { Signal } from "@tome/core";
import { HlMarket } from "./hyperliquid.ts";

export type Reading =
  | { ok: true; value: number; unit: string; at: number; source: string }
  | { ok: false; reason: string };

export const market = new HlMarket();

function rsi(closes: number[], period: number): number {
  if (closes.length <= period) throw new Error(`need ${period + 1} candles, have ${closes.length}`);
  let gain = 0, loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i]! - closes[i - 1]!;
    if (d >= 0) gain += d; else loss -= d;
  }
  let ag = gain / period, al = loss / period;
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i]! - closes[i - 1]!;
    ag = (ag * (period - 1) + Math.max(d, 0)) / period;
    al = (al * (period - 1) + Math.max(-d, 0)) / period;
  }
  return al === 0 ? 100 : 100 - 100 / (1 + ag / al);
}
const TF_MS: Record<string, number> = { "1m": 60e3, "5m": 300e3, "15m": 900e3, "1h": 3600e3, "4h": 14400e3, "1d": 86400e3 };

export async function readSignal(s: Signal): Promise<Reading> {
  const p = s.params as Record<string, any>;
  const at = Date.now();
  try {
    switch (s.kind) {
      case "price": {
        if (p.venue && p.venue !== "hyperliquid") return { ok: false, reason: `price on ${p.venue} is not wired yet` };
        const c = await market.perp(String(p.market));
        return { ok: true, value: c.mid ?? c.mark, unit: "usd", at, source: `hyperliquid:${market.network}` };
      }
      case "funding": {
        const c = await market.perp(String(p.market));
        return { ok: true, value: c.fundingHourly * 100, unit: "pct_per_hour", at, source: `hyperliquid:${market.network}` };
      }
      case "open_interest": {
        const c = await market.perp(String(p.market));
        return { ok: true, value: c.openInterestUsd, unit: "usd", at, source: `hyperliquid:${market.network}` };
      }
      case "indicator": {
        const tf = String(p.timeframe ?? "1h");
        const period = Number(p.period ?? 14);
        const ms = TF_MS[tf];
        if (!ms) return { ok: false, reason: `timeframe ${tf} not supported` };
        const candles = await market.candles(String(p.market), tf, ms * (period * 4 + 5));
        const closes = candles.map((c) => c.c);
        const name = String(p.name);
        if (name === "rsi") return { ok: true, value: rsi(closes, period), unit: "index", at, source: "hyperliquid candles" };
        if (name === "sma") {
          if (closes.length < period) throw new Error("not enough candles");
          const w = closes.slice(-period);
          return { ok: true, value: w.reduce((a, b) => a + b, 0) / period, unit: "usd", at, source: "hyperliquid candles" };
        }
        return { ok: false, reason: `indicator ${name} is not wired yet` };
      }
      case "fear_greed": {
        const r = await fetch("https://api.alternative.me/fng/?limit=1");
        const j: any = await r.json();
        const v = Number(j?.data?.[0]?.value);
        if (!Number.isFinite(v)) return { ok: false, reason: "fear and greed source returned no value" };
        return { ok: true, value: v, unit: "index", at, source: "alternative.me" };
      }
      case "polymarket": {
        const slug = String(p.market);
        const r = await fetch(`https://gamma-api.polymarket.com/markets?slug=${encodeURIComponent(slug)}`);
        const j: any = await r.json();
        const m = Array.isArray(j) ? j[0] : null;
        const prices = m?.outcomePrices ? JSON.parse(m.outcomePrices) : null;
        const yes = prices ? Number(prices[0]) : NaN;
        if (!Number.isFinite(yes)) return { ok: false, reason: `no Polymarket market "${slug}"` };
        return { ok: true, value: yes * 100, unit: "pct", at, source: "polymarket gamma" };
      }
      case "time":
        return { ok: true, value: at, unit: "ms", at, source: "clock" };
      default:
        return { ok: false, reason: `${s.kind} signals are not wired yet` };
    }
  } catch (e) {
    return { ok: false, reason: (e as Error).message };
  }
}
