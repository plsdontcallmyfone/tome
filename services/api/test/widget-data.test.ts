// The data widgets (docs/WIDGETS.md "Data side") against recorded answers: no network, no database.
// Fixtures live with the signal readers' (services/signals/test/fixtures); config values are the migration's defaults.
import { beforeEach, describe, expect, test } from "vitest";
import { clearCache } from "@tome/signals";
import { fakeDeps, fx, type Fake } from "../../signals/test/helpers.ts";
import { dataToolDefs, dataWidgetRoutes, reduceHlLeaderboard, runDataTool, setWidgetDataDeps } from "../src/widget-data.ts";

const CFG: Record<string, unknown> = {
  http_timeout_ms: 8000, fear_greed_history_ttl_secs: 3600, news_limit: 8, news_max: 30, posts_limit: 5, posts_max: 20, posts_wait_ms: 60000,
  traders_top: 20, traders_ttl_secs: 600, hl_leaderboard_ttl_secs: 1800, hl_leaderboard_timeout_ms: 60000, trader_trades_limit: 20, trader_trades_ttl_secs: 60,
};
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const ctx = { userId: "u", chatId: "c" };
let d: Fake;
let cfg: Record<string, unknown>;

beforeEach(() => {
  clearCache();
  d = fakeDeps();
  cfg = { ...CFG };
  d.route("alternative.me/fng/?limit=30", fx("fear-greed-history.json"));
  d.route("data-api.polymarket.com/v2/leaderboard", fx("polymarket-leaderboard.json"));
  d.route("data-api.polymarket.com/v2/trades", fx("polymarket-trades.json"));
  d.route("stats-data.hyperliquid.xyz", fx("hyperliquid-leaderboard.sample.json"));
  setWidgetDataDeps({
    signals: d,
    cfg: async <T>(k: string) => { if (!(k in cfg)) throw new Error(`config key "widgets.${k}" is not set`); return cfg[k] as T; },
  });
});

const routes = dataWidgetRoutes((res: any, code, body) => { res.code = code; res.body = JSON.parse(JSON.stringify(body)); }, async () => ({}), () => {});
async function get(path: string): Promise<{ code: number; body: any }> {
  const url = new URL(path, "http://x");
  for (const [m, re, h] of routes) {
    const match = url.pathname.match(re);
    if (m !== "GET" || !match) continue;
    const res: any = {};
    await h({ url: path } as any, res, { userId: "u" }, match);
    return res;
  }
  throw new Error(`no route ${path}`);
}

test("the four tools are offered, described plainly, and other names are not ours", async () => {
  expect(dataToolDefs.map((t) => t.name)).toEqual(["fear_greed", "news", "posts", "top_traders"]);
  for (const t of dataToolDefs) { expect(t.description!.length).toBeGreaterThan(40); expect(t.description).not.toMatch(/[\u2013\u2014]/); }
  expect(await runDataTool("market_quote", {}, ctx)).toBeNull();
});

describe("fear and greed", () => {
  test("the tool returns the recorded value, label and day, and names the source", async () => {
    const rec = JSON.parse(fx("fear-greed.json")).data[0];
    const out = (await runDataTool("fear_greed", {}, ctx))!;
    const want = { value: Number(rec.value), label: rec.value_classification, at: new Date(Number(rec.timestamp) * 1000).toISOString(), source: "alternative.me" };
    expect(out.isError).toBeFalsy();
    expect(out.card).toEqual({ kind: "fear_greed", data: want });
    expect(out.result).toEqual(want);
  });
  test("the history route: points oldest first, latest is the newest, cached", async () => {
    const rec = JSON.parse(fx("fear-greed-history.json")).data;
    const r = await get("/api/market/fear-greed?range=1M");
    expect(r.code).toBe(200);
    expect(Object.keys(r.body).sort()).toEqual(["latest", "points", "range", "source"]);
    expect(r.body.range).toBe("1M");
    expect(r.body.source).toBe("alternative.me");
    expect(r.body.points).toHaveLength(rec.length);
    expect(r.body.points.map((p: number[]) => p[0])).toEqual([...r.body.points.map((p: number[]) => p[0])].sort((a, b) => a - b));
    expect(r.body.points.at(-1)).toEqual([Number(rec[0].timestamp) * 1000, Number(rec[0].value)]);
    expect(r.body.latest).toEqual({ value: Number(rec[0].value), label: rec[0].value_classification, at: new Date(Number(rec[0].timestamp) * 1000).toISOString() });
    await get("/api/market/fear-greed?range=1M");
    expect(d.calls.filter((c) => c.url.includes("alternative.me"))).toHaveLength(1);
    expect(d.calls[0]!.url).toMatch(/limit=30$/);
  });
  test("a bad range is refused; a source that fails is a plain error, never a number", async () => {
    expect(await get("/api/market/fear-greed?range=5Y")).toMatchObject({ code: 400, body: { error: expect.any(String) } });
    d.route("alternative.me", "down", 503);
    expect(await get("/api/market/fear-greed?range=ALL")).toEqual({ code: 502, body: { error: "alternative.me answered 503" } });
    const out = (await runDataTool("fear_greed", {}, ctx))!;
    expect(out).toEqual({ result: { error: "alternative.me answered 503" }, isError: true });
    d.route("alternative.me", JSON.stringify({ data: [{ value: "n/a" }] }));
    clearCache();
    expect((await runDataTool("fear_greed", {}, ctx))!.isError).toBe(true);
  });
});

