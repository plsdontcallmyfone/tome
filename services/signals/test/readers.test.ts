// Every reader against recorded real responses (test/fixtures; record.ts made them), plus the cursor,
// the X budget, the cache and param checks. No network.
import { beforeEach, describe, expect, test } from "vitest";
import type { Signal } from "@tome/core";
import { atr, bbands, clearCache, ema, macd, readSignal, rsi, sma, wiredSignals, wiredSignalsText, type Candle } from "../src/index.ts";
import { matches, parseRss } from "../src/readers/news.ts";
import { pickMarket } from "../src/readers/simple.ts";
import { toTweet } from "../src/readers/x.ts";
import { fakeDeps, fx } from "./helpers.ts";

const sig = (kind: Signal["kind"], params: Record<string, unknown>, id = "s1"): Signal => ({ id, kind, label: kind, params });
beforeEach(() => clearCache());

describe("registry", () => {
  test("every kind has a reader; only liquidations is unwired and says why", () => {
    const w = wiredSignals();
    expect(w).toHaveLength(14);
    expect(w.filter((r) => !r.wired).map((r) => r.kind)).toEqual(["liquidations"]);
    for (const r of w) { expect(r.note.length).toBeGreaterThan(10); expect(`${r.params}${r.note}`).not.toMatch(/[—–]/); }
    expect(wiredSignalsText()).toMatch(/- liquidations .*\[not wired\]/);
  });
  test("bad params come back as a plain reason", async () => {
    const d = fakeDeps();
    expect(await readSignal(sig("news", {}), { deps: d })).toMatchObject({ ok: false, reason: expect.stringMatching(/news params: query/) });
    expect(await readSignal(sig("indicator", { market: "ETH", name: "vwap" }), { deps: d })).toMatchObject({ ok: false });
    expect(await readSignal(sig("liquidations", {}), { deps: d })).toMatchObject({ ok: false, reason: expect.stringMatching(/no free market-wide/) });
  });
});

