// Read-only check against the REAL Hyperliquid MAINNET info API: no orders, no keys, nothing signed.
// findOutcomes(..., { network: "mainnet" }) must return current mainnet prediction markets with prices.
// Run: TOME_DATABASE_URL=postgres:///tome_test npx vitest run test/hl-outcomes-mainnet-read.it.test.ts
import { test, expect, beforeAll } from "vitest";
import { findOutcomes, outcomeDetail } from "../src/index.ts";

beforeAll(() => {
  if (!process.env.TOME_DATABASE_URL?.endsWith("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
});

test("real mainnet: current BTC outcome markets with prices, none past their end", async () => {
  const now = Date.now();
  const btc = await findOutcomes("BTC", { network: "mainnet", limit: 100 });
  expect(btc.length).toBeGreaterThan(0);
  for (const c of btc) {
    expect(c.network).toBe("mainnet");
    if (c.expiry) expect(Date.parse(c.expiry)).toBeGreaterThan(now);
    expect(c.sides.some((s) => s.mid !== null && s.mid > 0 && s.mid < 1)).toBe(true);
    expect(c.sides[0]!.assetId).toBe(100_000_000 + 10 * c.id);
  }
  const d = await outcomeDetail(btc[0]!.id, { network: "mainnet" });
  expect(d.network).toBe("mainnet");
  expect(d.open).toBe(true);
  expect(d.books.yes.coin).toBe(`#${10 * btc[0]!.id}`);
}, 60_000);
