// Integration: real Postgres (tome_test), real Hyperliquid MAINNET account data read-only (public, by
// address; nothing is placed), and the testnet master. Run:
//   TOME_DATABASE_URL=postgres:///tome_test pnpm --filter @tome/coach-service test
import { test, expect, beforeAll, afterAll } from "vitest";
import { execSync } from "node:child_process";
import { q, one, db } from "@tome/db";
import { InfoClient } from "@tome/hl";
import { roundtrips } from "@tome/coach";
import { linkAddress, syncLinked, storedFills, flagsFor, myTrading, checkOrderFor, setRules, getRules, deleteCoachData, startSession, heartbeat, dueAddresses } from "../src/index.ts";

const TESTNET_MASTER = "0x408430d0a5ef8b117407f561f3905f47e0b492f7";
let user = "", busy = "", linkedId = "";

beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
  execSync("node --experimental-strip-types ../../packages/db/src/migrate.ts", { env: process.env, stdio: "ignore" });
  user = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`co${Date.now()}`]))!.id;
  // a public mainnet account with more than one page (2000) of fills: pick one from the latest ETH trades
  const info = InfoClient.forNetwork("mainnet");
  const trades = await info.post({ type: "recentTrades", coin: "ETH" });
  const users = [...new Set((trades as { users: string[] }[]).flatMap((t) => t.users))];
  for (const u of users) {
    // userFills is the latest 2000: if even the oldest of them is under a day old, the 2-day window holds more than a page
    const f: { time: number }[] = await info.userFills(u);
    if (f.length >= 2000 && Math.min(...f.map((x) => x.time)) > Date.now() - 86_400_000) { busy = u; break; }
  }
  if (!busy) throw new Error("no busy mainnet address found among recent ETH traders; rerun");
}, 120_000);
afterAll(async () => { await db().end(); });

test("ingests a busy mainnet account past the 2000-fill page, round trips match the venue's pnl", async () => {
  linkedId = (await linkAddress(user, busy, { network: "mainnet" }))!.id;
  // a short window keeps the test quick while still needing more than one page
  await q("update config set value = '2' where key = 'coach.backfill_days'");
  try {
    const r = await syncLinked(linkedId);
    expect(r.fills).toBeGreaterThan(2000);
    expect(r.trips).toBeGreaterThan(0);
    const fills = await storedFills({ venue: "hyperliquid", network: "mainnet", address: busy });
    const tids = new Set(fills.map((f) => f.tid));
    expect(tids.size).toBe(fills.length); // no duplicates across page edges
    // every closed trip that started inside the window: our average-cost pnl equals the venue's closedPnl.
    // HL rounds its average entry price to 5 significant figures (e.g. 86.58552 is booked as 86.5855) and
    // re-rounds after every add, so a trip may differ by that rounding: at most 5e-5 of what it closed.
    // On real fills (2026-11-09) the worst trip was 1.8e-5, on a 68-fill trip with 49 adds.
    const trips = roundtrips(fills).filter((t) => t.closedAt !== null && !t.partial);
    expect(trips.length).toBeGreaterThan(0);
    for (const t of trips) {
      const closedNotional = (t.exitPx ?? 0) * t.maxSize * Math.max(1, t.adds + 1);
      expect(Math.abs(t.pnl - t.hlClosedPnl)).toBeLessThanOrEqual(Math.max(0.01, closedNotional * 5e-5));
    }
    // detectors ran and stored what they found, each with a line and its evidence
    const stored = await flagsFor(user, { limit: 500 });
    const total = Number((await one<{ n: string }>("select count(*) as n from coach_flags where user_id = $1", [user]))!.n);
    expect(total).toBe(r.flags);
    expect(stored.length).toBe(Math.min(total, 500));
    for (const f of stored) {
      expect(f.line.length).toBeGreaterThan(10);
      expect(f.line).not.toMatch(/[—–]/);
    }
    // a second sync adds nothing twice
    const again = await syncLinked(linkedId);
    expect(again.newFlags.filter((f) => !stored.some((s: any) => s.key === f.key)).length).toBe(again.newFlags.length);
    const n = await one<{ n: string }>("select count(*) as n from coach_flags where user_id = $1", [user]);
    expect(Number(n!.n)).toBe(total + again.newFlags.length);
    const byKind = await q<{ kind: string; n: string }>("select kind, count(*) as n from coach_flags where user_id = $1 group by kind order by 2 desc", [user]);
    console.log(`[coach it] ${r.fills} fills, ${r.trips} trips, flags by kind: ${byKind.map((k) => `${k.kind} ${k.n}`).join(", ")}`);
  } finally {
    await q("update config set value = '30' where key = 'coach.backfill_days'");
  }
});

test("the testnet master syncs without error even with no fills", async () => {
  const t = (await linkAddress(user, TESTNET_MASTER, { network: "testnet" }))!.id;
  const r = await syncLinked(t);
  expect(r.fills).toBeGreaterThanOrEqual(0);
  const row = await one<{ last_error: string | null; synced_at: Date | null }>("select last_error, synced_at from linked_addresses where id = $1", [t]);
  expect(row!.last_error).toBeNull();
  expect(row!.synced_at).not.toBeNull();
});

test("rules, pre-trade check, profile and watch cadence", async () => {
  await setRules(user, { maxLeverage: 3, allowedMarkets: ["BTC"] });
  expect(await getRules(user)).toEqual({ maxLeverage: 3, allowedMarkets: ["BTC"] });
  await expect(setRules(user, { maxLeverage: -2 })).rejects.toThrow();
  const c = await checkOrderFor(user, { coin: "ETH", side: "long", notionalUsd: 100, leverage: 10, entryPx: 2000, stopPx: 1990 }, linkedId);
  expect(c.ok).toBe(false);
  expect(c.checks.filter((x) => !x.ok).map((x) => x.rule)).toEqual(expect.arrayContaining(["maxLeverage", "allowedMarkets"]));
  expect(c.account!.equity).toBeGreaterThanOrEqual(0);
  const m = await myTrading(user, { days: 3 });
  expect(m.addresses).toBe(2);
  expect(m.profile.trips).toBeGreaterThan(0);
  // a live watch session makes the address due at the faster cadence
  await q("update linked_addresses set synced_at = now() - interval '20 seconds' where user_id = $1", [user]);
  expect((await dueAddresses()).some((id) => id === linkedId)).toBe(false);
  const s = (await startSession(user, "https://app.hyperliquid.xyz"))!.id;
  await heartbeat(user, s);
  expect((await dueAddresses()).some((id) => id === linkedId)).toBe(true);
});

test("delete removes every coach row for the user", async () => {
  await deleteCoachData(user);
  for (const t of ["coach_flags", "coach_sessions", "round_trips", "user_rules", "linked_addresses"]) {
    const n = await one<{ n: string }>(`select count(*) as n from ${t} where user_id = $1`, [user]);
    expect(Number(n!.n)).toBe(0);
  }
  const f = await one<{ n: string }>("select count(*) as n from venue_fills where address = $1", [busy]);
  expect(Number(f!.n)).toBe(0);
});