describe("solana price (Jupiter, recorded)", () => {
  test("SOL resolves to the wrapped SOL mint and returns the recorded price", async () => {
    const d = fakeDeps();
    const want = JSON.parse(fx("jupiter-price.json")).So11111111111111111111111111111111111111112.usdPrice;
    const r = await readSignal(sig("price", { venue: "solana", market: "SOL" }), { deps: d });
    expect(r).toMatchObject({ ok: true, value: want, unit: "usd", source: "jupiter price v3" });
    await readSignal(sig("price", { venue: "solana", market: "SOL" }), { deps: d });
    expect(d.calls).toHaveLength(1); // second read came from the cache
  });
  test("a mint Jupiter does not know, and a non-address, are refused", async () => {
    const d = fakeDeps();
    expect(await readSignal(sig("price", { venue: "solana", market: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" }), { deps: d })).toMatchObject({ ok: false, reason: expect.stringMatching(/no price/) });
    expect(await readSignal(sig("price", { venue: "solana", market: "not a mint" }), { deps: d })).toMatchObject({ ok: false });
  });
});

describe("fear and greed, forecast", () => {
  test("fear and greed (recorded)", async () => {
    const want = Number(JSON.parse(fx("fear-greed.json")).data[0].value);
    expect(await readSignal(sig("fear_greed", {}), { deps: fakeDeps() })).toMatchObject({ ok: true, value: want, unit: "index" });
  });
  test("forecast picks the most traded OPEN market and names it", async () => {
    const r = await readSignal(sig("forecast", { question: "example question" }), { deps: fakeDeps() });
    expect(r).toMatchObject({ ok: true, value: 27, unit: "pct" }); // the 900k market is closed
    expect(r.ok && r.source).toMatch(/example-question-three/);
    expect(pickMarket({ events: [] })).toBeNull();
    const d = fakeDeps();
    d.route("public-search", JSON.stringify({ events: [] }));
    expect(await readSignal(sig("forecast", { question: "nothing matches" }), { deps: d })).toMatchObject({ ok: false });
  });
});

describe("news (recorded RSS)", () => {
  test("parses every recorded feed", () => {
    for (const f of ["rss-coindesk.com.xml", "rss-cointelegraph.com.xml", "rss-decrypt.co.xml", "rss-theblock.co.xml", "rss-search.cnbc.com.xml"]) {
      const items = parseRss(fx(f), f);
      expect(items.length, f).toBeGreaterThan(5);
      expect(items.every((i) => i.title && !/[<>]/.test(i.title)), f).toBe(true);
      expect(items.filter((i) => i.published !== null).length, f).toBeGreaterThan(5);
    }
  });
  test("window count equals a direct count over the fixtures", async () => {
    const d = fakeDeps();
    const all = ["rss-coindesk.com.xml", "rss-cointelegraph.com.xml", "rss-decrypt.co.xml", "rss-theblock.co.xml", "rss-search.cnbc.com.xml"].flatMap((f) => parseRss(fx(f), f));
    const since = d.clock - 1440 * 60_000;
    const want = all.filter((i) => matches(i, "bitcoin") && i.published !== null && i.published >= since).length;
    expect(want).toBeGreaterThan(0);
    expect(await readSignal(sig("news", { query: "bitcoin", windowMins: 1440 }), { deps: d })).toMatchObject({ ok: true, value: want, unit: "count" });
    expect(d.calls).toHaveLength(5);
  });
  test("every query word must appear", () => {
    const i = { id: "1", feed: "f", title: "Fed holds rates", summary: "Powell speaks", link: "", published: 1 };
    expect(matches(i, "fed rates")).toBe(true);
    expect(matches(i, "fed cut")).toBe(false);
  });
  test("new: 0 on a strategy's first check, then only headlines it has not seen", async () => {
    const d = fakeDeps();
    const s = sig("news", { query: "bitcoin", count: "new" });
    expect(await readSignal(s, { deps: d, strategyId: "A" })).toMatchObject({ ok: true, value: 0 });
    expect(await readSignal(s, { deps: d, strategyId: "A" })).toMatchObject({ ok: true, value: 0 });
    // two new matching headlines appear in one feed
    const extra = `<item><title>Bitcoin jumps</title><link>https://x.test/1</link><pubDate>Mon, 09 Nov 2026 21:05:00 GMT</pubDate></item><item><title>More on bitcoin</title><link>https://x.test/2</link></item>`;
    d.route("decrypt.co", fx("rss-decrypt.co.xml").replace("<item>", `${extra}<item>`));
    clearCache();
    expect(await readSignal(s, { deps: d, strategyId: "A" })).toMatchObject({ ok: true, value: 2 });
    expect(await readSignal(s, { deps: d, strategyId: "A" })).toMatchObject({ ok: true, value: 0 });
    // another strategy has its own cursor: its first check is 0 too
    expect(await readSignal(s, { deps: d, strategyId: "B" })).toMatchObject({ ok: true, value: 0 });
    // a one-off read (no strategy) reports the window and changes nothing
    const w = await readSignal(s, { deps: d });
    expect(w.ok && w.value).toBeGreaterThan(0);
  });
  test("one dead feed does not sink the reading; all dead does", async () => {
    const d = fakeDeps();
    d.route("decrypt.co", "down", 503);
    const r = await readSignal(sig("news", { query: "bitcoin", windowMins: 1440 }), { deps: d });
    expect(r.ok && r.source).not.toMatch(/Decrypt/);
    clearCache();
    for (const h of ["coindesk.com", "cointelegraph.com", "theblock.co", "cnbc.com"]) d.route(h, "down", 503);
    expect(await readSignal(sig("news", { query: "bitcoin" }), { deps: d })).toMatchObject({ ok: false, reason: expect.stringMatching(/no news feed answered/) });
  });
});

describe("x (recorded Apify answer)", () => {
  test("maps real tweets and skips placeholder rows", () => {
    const rows = JSON.parse(fx("apify-x-posts.json"));
    const t = toTweet(rows[0])!;
    expect(t.handle.toLowerCase()).toBe("federalreserve");
    expect(t.id).toMatch(/^\d+$/);
    expect(t.createdAt).toBeGreaterThan(Date.parse("2020-01-01"));
    expect(toTweet({ noResults: true })).toBeNull();
  });
  test("x_posts: capped run, bearer token, spend recorded, shared by strategies", async () => {
    const d = fakeDeps();
    const s = sig("x_posts", { handle: "@federalreserve", count: "window", windowMins: 7 * 24 * 60 });
    const r = await readSignal(s, { deps: d });
    const rows = JSON.parse(fx("apify-x-posts.json")).map(toTweet);
    const want = rows.filter((t: any) => t.createdAt >= d.clock - 7 * 24 * 3600e3).length;
    expect(r).toMatchObject({ ok: true, value: want, unit: "count" });
    const c = d.calls[0]!;
    expect(c.url).toMatch(/maxTotalChargeUsd=0\.05/);
    expect(c.url).not.toMatch(/token/);
    expect((c.init!.headers as any).authorization).toBe("Bearer test-token");
    expect(JSON.parse(String(c.init!.body))).toEqual({ searchTerms: ["from:federalreserve -filter:replies"], maxItems: 20, sort: "Latest" });
    expect(d.spent.apify_x).toBeCloseTo(5 * 0.0004, 6);
    await readSignal(s, { deps: d, strategyId: "A" });
    await readSignal(sig("x_posts", { handle: "federalreserve" }), { deps: d, strategyId: "B" });
    expect(d.calls).toHaveLength(1); // same query within the TTL: no second paid run
  });
  test("new posts are counted once per strategy", async () => {
    const d = fakeDeps();
    const s = sig("x_posts", { handle: "federalreserve" });
    expect(await readSignal(s, { deps: d, strategyId: "A" })).toMatchObject({ ok: true, value: 0 });
    const rows = JSON.parse(fx("apify-x-posts.json"));
    d.route("api.apify.com", JSON.stringify([{ ...rows[0], id: "999", text: "Rates decision today" }, ...rows]));
    clearCache();
    expect(await readSignal(s, { deps: d, strategyId: "A" })).toMatchObject({ ok: true, value: 1 });
    expect(await readSignal(s, { deps: d, strategyId: "A" })).toMatchObject({ ok: true, value: 0 });
    // "about" filters on the post text
    clearCache();
    expect(await readSignal(sig("x_posts", { handle: "federalreserve", about: "rates decision", count: "window", windowMins: 10080 }, "s2"), { deps: d })).toMatchObject({ ok: true, value: 1 });
  });
  test("refuses when the day's budget is used up, without calling Apify", async () => {
    const d = fakeDeps();
    d.spent.apify_x = 1.999;
    const r = await readSignal(sig("x_mentions", { query: "$BTC" }), { deps: d });
    expect(r).toMatchObject({ ok: false, reason: expect.stringMatching(/budget is used up \(\$2\.00 of \$2\.00\)/) });
    expect(d.calls).toHaveLength(0);
  });
  test("no token, a bad handle and an Apify error are plain reasons", async () => {
    const d = fakeDeps();
    d.secret = async () => null;
    expect(await readSignal(sig("x_mentions", { query: "$BTC" }), { deps: d })).toMatchObject({ ok: false, reason: expect.stringMatching(/not set up/) });
    expect(await readSignal(sig("x_posts", { handle: "not a handle!" }), { deps: fakeDeps() })).toMatchObject({ ok: false });
    const e = fakeDeps();
    e.route("api.apify.com", "nope", 402);
    const r = await readSignal(sig("x_mentions", { query: "$ETH" }), { deps: e });
    expect(r).toMatchObject({ ok: false, reason: expect.stringMatching(/answered 402/) });
    expect(JSON.stringify(r)).not.toMatch(/test-token/);
  });
  test("a slow fetch does not stall the caller", async () => {
    const d = fakeDeps();
    const real = d.fetch;
    d.fetch = (async (...a: Parameters<typeof fetch>) => { await new Promise((r) => setTimeout(r, 300)); return real(...a); }) as typeof fetch;
    const s = sig("x_mentions", { query: "$SOL", windowMins: 10080 });
    const t0 = Date.now();
    expect(await readSignal(s, { deps: d, maxWaitMs: 30 })).toMatchObject({ ok: false, reason: expect.stringMatching(/ready on the next check/) });
    expect(Date.now() - t0).toBeLessThan(250);
    await new Promise((r) => setTimeout(r, 350));
    expect(await readSignal(s, { deps: d, maxWaitMs: 30 })).toMatchObject({ ok: true });
    expect(d.calls).toHaveLength(1);
  });
});

describe("wallet (recorded Solana RPC)", () => {
  const address = "vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg";
  test("balances", async () => {
    const d = fakeDeps();
    const lamports = JSON.parse(fx("sol-balance.json")).result.value;
    expect(await readSignal(sig("wallet", { address, metric: "sol_balance" }), { deps: d })).toMatchObject({ ok: true, value: lamports / 1e9, unit: "sol" });
    expect(await readSignal(sig("wallet", { address, metric: "token_balance", mint: "So11111111111111111111111111111111111111112" }), { deps: d })).toMatchObject({ ok: true, value: 0, unit: "tokens" });
    expect(await readSignal(sig("wallet", { address, metric: "token_balance" }), { deps: d })).toMatchObject({ ok: false });
  });
  test("new transactions per strategy; failed ones do not count", async () => {
    const d = fakeDeps();
    const s = sig("wallet", { address });
    expect(await readSignal(s, { deps: d, strategyId: "A" })).toMatchObject({ ok: true, value: 0 });
    const j = JSON.parse(fx("sol-signatures.json"));
    j.result.unshift({ ...j.result[0], signature: "NEWok", err: null }, { ...j.result[0], signature: "NEWfailed", err: { InstructionError: [0, "Custom"] } });
    d.route("getSignaturesForAddress", JSON.stringify(j));
    clearCache();
    expect(await readSignal(s, { deps: d, strategyId: "A" })).toMatchObject({ ok: true, value: 1 });
  });
  test("an RPC error is a reason and never shows the endpoint", async () => {
    const d = fakeDeps();
    d.secret = async (n) => (n === "apify" ? "t" : "https://rpc.example/?api-key=SECRETKEY");
    d.route("rpc.example", "boom", 500);
    const r = await readSignal(sig("wallet", { address }), { deps: d });
    expect(r).toMatchObject({ ok: false });
    expect(JSON.stringify(r)).not.toMatch(/SECRETKEY|rpc\.example/);
    expect(await readSignal(sig("wallet", { address: "0xnotsolana00000000000000000000000000000000" }), { deps: d })).toMatchObject({ ok: false });
  });
});

describe("calendar (official schedules in data/catalysts)", () => {
  test("minutes to and since, from the files", async () => {
    const d = fakeDeps(Date.parse("2026-01-01T00:00:00Z"));
    const to = await readSignal(sig("calendar", { event: "FOMC" }), { deps: d });
    const since = await readSignal(sig("calendar", { event: "cpi", metric: "minutes_since" }), { deps: d });
    expect(to.ok && to.value).toBeGreaterThan(0);
    expect(to.ok && to.value).toBeLessThan(60 * 24 * 60);
    expect(since.ok && since.value).toBeGreaterThan(0);
    expect(await readSignal(sig("calendar", { event: "earnings:NVDA" }), { deps: d })).toMatchObject({ ok: false, reason: expect.stringMatching(/not wired/) });
  });
  test("released fires once per strategy, on the first check after a release", async () => {
    const d = fakeDeps(Date.parse("2026-01-01T00:00:00Z"));
    const s = sig("calendar", { event: "FOMC", metric: "released" });
    expect(await readSignal(s, { deps: d, strategyId: "A" })).toMatchObject({ ok: true, value: 0 });
    const to = await readSignal(sig("calendar", { event: "FOMC" }, "s9"), { deps: d });
    d.clock += ((to.ok ? to.value : 0) + 1) * 60_000; // one minute after the next FOMC
    expect(await readSignal(s, { deps: d, strategyId: "A" })).toMatchObject({ ok: true, value: 1 });
    expect(await readSignal(s, { deps: d, strategyId: "A" })).toMatchObject({ ok: true, value: 0 });
    expect(await readSignal(s, { deps: d })).toMatchObject({ ok: true, value: 1 }); // one-off: released within the hour
  });
});

describe("indicator math", () => {
  const closes = [44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.1, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28, 46.0, 46.03, 46.41, 46.22, 45.64];
  test("rsi matches the classic Wilder worked example", () => {
    expect(rsi(closes.slice(0, 15), 14)).toBeCloseTo(70.46, 1);
    expect(rsi(closes, 14)).toBeCloseTo(57.92, 0);
  });
  test("sma, ema", () => {
    expect(sma([1, 2, 3, 4, 5], 3)).toBe(4);
    expect(ema([1, 2, 3, 4, 5], 3)).toBeCloseTo(4, 10); // seed sma(1,2,3)=2, then 3, then 4
    expect(() => sma([1], 3)).toThrow(/need 3 candles/);
  });
  test("macd: a steady rise has a positive line; a constant series is all zero", () => {
    const up = Array.from({ length: 80 }, (_, i) => 100 + i);
    const m = macd(up);
    expect(m.macd).toBeGreaterThan(0);
    expect(m.hist).toBeCloseTo(m.macd - m.signal, 10);
    const flat = macd(Array(80).fill(50));
    expect(flat).toEqual({ macd: 0, signal: 0, hist: 0 });
  });
  test("bbands", () => {
    const b = bbands([1, 2, 3, 4, 5], 5, 2);
    expect(b.middle).toBe(3);
    expect(b.upper - b.middle).toBeCloseTo(2 * Math.sqrt(2), 10);
    expect(b.pctb).toBeCloseTo((5 - b.lower) / (b.upper - b.lower), 10);
    expect(bbands([7, 7, 7], 3).pctb).toBe(0.5);
  });
  test("atr uses the true range (gaps count)", () => {
    const c = (o: number, h: number, l: number, cl: number): Candle => ({ t: 0, o, h, l, c: cl, v: 0 });
    expect(atr([c(10, 11, 9, 10), c(10, 12, 10, 11), c(14, 15, 14, 15)], 2)).toBeCloseTo((2 + 4) / 2, 10); // second bar gapped up from 11 to 15
  });
});

describe("detail: what a reading was made of (docs/WIDGETS.md part D)", () => {
  const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
  test("fear and greed carries the recorded label", async () => {
    const want = JSON.parse(fx("fear-greed.json")).data[0].value_classification;
    const r = await readSignal(sig("fear_greed", {}), { deps: fakeDeps() });
    expect(r.ok && r.detail).toEqual({ label: want });
  });
  test("forecast and polymarket name the question and link the market", async () => {
    const r = await readSignal(sig("forecast", { question: "example question" }), { deps: fakeDeps() });
    expect(r.ok && r.detail).toEqual({ question: "Example question three?", url: "https://polymarket.com/event/example-event-b" });
    const d = fakeDeps();
    d.route("markets?slug=", JSON.stringify([{ question: "Will it happen?", slug: "will-it-happen", outcomePrices: "[\"0.4\", \"0.6\"]" }]));
    const p = await readSignal(sig("polymarket", { market: "will-it-happen" }), { deps: d });
    expect(p).toMatchObject({ ok: true, value: 40, detail: { question: "Will it happen?", url: "https://polymarket.com/market/will-it-happen" } });
  });
  test("news: the counted headlines, newest first, capped by config, headline + feed + link (plus id, source, match) only", async () => {
    const d = fakeDeps();
    const r = await readSignal(sig("news", { query: "bitcoin", windowMins: 1440 }), { deps: d });
    if (!r.ok) throw new Error(r.reason);
    const items = r.detail!.items!;
    expect(items.length).toBe(Math.min(5, r.value));
    expect(items.length).toBeGreaterThan(0);
    for (const i of items) {
      expect(Object.keys(i).sort()).toEqual(["at", "by", "id", "match", "source", "title", "url"]);
      expect(i).toMatchObject({ source: "news", match: true });
      expect(i.at).toMatch(ISO);
      expect(i.url).toMatch(/^https?:\/\//);
      expect(i.title.toLowerCase() + " ").toBeTruthy();
      expect(["CoinDesk", "Cointelegraph", "Decrypt", "The Block", "CNBC Economy"]).toContain(i.by);
    }
    expect(items.map((i) => Date.parse(i.at))).toEqual(items.map((i) => Date.parse(i.at)).sort((a, b) => b - a));
    clearCache();
    d.cfgMap.detail_max_items = 2;
    const two = await readSignal(sig("news", { query: "bitcoin", windowMins: 1440 }), { deps: d });
    expect(two.ok && two.detail!.items).toHaveLength(2);
  });
  test("x_posts: text, @handle and the post's link", async () => {
    const d = fakeDeps();
    const r = await readSignal(sig("x_posts", { handle: "federalreserve", count: "window", windowMins: 7 * 24 * 60 }), { deps: d });
    if (!r.ok) throw new Error(r.reason);
    const items = r.detail!.items!;
    expect(items.length).toBe(Math.min(5, r.value));
    const rows = JSON.parse(fx("apify-x-posts.json")).map(toTweet).filter(Boolean);
    for (const i of items) {
      const t = rows.find((x: any) => x.text === i.title);
      expect(t).toBeTruthy();
      expect(i.by).toBe(`@${t.handle}`);
      expect(i.url).toBe(`https://x.com/${t.handle}/status/${t.id}`);
      expect(i.at).toBe(new Date(t.createdAt).toISOString());
    }
  });
  test("a reading with nothing behind it has no detail key", async () => {
    const r = await readSignal(sig("time", {}), { deps: fakeDeps() });
    expect(r.ok && "detail" in r).toBe(false);
  });
});
