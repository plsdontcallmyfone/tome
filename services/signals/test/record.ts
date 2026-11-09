// Records real responses into test/fixtures (run by hand: `TOME_DATABASE_URL=postgres:///tome_test npx tsx test/record.ts`).
// It wraps fetch, so every fixture is exactly what the source answered. Costs about one cent (5 X posts).
// Secrets never reach a fixture: requests are keyed by a name, not by URL, and only bodies are saved.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { db } from "@tome/db";
import { clearCache, readSignal, realDeps, type Deps } from "../src/index.ts";

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
fs.mkdirSync(DIR, { recursive: true });
let saveAs: string | null = null;
const deps: Deps = {
  ...realDeps,
  cfg: async <T>(k: string) => (k === "x_max_items" ? (5 as T) : k === "x_run_cap_usd" ? (0.01 as T) : realDeps.cfg<T>(k)),
  fetch: async (input, init) => {
    const r = await fetch(input as any, init);
    const text = await r.text();
    const u = new URL(String(input));
    const name = saveAs ?? u.hostname;
    const file = name === "rss" ? `rss-${u.hostname.replace(/^www\./, "")}.xml` : `${name}.json`;
    if (r.ok) fs.writeFileSync(path.join(DIR, file), name === "rss" ? text.slice(0, 60_000) : JSON.stringify(JSON.parse(text), null, 1));
    return new Response(text, { status: r.status, headers: r.headers });
  },
};
const SOL = "So11111111111111111111111111111111111111112";
const cases: [string, string, Record<string, unknown>][] = [
  ["jupiter-price", "price", { venue: "solana", market: "SOL" }],
  ["fear-greed", "fear_greed", {}],
  ["rss", "news", { query: "bitcoin", windowMins: 1440 }],
  ["apify-x-posts", "x_posts", { handle: "federalreserve", count: "window", windowMins: 10080 }],
  ["sol-signatures", "wallet", { address: "vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg", chain: "solana" }],
  ["sol-balance", "wallet", { address: "vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg", metric: "sol_balance" }],
  ["sol-token-balance", "wallet", { address: "vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg", metric: "token_balance", mint: SOL }],
];
for (const [name, kind, params] of cases) {
  saveAs = name;
  clearCache();
  const r = await readSignal({ id: name, kind: kind as any, label: name, params }, { deps, maxWaitMs: 150_000 });
  console.log(name, JSON.stringify(r).slice(0, 200));
}
await db().end();