describe("news", () => {
  test("latest headlines: newest first, default count from config, headline + feed + link only", async () => {
    const out = (await runDataTool("news", {}, ctx))!;
    const data = out.card!.data as any;
    expect(out.card!.kind).toBe("news");
    expect(data.query).toBeNull();
    expect(data.items).toHaveLength(8);
    for (const i of data.items) {
      expect(Object.keys(i).sort()).toEqual(["at", "by", "id", "source", "title", "url"]);
      expect(i.at).toMatch(ISO);
    }
    const t = data.items.map((i: any) => Date.parse(i.at));
    expect(t).toEqual([...t].sort((a, b) => b - a));
    expect(JSON.stringify(out.result)).not.toMatch(/summary/);
  });
  test("a query filters, the limit is capped by config", async () => {
    const out = (await runDataTool("news", { query: "bitcoin", limit: 3 }, ctx))!;
    const data = out.card!.data as any;
    expect(data.query).toBe("bitcoin");
    expect(data.items).toHaveLength(3);
    cfg.news_max = 2;
    expect(((await runDataTool("news", { limit: 500 }, ctx))!.card!.data as any).items).toHaveLength(2);
    expect(((await runDataTool("news", { query: "zzzznotaword" }, ctx))!.card!.data as any).items).toEqual([]);
  });
  test("no feed answering is a plain error", async () => {
    for (const h of ["coindesk.com", "cointelegraph.com", "decrypt.co", "theblock.co", "cnbc.com"]) d.route(h, "no", 500);
    const out = (await runDataTool("news", {}, ctx))!;
    expect(out.isError).toBe(true);
    expect((out.result as any).error).toMatch(/no news feed answered/);
    expect(out.card).toBeUndefined();
  });
});

describe("posts", () => {
  test("an account's latest posts with links", async () => {
    const out = (await runDataTool("posts", { handle: "@federalreserve", limit: 3 }, ctx))!;
    const data = out.card!.data as any;
    expect(out.card!.kind).toBe("posts");
    expect(data.handle).toBe("federalreserve");
    expect(data.error).toBeUndefined();
    expect(data.items).toHaveLength(3);
    for (const i of data.items) {
      expect(i.by.toLowerCase()).toBe("@federalreserve");
      expect(i.url).toMatch(/^https:\/\/x\.com\/[A-Za-z0-9_]+\/status\/\d+$/);
      expect(i.at).toMatch(ISO);
    }
    expect(d.spent.apify_x).toBeGreaterThan(0);
  });
  test("a missing token, a used-up budget and a bad handle say so on the card", async () => {
    d.secret = async () => null;
    const out = (await runDataTool("posts", { handle: "federalreserve" }, ctx))!;
    expect(out.isError).toBe(true);
    expect(out.card).toEqual({ kind: "posts", data: { handle: "federalreserve", items: [], error: "X posts are not set up: no Apify token on this server" } });
    expect(d.calls).toHaveLength(0);
    d.secret = async () => "test-token";
    d.spent.apify_x = 2;
    clearCache();
    expect(((await runDataTool("posts", { handle: "federalreserve" }, ctx))!.card!.data as any).error).toMatch(/budget is used up/);
    expect(((await runDataTool("posts", { handle: "not a handle" }, ctx))!.card!.data as any).error).toMatch(/not an X handle/);
    expect(d.calls).toHaveLength(0);
  });
});

