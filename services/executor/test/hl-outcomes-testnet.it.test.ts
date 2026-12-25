// Read-only check against the REAL Hyperliquid testnet info API: no orders, no keys. findOutcomes must
// return current, unexpired prediction markets with prices (testnet keeps many stale ones past expiry).
// Run: TOME_DATABASE_URL=postgres:///tome_test pnpm --filter @tome/executor test
import { test, expect, beforeAll } from "vitest";
import { findOutcomes, outcomeDetail } from "../src/index.ts";

beforeAll(() => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
  delete process.env.TOME_HL_API_URL; // this file reads the real testnet
});

test("real testnet: current outcome markets with prices, none past their end", async () => {
  const now = Date.now();
  const all = await findOutcomes("", { limit: 100, network: "testnet" });
  expect(all.length).toBeGreaterThan(0);
  for (const c of all) {
    expect(c.network).toBe("testnet");
    if (c.expiry) expect(Date.parse(c.expiry)).toBeGreaterThan(now);
    else expect(c.dayVolumeUsd ?? 0).toBeGreaterThan(0);
    expect(c.sides.some((s) => s.mid !== null && s.mid > 0 && s.mid < 1)).toBe(true);
    expect(c.question.length).toBeGreaterThan(3);
    expect(c.sides[0]!.assetId).toBe(100_000_000 + 10 * c.id);
  }
  // recurring daily price markets are listed continuously on testnet
  const btc = await findOutcomes("btc", { network: "testnet" });
  expect(btc.length).toBeGreaterThan(0);
  const d = await outcomeDetail(all[0]!.id, { network: "testnet" });
  expect(d.open).toBe(true);
  expect(d.books.yes.coin).toBe(`#${10 * all[0]!.id}`);
}, 60_000);
