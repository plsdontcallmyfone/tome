// Headlines from keyless RSS feeds (the list is config signals.news_feeds). A query matches when every
// word of it appears in the title or summary.
import { cached } from "../cache.ts";
import { freshIds, type Deps } from "../deps.ts";
import { ok, type Item, type Reader } from "./types.ts";

export interface NewsItem { id: string; feed: string; title: string; summary: string; link: string; published: number | null }

const decode = (s: string) => s
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
  .replace(/<[^>]+>/g, " ")
  .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/\s+/g, " ").trim();
const tag = (it: string, name: string) => decode(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, "i").exec(it)?.[1] ?? "");

/** RSS 2.0 items (and Atom entries) as plain text. Feed text is data: it is only ever matched and counted. */
export function parseRss(xml: string, feed: string): NewsItem[] {
  const out: NewsItem[] = [];
  for (const m of xml.matchAll(/<(item|entry)\b[\s\S]*?<\/\1>/gi)) {
    const it = m[0];
    const title = tag(it, "title");
    const link = tag(it, "link") || /<link[^>]*href="([^"]+)"/i.exec(it)?.[1] || tag(it, "guid") || tag(it, "id");
    const pub = Date.parse(tag(it, "pubDate") || tag(it, "published") || tag(it, "updated"));
    if (!title) continue;
    out.push({ id: link || `${feed}:${title}`, feed, title: title.slice(0, 300), summary: (tag(it, "description") || tag(it, "summary")).slice(0, 600), link: link.slice(0, 500), published: Number.isFinite(pub) ? pub : null });
  }
  return out;
}

export function matches(i: NewsItem, query: string): boolean {
  const hay = `${i.title} ${i.summary}`.toLowerCase();
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}

interface Feed { name: string; url: string }

/** Headline, feed name and link only (never the summary or the article). Null when the feed gave no time: a time is never made up. */
export function newsItem(i: NewsItem, counted?: Set<string>): Item | null {
  if (i.published === null) return null;
  return {
    title: i.title, by: i.feed, ...(/^https?:\/\//.test(i.link) ? { url: i.link } : {}), at: new Date(i.published).toISOString(),
    id: i.id, source: "news", ...(counted ? { match: counted.has(i.id) } : {}),
  };
}

/** The newest `max` of these headlines as items, newest first. `counted`: the ids the signal counted this check (sets `match`). */
export function newestItems(hits: NewsItem[], max: number, counted?: Set<string>): Item[] {
  return hits.filter((h) => h.published !== null).sort((a, b) => b.published! - a.published!).slice(0, Math.max(0, max))
    .map((h) => newsItem(h, counted)).filter((x): x is Item => x !== null);
}

/** Every configured feed, fetched once per signals.news_ttl_secs and shared by the reader and the news card. */
export async function fetchNews(deps: Deps, maxWaitMs?: number): Promise<{ name: string; items: NewsItem[]; error?: string }[]> {
  const feeds = await deps.cfg<Feed[]>("news_feeds");
  const ttl = (await deps.cfg<number>("news_ttl_secs")) * 1000;
  const timeout = await deps.cfg<number>("http_timeout_ms");
  return cached("news:all", ttl, async () => {
    const per = await Promise.all(feeds.map(async (f) => {
      try {
        const r = await deps.fetch(f.url, { headers: { "user-agent": "tome-signals/1.0", accept: "application/rss+xml, application/xml, text/xml" }, redirect: "follow", signal: AbortSignal.timeout(timeout) });
        if (!r.ok) return { name: f.name, items: [] as NewsItem[], error: `${r.status}` };
        return { name: f.name, items: parseRss(await r.text(), f.name) };
      } catch (e) { return { name: f.name, items: [] as NewsItem[], error: (e as Error).message }; }
    }));
    if (per.every((x) => x.error)) throw new Error(`no news feed answered (${per.map((x) => `${x.name}: ${x.error}`).join("; ")})`);
    return per;
  }, { maxWaitMs });
}

export const news: Reader<"news"> = {
  kind: "news", wired: true,
  params: "{ query, count: window (default) | new, windowMins (default 60) }",
  note: "Headline count from RSS feeds (CoinDesk, Cointelegraph, Decrypt, The Block, CNBC Economy). A headline matches when every query word is in its title or summary. window: published in the last windowMins. new: appeared since this strategy's last check (0 on the first). Free.",
  async read(p, ctx) {
    const got = await fetchNews(ctx.deps, ctx.maxWaitMs);
    const max = await ctx.deps.cfg<number>("detail_max_items");
    const live = got.filter((g) => !g.error).map((g) => g.name);
    const hits = got.flatMap((g) => g.items).filter((i) => matches(i, p.query));
    const src = `rss: ${live.join(", ")}`;
    if (p.count === "new") {
      const fresh = await freshIds(ctx, hits.map((h) => h.id));
      // the new headlines come first, so the ones that made the count are the ones shown (and judged for sentiment)
      if (fresh !== null) {
        const set = new Set(fresh);
        return ok(ctx, fresh.length, "count", src, { items: [...newestItems(hits.filter((h) => set.has(h.id)), max, set), ...newestItems(hits.filter((h) => !set.has(h.id)), max, set)].slice(0, max) });
      }
    }
    const since = ctx.deps.now() - p.windowMins * 60_000;
    const inWindow = hits.filter((h) => h.published !== null && h.published >= since);
    return ok(ctx, inWindow.length, "count", src, { items: newestItems(inWindow, max, new Set(inWindow.map((h) => h.id))) });
  },
};
