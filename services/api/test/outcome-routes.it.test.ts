// The outcome routes (services/api/src/outcome-routes.ts) against the fake testnet exchange on 12243 (named with
// ?network=testnet: the default is mainnet since 2026-12-25), and the real mainnet info API. Read only.
// Run: TOME_DATABASE_URL=postgres:///tome_test pnpm --filter @tome/api test
import { test, expect, beforeAll, afterAll } from "vitest";
import { startFakeHl, type FakeHl } from "@tome/hl/fake";
import { outcomeRoutes } from "../src/outcome-routes.ts";

let fake: FakeHl;
beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
  fake = await startFakeHl({ port: 12243 });
  process.env.TOME_HL_API_URL = fake.url;
});
afterAll(async () => { delete process.env.TOME_HL_API_URL; await fake?.close(); });

async function call(path: string): Promise<{ code: number; body: any }> {
  let out = { code: 0, body: null as any };
  const json = (_res: unknown, code: number, body: unknown) => { out = { code, body }; };
  const routes = outcomeRoutes(json as any);
  const pathname = path.split("?")[0]!;
  const hit = routes.find(([m, re]) => m === "GET" && re.test(pathname));
  if (!hit) return { code: 404, body: null };
  await hit[2]({ url: path } as any, {} as any, { userId: "u" }, pathname.match(hit[1])!);
  return out;
}

test("search and detail", async () => {
  const s = await call("/api/outcomes/search?q=btc&limit=5&network=testnet");
  expect(s.code).toBe(200);
  expect(s.body.markets.map((m: any) => m.id)).toEqual([9001]);
  expect(s.body.markets[0].sides[0]).toMatchObject({ market: "outcome:9001:yes", mid: 0.62 });
  const all = await call("/api/outcomes/search?network=testnet");
  expect(all.body.markets.length).toBe(2);
  const d = await call("/api/outcomes/9002?network=testnet");
  expect(d.code).toBe(200);
  expect(d.body).toMatchObject({ id: 9002, open: true, settled: null });
  expect(d.body.books.no.coin).toBe("#90021");
  const missing = await call("/api/outcomes/424242?network=testnet");
  expect(missing.code).toBe(400);
  expect(missing.body.error).toMatch(/no outcome market/);
  await expect(call("/api/outcomes/search?limit=0")).rejects.toThrow(); // a bad query is a validation error (the server answers 400)
});

test("network: mainnet by default (Live = mainnet) and it reads the REAL mainnet (read only); testnet when named; anything else is refused", async () => {
  const t = await call("/api/outcomes/search?q=btc&limit=5&network=testnet");
  expect(t.body.markets.map((m: any) => [m.id, m.network])).toEqual([[9001, "testnet"]]);
  await expect(call("/api/outcomes/search?q=btc&network=devnet")).rejects.toThrow();
  // TOME_HL_API_URL redirects only the testnet, so this is Hyperliquid mainnet's public info API
  const m = await call("/api/outcomes/search?q=BTC&limit=5");
  expect(m.code).toBe(200);
  expect(m.body.markets.length).toBeGreaterThan(0);
  for (const x of m.body.markets) {
    expect(x.network).toBe("mainnet");
    expect(typeof x.sides[0].mid === "number" || typeof x.sides[1].mid === "number").toBe(true);
  }
  const d = await call(`/api/outcomes/${m.body.markets[0].id}`);
  expect(d.code).toBe(200);
  expect(d.body).toMatchObject({ id: m.body.markets[0].id, network: "mainnet", open: true });
}, 60_000);

test("price history: real mainnet candles, oldest first, between 0 and 1; a bad range is refused", async () => {
  const s = await call("/api/outcomes/search?q=&limit=100&network=mainnet");
  const m = [...s.body.markets].sort((a: any, b: any) => (b.dayVolumeUsd ?? 0) - (a.dayVolumeUsd ?? 0))[0];
  const h = await call(`/api/outcomes/${m.id}/history?range=1W&network=mainnet`);
  expect(h.code).toBe(200);
  expect(h.body.range).toBe("1W");
  expect(h.body.points.length).toBeGreaterThan(0);
  for (const [t, p] of h.body.points) { expect(t).toBeGreaterThan(1.7e12); expect(p).toBeGreaterThanOrEqual(0); expect(p).toBeLessThanOrEqual(1); }
  const no = await call(`/api/outcomes/${m.id}/history?range=1W&side=no&network=mainnet`);
  expect(no.body.points.length).toBeGreaterThan(0);
  expect(no.body.points).not.toEqual(h.body.points);
  const t = h.body.points.map((p: number[]) => p[0]);
  expect(t).toEqual([...t].sort((a: number, b: number) => a - b));
  expect(await call(`/api/outcomes/${m.id}/history?range=5Y&network=mainnet`)).toMatchObject({ code: 400 });
}, 60_000);

test("the find_outcomes tool reads the real markets by default, most traded first, and names the network", async () => {
  const { runTool } = await import("../src/tools.ts");
  const out: any = await runTool("find_outcomes", {}, { userId: "u", chatId: "c" } as any);
  expect(out.isError).toBeFalsy();
  expect(out.result.network).toBe("mainnet");
  expect(out.card.data.network).toBe("mainnet");
  const v = out.card.data.markets.map((m: any) => m.dayVolumeUsd ?? 0);
  expect(v.length).toBeGreaterThan(0);
  expect(v).toEqual([...v].sort((a: number, b: number) => b - a));
  const t: any = await runTool("find_outcomes", { query: "btc", network: "testnet" }, { userId: "u", chatId: "c" } as any);
  expect(t.isError).toBe(true); // Live = mainnet: the chat no longer searches the testnet
}, 60_000);
