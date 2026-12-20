// The Jupiter read routes (services/api/src/jupiter-routes.ts), called straight through their handlers against
// tome_test and the real keyless Jupiter API. Read only: nothing is prepared or sent.
// Run: TOME_DATABASE_URL=postgres:///tome_test npx vitest run test/jupiter-routes.it.test.ts
import { test, expect, beforeAll, afterAll } from "vitest";
import type http from "node:http";
import { one } from "@tome/db";
import { jupiterRoutes } from "../src/jupiter-routes.ts";

const TSLAX = "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB";
let userId = "";
async function call(method: string, url: string): Promise<{ code: number; body: any }> {
  let out = { code: 0, body: null as any };
  const json = (_res: http.ServerResponse, code: number, body: unknown) => { out = { code, body }; };
  const path = url.split("?")[0]!;
  const r = jupiterRoutes(json).find(([m, re]) => m === method && re.test(path));
  if (!r) throw new Error(`no route ${method} ${path}`);
  await r[2]({ url } as http.IncomingMessage, {} as http.ServerResponse, { userId }, path.match(r[1])!);
  return out;
}

beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.endsWith("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
  userId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`jr${Date.now()}`]))!.id;
  // real money is off by default (migration 0031): on in tome_test for this file only, off again after
  await one("update config set value = 'true'::jsonb where key = 'sol.mainnet_enabled' returning key");
});
afterAll(async () => {
  await one("update config set value = 'false'::jsonb where key = 'sol.mainnet_enabled' returning key");
});

test("caps: the switch and the caps from config, nothing used yet", async () => {
  const r = await call("GET", "/api/jupiter/caps");
  expect(r).toEqual({ code: 200, body: { enabled: true, maxTradeUsd: 5, maxDailyUsd: 20, spentTodayUsd: 0 } });
});

test("safety: a tokenized stock passes every check; a bad mint is a 400 with a reason", async () => {
  const r = await call("GET", `/api/jupiter/safety?mint=${TSLAX}`);
  expect(r.code).toBe(200);
  expect(r.body).toMatchObject({ mint: TSLAX, symbol: "TSLAx", stock: true, ok: true, refusal: null });
  const bad = await call("GET", "/api/jupiter/safety?mint=not-a-mint");
  expect(bad.code).toBe(400);
  expect(bad.body.error).toMatch(/Solana token address/);
}, 60_000);

test("tokens: a symbol search returns verified tokens only", async () => {
  const r = await call("GET", "/api/jupiter/tokens?q=TSLAx");
  expect(r.code).toBe(200);
  expect(r.body.tokens.length).toBeGreaterThan(0);
  expect(r.body.tokens.every((t: any) => t.verified === true)).toBe(true);
  expect(r.body.tokens[0]).toMatchObject({ mint: TSLAX, stock: true });
}, 60_000);

test("quote: a $2 SOL buy of TSLAx, without Jupiter's raw instructions", async () => {
  const r = await call("GET", `/api/jupiter/quote?mint=${TSLAX}&usd=2`);
  expect(r.code).toBe(200);
  expect(r.body).toMatchObject({ side: "buy", mint: TSLAX, payMint: "So11111111111111111111111111111111111111112", usd: 2, network: "mainnet" });
  expect(r.body.build).toBeUndefined();
  expect(r.body.tokens).toBeGreaterThan(0);
  expect(r.body.routePx / r.body.spotPx).toBeGreaterThan(0.95);
  expect(r.body.routePx / r.body.spotPx).toBeLessThan(1.05);
}, 60_000);
