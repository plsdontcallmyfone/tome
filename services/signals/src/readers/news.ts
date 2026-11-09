// Headlines from keyless RSS feeds (the list is config signals.news_feeds). A query matches when every
// word of it appears in the title or summary.
import { cached } from "../cache.ts";
import { countNew } from "../deps.ts";
import { no, ok, type Reader } from "./types.ts";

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

export const news: Reader<"news"> = {
  kind: "news", wired: true,
  params: "{ query, count: window (default) | new, windowMins (default 60) }",
  note: "Headline count from RSS feeds (CoinDesk, Cointelegraph, Decrypt, The Block, CNBC Economy). A headline matches when every query word is in its title or summary. window: published in the last windowMins. new: appeared since this strategy's last check (0 on the first). Free.",
  async read(p, ctx) {
    const feeds = await ctx.deps.cfg<Feed[]>("news_feeds");
    const ttl = (await ctx.deps.cfg<number>("news_ttl_secs")) * 1000;
    const got = await cached("news:all", ttl, async () => {
      const per = await Promise.all(feeds.map(async (f) => {
        try {
          const r = await ctx.deps.fetch(f.url, { headers: { "user-agent": "tome-signals/1.0", accept: "application/rss+xml, application/xml, text/xml" }, redirect: "follow" });
          if (!r.ok) return { name: f.name, items: [] as NewsItem[], error: `${r.status}` };
          return { name: f.name, items: parseRss(await r.text(), f.name) };
        } catch (e) { return { name: f.name, items: [] as NewsItem[], error: (e as Error).message }; }
      }));
      if (per.every((x) => x.error)) throw new Error(`no news feed answered (${per.map((x) => `${x.name}: ${x.error}`).join("; ")})`);
      return per;
    }, { maxWaitMs: ctx.maxWaitMs });
    const live = got.filter((g) => !g.error).map((g) => g.name);
    const hits = got.flatMap((g) => g.items).filter((i) => matches(i, p.query));
    const src = `rss: ${live.join(", ")}`;
    if (p.count === "new") {
      const n = await countNew(ctx, hits.map((h) => h.id));
      if (n !== null) return ok(ctx, n, "count", src);
    }
    const since = ctx.deps.now() - p.windowMins * 60_000;
    return ok(ctx, hits.filter((h) => h.published !== null && h.published >= since).length, "count", src);
  },
};