describe("top traders", () => {
  test("polymarket: the recorded leaderboard, ranked by profit; an unset name is null", async () => {
    const rec = JSON.parse(fx("polymarket-leaderboard.json")).data;
    const out = (await runDataTool("top_traders", { venue: "polymarket", period: "week" }, ctx))!;
    const data = out.card!.data as any;
    expect(out.card!.kind).toBe("traders");
    expect(data).toMatchObject({ venue: "polymarket", period: "week", source: "polymarket data api" });
    expect(data.rows).toHaveLength(rec.length);
    expect(data.rows[0]).toEqual({ rank: 1, name: null, address: rec[0].user_id, pnlUsd: rec[0].pnl, volumeUsd: rec[0].volume });
    expect(data.rows[1]).toEqual({ rank: 2, name: rec[1].user_name, address: rec[1].user_id, pnlUsd: rec[1].pnl, volumeUsd: rec[1].volume });
    expect(d.calls[0]!.url).toBe("https://data-api.polymarket.com/v2/leaderboard?time_period=week&sort_by=PNL&limit=20");
  });
  test("hyperliquid: reduced on the server to the top rows per period, one download for every period", async () => {
    const all = JSON.parse(fx("hyperliquid-leaderboard.sample.json")).leaderboardRows;
    cfg.traders_top = 5;
    for (const [period, win] of [["day", "day"], ["week", "week"], ["month", "month"], ["all", "allTime"]] as const) {
      const out = (await runDataTool("top_traders", { venue: "hyperliquid", period }, ctx))!;
      const rows = (out.card!.data as any).rows;
      const pnl = (r: any) => Number(r.windowPerformances.find((w: any) => w[0] === win)[1].pnl);
      const want = [...all].sort((a, b) => pnl(b) - pnl(a)).slice(0, 5);
      expect(rows.map((r: any) => r.address)).toEqual(want.map((r) => r.ethAddress));
      expect(rows.map((r: any) => r.rank)).toEqual([1, 2, 3, 4, 5]);
      expect(rows[0]).toEqual({ rank: 1, name: want[0].displayName ?? null, address: want[0].ethAddress, pnlUsd: pnl(want[0]), volumeUsd: Number(want[0].windowPerformances.find((w: any) => w[0] === win)[1].vlm) });
      expect((out.card!.data as any).source).toBe("hyperliquid leaderboard");
    }
    expect(d.calls.filter((c) => c.url.includes("hyperliquid"))).toHaveLength(1);
    // the card never carries the file: five rows, five fields each
    expect(JSON.stringify((await runDataTool("top_traders", { venue: "hyperliquid", period: "day" }, ctx))!.card).length).toBeLessThan(2000);
  });
  test("an unreadable profit drops the row, an unreadable volume is null", () => {
    const per = reduceHlLeaderboard({ leaderboardRows: [
      { ethAddress: "0x1", displayName: "", windowPerformances: [["day", { pnl: "5", vlm: "oops" }], ["week", { pnl: "x", vlm: "1" }]] },
      { ethAddress: "0x2", displayName: "ann", windowPerformances: [["day", { pnl: "9", vlm: "2" }]] },
    ] }, 20);
    expect(per.day).toEqual([{ rank: 1, name: "ann", address: "0x2", pnlUsd: 9, volumeUsd: 2 }, { rank: 2, name: null, address: "0x1", pnlUsd: 5, volumeUsd: null }]);
    expect(per.week).toEqual([]);
    expect(() => reduceHlLeaderboard({}, 20)).toThrow(/no leaderboard/);
  });
  test("bad input and a source that is down are plain errors", async () => {
    expect((await runDataTool("top_traders", { venue: "binance", period: "day" }, ctx))!.isError).toBe(true);
    d.route("data-api.polymarket.com", "gone", 410);
    expect(await runDataTool("top_traders", { venue: "polymarket", period: "day" }, ctx)).toEqual({ result: { error: "Polymarket answered 410" }, isError: true });
    d.fetch = (async () => { const e = new Error("x"); e.name = "TimeoutError"; throw e; }) as any;
    expect(await runDataTool("top_traders", { venue: "hyperliquid", period: "day" }, ctx)).toEqual({ result: { error: "Hyperliquid did not answer in time" }, isError: true });
  });
});

describe("a trader's trades", () => {
  const A = "0xa2cced8bfae7d645f7f437fb76becf2fcbb70cbc";
  test("polymarket trades: dollars are shares times price, with a link to the market", async () => {
    const rec = JSON.parse(fx("polymarket-trades.json")).data;
    const r = await get(`/api/traders/trades?venue=polymarket&address=${A}`);
    expect(r.code).toBe(200);
    expect(r.body.rows).toHaveLength(rec.length);
    expect(r.body.rows[0]).toEqual({
      side: rec[0].side, outcome: rec[0].outcome, title: rec[0].title, sizeUsd: rec[0].size * rec[0].price, price: rec[0].price,
      at: new Date(rec[0].timestamp * 1000).toISOString(), url: `https://polymarket.com/event/${rec[0].event_slug}`,
    });
    expect(d.calls[0]!.url).toBe(`https://data-api.polymarket.com/v2/trades?user=${A}&limit=20`);
  });
  test("other venues, bad addresses and a source that is down", async () => {
    expect((await get(`/api/traders/trades?venue=hyperliquid&address=${A}`)).code).toBe(400);
    expect((await get("/api/traders/trades?venue=polymarket&address=0x12")).code).toBe(400);
    expect((await get("/api/traders/trades?venue=polymarket&address=" + encodeURIComponent(`${A}&limit=9999`))).code).toBe(400);
    expect(d.calls).toHaveLength(0);
    d.route("data-api.polymarket.com", "no", 500);
    expect(await get(`/api/traders/trades?venue=polymarket&address=${A}`)).toEqual({ code: 502, body: { error: "Polymarket answered 500" } });
  });
});
