// Test doubles: fetch answers from the recorded fixtures, config from the migration's defaults, and
// cursors and spend in memory. No network and no database.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Deps } from "../src/index.ts";

export const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
export const fx = (f: string) => fs.readFileSync(path.join(FIX, f), "utf8");

export const CFG: Record<string, unknown> = {
  x_ttl_secs: 300, x_max_items: 20, x_run_cap_usd: 0.05, x_daily_budget_usd: 2, x_usd_per_tweet: 0.0004,
  news_ttl_secs: 120, wallet_ttl_secs: 20, sol_price_ttl_secs: 5, fear_greed_ttl_secs: 300, polymarket_ttl_secs: 30, candles_ttl_secs: 20, detail_max_items: 5, http_timeout_ms: 8000,
  news_feeds: [
    { name: "CoinDesk", url: "https://www.coindesk.com/arc/outboundfeeds/rss" },
    { name: "Cointelegraph", url: "https://cointelegraph.com/rss" },
    { name: "Decrypt", url: "https://decrypt.co/feed" },
    { name: "The Block", url: "https://www.theblock.co/rss.xml" },
    { name: "CNBC Economy", url: "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=20910258" },
  ],
};

export interface Fake extends Deps { calls: { url: string; init?: RequestInit }[]; clock: number; spent: Record<string, number>; cfgMap: Record<string, unknown>; route(match: string, body: string | (() => string), status?: number): void }

export function fakeDeps(now = Date.parse("2026-11-09T21:10:00Z")): Fake {
  const routes: [string, string | (() => string), number][] = [];
  const cursors = new Map<string, Record<string, any>>();
  const d: Fake = {
    calls: [], clock: now, spent: {}, cfgMap: { ...CFG },
    route(match, body, status = 200) { routes.unshift([match, body, status]); },
    fetch: (async (input: any, init?: RequestInit) => {
      const url = String(input);
      d.calls.push({ url, init });
      const hit = routes.find(([m]) => url.includes(m) || String(init?.body ?? "").includes(m));
      if (!hit) return new Response("not found", { status: 404 });
      return new Response(typeof hit[1] === "function" ? hit[1]() : hit[1], { status: hit[2] });
    }) as typeof fetch,
    now: () => d.clock,
    cfg: async <T>(k: string) => {
      if (!(k in d.cfgMap)) throw new Error(`config key "signals.${k}" is not set`);
      return d.cfgMap[k] as T;
    },
    cursor: {
      get: async (s, k) => cursors.get(`${s}|${k}`) ?? null,
      set: async (s, k, c) => { cursors.set(`${s}|${k}`, c); },
    },
    spend: {
      today: async (src) => d.spent[src] ?? 0,
      add: async (src, usd) => { d.spent[src] = (d.spent[src] ?? 0) + usd; },
    },
    secret: async (name) => (name === "apify" ? "test-token" : null),
  };
  d.route("lite-api.jup.ag", fx("jupiter-price.json"));
  d.route("alternative.me", fx("fear-greed.json"));
  d.route("coindesk.com", fx("rss-coindesk.com.xml"));
  d.route("cointelegraph.com", fx("rss-cointelegraph.com.xml"));
  d.route("decrypt.co", fx("rss-decrypt.co.xml"));
  d.route("theblock.co", fx("rss-theblock.co.xml"));
  d.route("cnbc.com", fx("rss-search.cnbc.com.xml"));
  d.route("api.apify.com", fx("apify-x-posts.json"));
  d.route("getSignaturesForAddress", fx("sol-signatures.json"));
  d.route("getBalance", fx("sol-balance.json"));
  d.route("getTokenAccountsByOwner", fx("sol-token-balance.json"));
  d.route("public-search", fx("polymarket-search.handwritten.json"));
  return d;
}
