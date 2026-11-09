// Hyperliquid perps (price, funding, open interest, indicators) and Solana token prices.
import { cached } from "../cache.ts";
import { HlMarket } from "../hyperliquid.ts";
import { atr, bbands, ema, macd, rsi, sma } from "../indicators.ts";
import { no, ok, type Reader } from "./types.ts";

export const market = new HlMarket();
const hl = () => `hyperliquid:${market.network}${market.live ? " (live)" : ""}`;

const TF_MS: Record<string, number> = { "1m": 60e3, "5m": 300e3, "15m": 900e3, "1h": 3600e3, "4h": 14400e3, "1d": 86400e3 };
export const WSOL = "So11111111111111111111111111111111111111112";
const JUP_PRICE = "https://lite-api.jup.ag/price/v3";
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export const price: Reader<"price"> = {
  kind: "price", wired: true,
  params: "{ venue: hyperliquid | solana, market } (Hyperliquid coin like ETH or xyz:NVDA; for solana a token mint address, or SOL)",
  note: "USD price. Hyperliquid mid (live feed when connected); Solana tokens from Jupiter's price API. Free.",
  async read(p, ctx) {
    if (p.venue === "solana") {
      const mint = p.market.toUpperCase() === "SOL" ? WSOL : p.market;
      if (!MINT.test(mint)) return no(`"${p.market}" is not a Solana mint address`);
      const ttl = (await ctx.deps.cfg<number>("sol_price_ttl_secs")) * 1000;
      const j = await cached(`jup:${mint}`, ttl, async () => {
        const r = await ctx.deps.fetch(`${JUP_PRICE}?ids=${mint}`);
        if (!r.ok) throw new Error(`Jupiter price answered ${r.status}`);
        return (await r.json()) as Record<string, { usdPrice?: number }>;
      }, { maxWaitMs: ctx.maxWaitMs });
      const v = Number(j?.[mint]?.usdPrice);
      if (!Number.isFinite(v) || v <= 0) return no(`Jupiter has no price for ${mint}`);
      return ok(ctx, v, "usd", "jupiter price v3");
    }
    const c = await market.perp(p.market);
    return ok(ctx, c.mid ?? c.mark, "usd", hl());
  },
};

export const funding: Reader<"funding"> = {
  kind: "funding", wired: true, params: "{ market }",
  note: "Hyperliquid funding, % per hour (positive: longs pay). Free.",
  async read(p, ctx) { return ok(ctx, (await market.perp(p.market)).fundingHourly * 100, "pct_per_hour", hl()); },
};

export const openInterest: Reader<"open_interest"> = {
  kind: "open_interest", wired: true, params: "{ market }",
  note: "Hyperliquid open interest in USD. Free.",
  async read(p, ctx) { return ok(ctx, (await market.perp(p.market)).openInterestUsd, "usd", hl()); },
};

export const indicator: Reader<"indicator"> = {
  kind: "indicator", wired: true,
  params: "{ market, name: rsi | sma | ema | macd | bbands | atr, period (default 14), timeframe: 1m | 5m | 15m | 1h | 4h | 1d, output? }",
  note: "From Hyperliquid candles. macd output: hist (default), macd or signal, with fast 12, slow 26, signal 9 unless given. bbands output: pctb (default, 0 = lower band, 1 = upper), upper, middle or lower. atr is in USD. Free.",
  async read(p, ctx) {
    const ms = TF_MS[p.timeframe]!;
    market.candleTtlMs = (await ctx.deps.cfg<number>("candles_ttl_secs")) * 1000;
    const slow = p.slow ?? 26, sig = p.signal ?? 9;
    const bars = p.name === "macd" ? (slow + sig) * 4 : p.period * 4 + 5;
    const candles = await market.candles((await market.perp(p.market)).coin, p.timeframe, ms * bars);
    const closes = candles.map((c) => c.c);
    const src = `hyperliquid ${p.timeframe} candles`;
    switch (p.name) {
      case "rsi": return ok(ctx, rsi(closes, p.period), "index", src);
      case "sma": return ok(ctx, sma(closes, p.period), "usd", src);
      case "ema": return ok(ctx, ema(closes, p.period), "usd", src);
      case "atr": return ok(ctx, atr(candles, p.period), "usd", src);
      case "macd": {
        const m = macd(closes, p.fast ?? 12, slow, sig);
        const out = (p.output ?? "hist") as keyof typeof m;
        if (!(out in m)) return no(`macd output must be macd, signal or hist, not "${p.output}"`);
        return ok(ctx, m[out], "usd", src);
      }
      case "bbands": {
        const b = bbands(closes, p.period, p.mult ?? 2);
        const out = (p.output ?? "pctb") as keyof typeof b;
        if (!(out in b)) return no(`bbands output must be upper, middle, lower or pctb, not "${p.output}"`);
        return ok(ctx, b[out], out === "pctb" ? "ratio" : "usd", src);
      }
    }
  },
};
