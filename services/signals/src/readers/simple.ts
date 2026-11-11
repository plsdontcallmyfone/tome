// Fear and Greed, Polymarket (by slug and by question), the clock, and kinds with no source yet.
import { cached } from "../cache.ts";
import { no, ok, type Reader } from "./types.ts";

export const fearGreed: Reader<"fear_greed"> = {
  kind: "fear_greed", wired: true, params: "{}",
  note: "Crypto Fear and Greed index, 0 to 100, from alternative.me (updates daily). Free.",
  async read(_p, ctx) {
    const ttl = (await ctx.deps.cfg<number>("fear_greed_ttl_secs")) * 1000;
    const j: any = await cached("fng", ttl, async () => (await ctx.deps.fetch("https://api.alternative.me/fng/?limit=1")).json(), { maxWaitMs: ctx.maxWaitMs });
    const v = Number(j?.data?.[0]?.value);
    if (!Number.isFinite(v)) return no("fear and greed source returned no value");
    const label = j?.data?.[0]?.value_classification;
    return ok(ctx, v, "index", "alternative.me", typeof label === "string" && label ? { label } : undefined);
  },
};

const GAMMA = "https://gamma-api.polymarket.com";
function yesPct(m: any): number {
  try {
    const prices = typeof m?.outcomePrices === "string" ? JSON.parse(m.outcomePrices) : m?.outcomePrices;
    return Number(prices?.[0]) * 100;
  } catch { return NaN; }
}

export const polymarket: Reader<"polymarket"> = {
  kind: "polymarket", wired: true, params: "{ market } (the market's slug)",
  note: "Probability of YES in %, from Polymarket. Free.",
  async read(p, ctx) {
    const ttl = (await ctx.deps.cfg<number>("polymarket_ttl_secs")) * 1000;
    const j: any = await cached(`pm:${p.market}`, ttl, async () => (await ctx.deps.fetch(`${GAMMA}/markets?slug=${encodeURIComponent(p.market)}`)).json(), { maxWaitMs: ctx.maxWaitMs });
    const m = Array.isArray(j) ? j[0] : null;
    const yes = yesPct(m);
    if (!Number.isFinite(yes)) return no(`no Polymarket market "${p.market}"`);
    return ok(ctx, yes, "pct", "polymarket gamma", { question: String(m.question ?? p.market), url: marketUrl(String(m.slug ?? p.market), m.events?.[0]?.slug) });
  },
};

/** The market's page: its event when the source names one, else the market slug (Polymarket redirects it). */
export function marketUrl(slug: string, eventSlug?: unknown): string {
  return typeof eventSlug === "string" && eventSlug
    ? `https://polymarket.com/event/${encodeURIComponent(eventSlug)}`
    : `https://polymarket.com/market/${encodeURIComponent(slug)}`;
}

/** The most traded open yes/no market among the search results, or null. */
export function pickMarket(search: any): { slug: string; question: string; yes: number; url: string } | null {
  const markets: any[] = [];
  const eventOf = new Map<any, unknown>();
  for (const e of search?.events ?? []) for (const m of e?.markets ?? []) { markets.push(m); eventOf.set(m, e?.slug); }
  const open = markets
    .filter((m) => m && m.closed !== true && m.active !== false && Number.isFinite(yesPct(m)))
    .sort((a, b) => Number(b.volume ?? b.volumeNum ?? 0) - Number(a.volume ?? a.volumeNum ?? 0));
  const m = open[0];
  return m ? { slug: String(m.slug), question: String(m.question ?? m.slug), yes: yesPct(m), url: marketUrl(String(m.slug), eventOf.get(m)) } : null;
}

export const forecast: Reader<"forecast"> = {
  kind: "forecast", wired: true, params: "{ question }",
  note: "Market-implied probability in %: the YES price of the most traded open Polymarket market matching the question (the source names which market). It is a market price, not tome's own forecast. Free.",
  async read(p, ctx) {
    const ttl = (await ctx.deps.cfg<number>("polymarket_ttl_secs")) * 1000;
    const j: any = await cached(`pmq:${p.question.toLowerCase()}`, ttl, async () => {
      const r = await ctx.deps.fetch(`${GAMMA}/public-search?q=${encodeURIComponent(p.question)}&limit_per_type=10`);
      if (!r.ok) throw new Error(`Polymarket search answered ${r.status}`);
      return r.json();
    }, { maxWaitMs: ctx.maxWaitMs });
    const m = pickMarket(j);
    if (!m) return no(`no open Polymarket market matches "${p.question}"`);
    return ok(ctx, m.yes, "pct", `polymarket: ${m.question} (${m.slug})`, { question: m.question, url: m.url });
  },
};

export const time: Reader<"time"> = {
  kind: "time", wired: true, params: "{}",
  note: "The current time in milliseconds. Schedules (cron) are not evaluated yet.",
  async read(_p, ctx) { return ok(ctx, ctx.deps.now(), "ms", "clock"); },
};

export const liquidations: Reader<"liquidations"> = {
  kind: "liquidations", wired: false, params: "{ market?, side?, window }",
  note: "Not wired: Hyperliquid has no free market-wide liquidation feed (its API only reports an account's own liquidations).",
  async read() { return no("liquidations are not wired: Hyperliquid has no free market-wide liquidation feed"); },
};
