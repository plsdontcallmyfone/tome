// X posts through Apify's tweet scraper (paid per tweet). Every run carries a hard charge cap, the day's
// estimated spend is kept in signal_spend, and the reader refuses once the daily budget is reached.
// One fetch per query is shared by every strategy for signals.x_ttl_secs.
import { cached, NotReady } from "../cache.ts";
import { countNew, type ReadCtx } from "../deps.ts";
import { no, ok, type Reader, type Reading } from "./types.ts";

export interface Tweet { id: string; handle: string; text: string; createdAt: number | null }
const ACTOR = "https://api.apify.com/v2/acts/apidojo~tweet-scraper/run-sync-get-dataset-items";

export function toTweet(t: any): Tweet | null {
  const id = t?.id ?? t?.id_str;
  if (!id || typeof (t.text ?? t.fullText) !== "string") return null; // the actor pads empty searches with placeholder rows
  const at = Date.parse(t.createdAt ?? "");
  return { id: String(id), handle: String(t.author?.userName ?? t.user?.screen_name ?? ""), text: String(t.text ?? t.fullText), createdAt: Number.isFinite(at) ? at : null };
}

class OverBudget extends Error {}

async function search(ctx: ReadCtx, query: string): Promise<Tweet[]> {
  const { deps } = ctx;
  const [ttl, maxItems, runCap, budget, perTweet] = await Promise.all([
    deps.cfg<number>("x_ttl_secs"), deps.cfg<number>("x_max_items"), deps.cfg<number>("x_run_cap_usd"), deps.cfg<number>("x_daily_budget_usd"), deps.cfg<number>("x_usd_per_tweet"),
  ]);
  return cached(`x:${query}`, ttl * 1000, async () => {
    const token = await deps.secret("apify");
    if (!token) throw new Error("X posts are not set up: no Apify token on this server");
    const spent = await deps.spend.today("apify_x");
    const worst = Math.min(runCap, maxItems * perTweet);
    if (spent + worst > budget) throw new OverBudget(`today's X budget is used up ($${spent.toFixed(2)} of $${budget.toFixed(2)}); it resets at 00:00 UTC`);
    const r = await deps.fetch(`${ACTOR}?timeout=120&maxTotalChargeUsd=${runCap}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ searchTerms: [query], maxItems, sort: "Latest" }),
    });
    if (!r.ok) throw new Error(`the X source (Apify) answered ${r.status}`);
    const rows = (await r.json()) as any[];
    const tweets = (Array.isArray(rows) ? rows : []).map(toTweet).filter((t): t is Tweet => t !== null);
    // an estimate from the configured price: Apify bills per returned item
    await deps.spend.add("apify_x", Math.min(runCap, Math.max(1, Array.isArray(rows) ? rows.length : 0) * perTweet));
    return tweets;
  }, { maxWaitMs: ctx.maxWaitMs });
}

async function count(ctx: ReadCtx, query: string, mode: "new" | "window", windowMins: number, filter?: (t: Tweet) => boolean): Promise<Reading> {
  let tweets: Tweet[];
  try { tweets = await search(ctx, query); }
  catch (e) {
    if (e instanceof NotReady) return no("fetching X posts; ready on the next check");
    return no((e as Error).message);
  }
  const hits = filter ? tweets.filter(filter) : tweets;
  const max = await ctx.deps.cfg<number>("x_max_items");
  const src = `x via apify (latest ${max} posts per check)`;
  if (mode === "new") {
    const n = await countNew(ctx, hits.map((t) => t.id));
    if (n !== null) return ok(ctx, n, "count", src);
  }
  const since = ctx.deps.now() - windowMins * 60_000;
  return ok(ctx, hits.filter((t) => t.createdAt !== null && t.createdAt >= since).length, "count", src);
}

const HANDLE = /^[A-Za-z0-9_]{1,15}$/;
const COST = "Paid: about $0.0004 per post fetched, capped per run and per day in config; refuses when the day's budget is used up. Counts are capped at the posts fetched per check.";

export const xPosts: Reader<"x_posts"> = {
  kind: "x_posts", wired: true,
  params: "{ handle, about?, count: new (default) | window, windowMins (default 60) }",
  note: `Posts by one X account (replies excluded), optionally only those containing the "about" words. new: posts since this strategy's last check (0 on the first). ${COST}`,
  async read(p, ctx) {
    const h = p.handle.replace(/^@/, "");
    if (!HANDLE.test(h)) return no(`"${p.handle}" is not an X handle`);
    const words = (p.about ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    return count(ctx, `from:${h} -filter:replies`, p.count, p.windowMins, words.length ? (t) => words.every((w) => t.text.toLowerCase().includes(w)) : undefined);
  },
};

export const xMentions: Reader<"x_mentions"> = {
  kind: "x_mentions", wired: true,
  params: "{ query, count: window (default) | new, windowMins (default 60) }",
  note: `Recent X posts matching a search (words or a cashtag; retweets excluded). ${COST}`,
  async read(p, ctx) {
    return count(ctx, `${p.query.replace(/[\n\r]/g, " ").slice(0, 200)} -filter:retweets`, p.count, p.windowMins);
  },
};
