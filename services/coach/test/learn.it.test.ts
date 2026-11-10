// Integration for coach C2 + C5 on tome_test: rules proposed and confirmed, proof of address with a real
// signature, outcomes of closed trips from live candles, the trader rating and its cursor, links from
// real trades to ideas, the habit model behind its gate, trade fingerprints in one devnet memo, research
// with its cache and budget, and delete-all. Trips here are test-only rows; nothing in a UI reads them.
//   TOME_DATABASE_URL=postgres:///tome_test pnpm --filter @tome/coach-service test
import { test, expect, beforeAll, afterAll, describe } from "vitest";
import { secp256k1 } from "@noble/curves/secp256k1";
import { keccak_256 } from "@noble/hashes/sha3";
import { q, one, db } from "@tome/db";
import { commitTradeBatch, realTradeRows } from "@tome/ideas";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { acceptConsent, withdrawConsent, activeTerms, anonId } from "@tome/receipts";
import {
  linkAddress, listAddresses, getRules, deleteCoachData, setTeachOptIn, recordEvent, coachEvents, dataSummary,
  proposeRules, confirmRules, dismissRules, seedRulesFromStrategies, ruleDefaults,
  proveAddressStart, proveAddressFinish, recoverPersonalSign,
  computeOutcomes, rateTraders, saveProfiles, linkTrades, fingerprintTrades, receiptTrades, refitHabits, habitCosts, habitRows, traderRating, buildProfile,
  tripOutcome, rateGames, benchFor, researchTicker, coachExtraRoutes,
} from "../src/index.ts";

// the well-known public test key (account 0 of "test test ... junk"); it never holds funds
const KEY = "ac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const ADDR = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266";
function personalSign(message: string, keyHex = KEY): string {
  const m = Buffer.from(message, "utf8");
  const digest = keccak_256(Buffer.concat([Buffer.from(`\x19Ethereum Signed Message:\n${m.length}`), m]));
  const s = secp256k1.sign(digest, keyHex);
  return "0x" + s.toCompactHex() + (27 + s.recovery).toString(16);
}

// receipts use a throwaway id secret in tests, never the real one in ~/.config/tome
process.env.TOME_RECEIPT_SECRET_FILE ??= path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tome-receipts-")), "receipt-secret");

const DAY = 86_400_000;
let user = "", other = "", linkedId = "";
const saved: Record<string, string> = {};
async function setConfig(key: string, value: string) {
  if (!(key in saved)) saved[key] = JSON.stringify((await one<{ value: unknown }>("select value from config where key = $1", [key]))!.value);
  await q("update config set value = $2 where key = $1", [key, value]);
}

beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.endsWith("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
  // ideas left by earlier runs of this file would link to this run's trades (tome_test only)
  await q("delete from ideas where title = 'coach link test'");
  const tag = Date.now();
  user = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`cl${tag}`]))!.id;
  other = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`co${tag}x`]))!.id;
});
afterAll(async () => {
  for (const [k, v] of Object.entries(saved)) await q("update config set value = $2 where key = $1", [k, v]);
  await q("delete from model_weights where kind = 'habit'");
  await db().end();
});

describe("pure", () => {
  test("personal_sign recovery returns the known address of the known key", () => {
    const msg = "tome: prove this trading account is yours\nNonce: 1";
    expect(recoverPersonalSign(msg, personalSign(msg))).toBe(ADDR);
    expect(recoverPersonalSign(msg + " ", personalSign(msg))).not.toBe(ADDR);
    expect(() => recoverPersonalSign(msg, "0x1234")).toThrow(/65-byte/);
  });

  test("a closed trip is scored on excess return over its benchmark, in risk units", () => {
    const t: any = { key: "ETH:1", coin: "ETH", side: "long", openedAt: 0, closedAt: DAY, entryPx: 100, exitPx: 104, maxSize: 10, pnl: 40, fees: 0, partial: false };
    const flat = tripOutcome(t, 4, 4)!;          // made 4% while BTC made 4%: matched the market
    expect(flat.retPct).toBeCloseTo(4);
    expect(flat.excessPct).toBeCloseTo(0);
    expect(flat.p).toBeCloseTo(50);
    expect(tripOutcome(t, 4, 0)!.p).toBeGreaterThan(70);
    expect(tripOutcome({ ...t, side: "short", pnl: -40 }, 4, 4)!.excessPct).toBeCloseTo(0);   // short lost 4% as the market rose 4%
    expect(tripOutcome({ ...t, closedAt: null }, 4, 0)).toBeNull();
    expect(tripOutcome({ ...t, partial: true }, 4, 0)).toBeNull();
    expect([benchFor("ETH"), benchFor("BTC"), benchFor("xyz:NVDA"), benchFor("xyz:SP500")]).toEqual(["BTC", null, "xyz:SP500", null]);
  });

  test("rating: good outcomes raise it and shrink its uncertainty; no games change nothing", () => {
    const start = { mu: 1500, phi: 350, sigma: 0.06 };
    expect(rateGames(start, [])).toEqual(start);
    const up = rateGames(start, [80, 75, 90, 70, 85]);
    expect(up.mu).toBeGreaterThan(1500);
    expect(up.phi).toBeLessThan(350);
    expect(rateGames(start, [20, 25, 10]).mu).toBeLessThan(1500);
  });

  test("the route module exposes the documented routes", () => {
    const paths = coachExtraRoutes(() => {}, async () => ({})).map(([m, re]) => `${m} ${re.source}`);
    expect(paths).toHaveLength(9);
    expect(paths.some((p) => p.includes("prove") && p.includes("finish"))).toBe(true);
  });
});

test("rules: a proposal saves nothing until confirmed; dismissed ones cannot be confirmed; seeding never overwrites", async () => {
  const p = await proposeRules(user, { rules: { maxLeverage: 5, maxRiskPctAtStop: 1 }, note: "keep it small" });
  expect(p.changes.map((c) => c.rule)).toEqual(["maxLeverage", "maxRiskPctAtStop"]);
  expect(p.changes[0]).toMatchObject({ label: "Highest leverage", unit: "x", from: null, to: 5 });
  expect(await getRules(user)).toEqual({});
  const c = await confirmRules(user, p.proposalId!);
  expect(c.rules).toEqual({ maxLeverage: 5, maxRiskPctAtStop: 1 });
  await expect(confirmRules(user, p.proposalId!)).rejects.toThrow(/already confirmed/);
  await expect(confirmRules(other, p.proposalId!)).rejects.toThrow(/no such proposal/);
  const p2 = await proposeRules(user, { rules: { maxLeverage: null, coolOffMinutes: 90 } });
  await dismissRules(user, p2.proposalId!);
  await expect(confirmRules(user, p2.proposalId!)).rejects.toThrow(/already dismissed/);
  expect(await getRules(user)).toEqual({ maxLeverage: 5, maxRiskPctAtStop: 1 });
  expect((await proposeRules(user, { rules: { maxLeverage: 5 } })).proposalId).toBeNull();
  await expect(proposeRules(user, { rules: { maxLeverage: -2 } })).rejects.toThrow();
  expect((await seedRulesFromStrategies(user)).seeded).toBe(false);          // has rules already
  // a user with strategy limits and no rules gets the tightest of them
  for (const lim of [{ maxLeverage: 5, dailyLossUsd: 40 }, { maxLeverage: 3 }]) {
    await q("insert into strategies (user_id, draft, mode, status) values ($1,$2,'practice','stopped')", [other, JSON.stringify({ name: "t", limits: lim })]);
  }
  const s = await seedRulesFromStrategies(other);
  expect(s).toMatchObject({ seeded: true, rules: { maxLeverage: 3, dailyLossLimitUsd: 40 }, from: 2 });
  expect((await one<{ source: string }>("select source from user_rules where user_id = $1", [other]))!.source).toBe("seeded");
  expect((await ruleDefaults()).maxLeverage).toBeGreaterThan(0);
});

test("proof of address: the right key proves it once; a wrong key or a replay is refused", async () => {
  linkedId = (await linkAddress(user, ADDR, { network: "mainnet" }))!.id;
  expect((await listAddresses(user) as any[])[0].proven).toBe(false);
  const start = await proveAddressStart(user, ADDR);
  expect(start.message).toContain(ADDR);
  const wrongKey = "59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
  await expect(proveAddressFinish(user, ADDR, personalSign(start.message, wrongKey))).rejects.toThrow(/different address/);
  await expect(proveAddressFinish(other, ADDR, personalSign(start.message))).rejects.toThrow(/no proof was started/);
  const sig = personalSign(start.message);
  expect(await proveAddressFinish(user, ADDR, sig)).toMatchObject({ proven: true, address: ADDR, linked: 1 });
  await expect(proveAddressFinish(user, ADDR, sig)).rejects.toThrow(/no proof was started/);
  expect((await listAddresses(user) as any[])[0].proven).toBe(true);
});

async function addTrip(lid: string, uid: string, o: { key: string; coin: string; side: "long" | "short"; openedAgoH: number; holdH: number; entry: number; retPct: number; size?: number }) {
  const size = o.size ?? 1, opened = Date.now() - o.openedAgoH * 3_600_000, closed = opened + o.holdH * 3_600_000;
  const pnl = (o.retPct / 100) * o.entry * size, exit = o.entry * (1 + (o.side === "long" ? o.retPct : -o.retPct) / 100);
  await q(
    `insert into round_trips (linked_id, key, user_id, coin, side, opened_at, closed_at, entry_px, exit_px, max_size, open_notional, pnl, hl_closed_pnl, fees, data)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12,0,$13)`,
    [lid, o.key, uid, o.coin, o.side, new Date(opened), new Date(closed), o.entry, exit, size, o.entry * size, pnl, JSON.stringify({ size: 0 })]);
}

test("outcomes from live candles, then the rating moves once and its cursor holds", async () => {
  await addTrip(linkedId, user, { key: "ETH:101", coin: "ETH", side: "long", openedAgoH: 72, holdH: 24, entry: 3000, retPct: 6 });
  await addTrip(linkedId, user, { key: "BTC:102", coin: "BTC", side: "short", openedAgoH: 60, holdH: 6, entry: 70000, retPct: -3 });
  await addTrip(linkedId, user, { key: "SOL:103", coin: "SOL", side: "long", openedAgoH: 30, holdH: 12, entry: 150, retPct: 4 });
  await computeOutcomes();
  const outs = await q<{ trip_key: string; p: string; bench_market: string; ret_pct: string; daily_vol_pct: string }>("select trip_key, p, bench_market, ret_pct, daily_vol_pct from trip_outcomes where user_id = $1 order by trip_key", [user]);
  expect(outs.map((o) => o.trip_key)).toEqual(["BTC:102", "ETH:101", "SOL:103"]);
  expect(outs.find((o) => o.trip_key === "BTC:102")).toMatchObject({ bench_market: "none" });
  expect(outs.find((o) => o.trip_key === "ETH:101")!.bench_market).toBe("BTC");
  for (const o of outs) { expect(+o.p).toBeGreaterThanOrEqual(0); expect(+o.p).toBeLessThanOrEqual(100); expect(+o.daily_vol_pct).toBeGreaterThan(0); }
  expect(+outs.find((o) => o.trip_key === "BTC:102")!.p).toBeLessThan(50);    // lost 3% with no benchmark
  expect(await computeOutcomes()).toBe(0);                                     // nothing is scored twice

  expect(await traderRating(user)).toBeNull();
  await rateTraders();
  const r1 = (await traderRating(user))!;
  expect(r1.trades).toBe(3);
  expect(r1.phi).toBeLessThan(350);
  await rateTraders();
  expect((await traderRating(user))!.trades).toBe(3);                          // cursor: no game is played twice
  // an unproven address never rates
  const l2 = (await linkAddress(other, "0x00000000000000000000000000000000000000aa", { network: "mainnet" }))!.id;
  await addTrip(l2, other, { key: "ETH:201", coin: "ETH", side: "long", openedAgoH: 40, holdH: 10, entry: 3000, retPct: 9 });
  await computeOutcomes();
  await rateTraders();
  expect(await traderRating(other)).toBeNull();
}, 120_000);

test("profile is saved with the user's own numbers", async () => {
  await saveProfiles();
  const p = (await one<{ stats: any; n: number }>("select stats, n from trader_profiles where user_id = $1", [user]))!;
  expect(p.n).toBe(3);
  expect(p.stats.wins).toBe(2);
  expect(p.stats.flagCosts.baselinePct).toBeCloseTo((6 - 3 + 4) / 3, 1);
  expect((await buildProfile(user)).trips).toBe(3);
});

test("real trades link to ideas posted before them; linked rows reach the scorer only for trusted, opted-in traders", async () => {
  const mk = async (author: string, vis: string, coin: string, dir: string, committedAgoH: number) => {
    const b = (await one<{ batch: string }>("insert into idea_commits (root, hashes, network, created_at) values ('test','[]','devnet', now() - make_interval(hours => $1::int)) returning batch", [committedAgoH]))!.batch;
    return (await one<{ id: string }>(
      `insert into ideas (author_id, visibility, body, content_hash, status, commit_batch, title, q_items) values ($1,$2,$3,$4,'scored',$5,'coach link test',$6) returning id`,
      [author, vis, JSON.stringify({ thesis: "t", mechanism: [{ cause: "a", effect: "b" }], catalysts: [], instruments: [{ venue: "hyperliquid", symbol: coin }], direction: dir, confidence: 0.6, confidenceStated: false, abstraction: "trade" }),
        `h${Date.now()}${Math.random()}`, b, JSON.stringify({ falsifiability: 3, causal_depth: 3, catalyst: 2, abstraction: 2, novelty: 2, consistency: 3, expression: 3 })]))!.id;
  };
  const own = await mk(user, "private", "ETH", "long", 100);            // before the ETH long (opened 72 h ago)
  const late = await mk(user, "private", "SOL", "long", 10);            // after the SOL long opened: no link
  const pub = await mk(other, "public", "SOL", "long", 50);             // someone else's public idea before the SOL long
  const priv = await mk(other, "private", "ETH", "long", 100);          // someone else's private idea: never
  await linkTrades();
  const links = await q<{ trip_key: string; idea_id: string; w: string; matched_by: string }>("select trip_key, idea_id, w, matched_by from trade_links where user_id = $1 order by trip_key", [user]);
  expect(links).toEqual([
    { trip_key: "ETH:101", idea_id: own, w: "1", matched_by: "own_idea" },
    { trip_key: "SOL:103", idea_id: pub, w: "0.25", matched_by: "public_idea" },
  ]);
  expect(links.some((l) => l.idea_id === late || l.idea_id === priv)).toBe(false);
  // not opted in: nothing reaches the idea scorer
  const mine = async () => (await realTradeRows()).length;
  const before = await mine();                                // not opted in: nothing of this user's is in
  await setTeachOptIn(user, true);
  // opted in, but a 3-trade record carries little trust: the rows count for a fraction of a row
  const early = (await realTradeRows()).slice(before);
  expect(early.reduce((a, r) => a + r.w!, 0)).toBeLessThan(0.1);
  await q("update trader_ratings set mu = 1700, phi = 50, n = 40 where user_id = $1", [user]);
  const rows = await realTradeRows();
  expect(rows.length).toBe(before + 2);
  expect(rows.map((r) => r.w)).toEqual(expect.arrayContaining([0.25, 1]));
});

test("habit model: refuses on thin data, goes live only through the gate, and costs are only stated when live", async () => {
  expect((await refitHabits()).accepted).toBe(false);
  const no = await habitCosts();
  expect(no.active).toBe(false);
  if (!no.active) { expect(no.note).toMatch(/Not enough data yet/); expect(no.reason).toMatch(/need \d+/); }
  // test-only outcomes on the proven, trusted, opted-in account: trades flagged "revenge" score worse
  for (let i = 0; i < 60; i++) {
    const key = `ETH:9${String(i).padStart(3, "0")}`, revenge = i % 2 === 0;
    await addTrip(linkedId, user, { key, coin: "ETH", side: "long", openedAgoH: 400 - i * 2, holdH: 1, entry: 3000, retPct: revenge ? -1 : 1 });
    await q("insert into trip_outcomes (linked_id, trip_key, user_id, coin, closed_at, ret_pct, excess_pct, bench_market, daily_vol_pct, p) values ($1,$2,$3,'ETH',now() - make_interval(hours => $4::int),0,0,'BTC',3,$5)",
      [linkedId, key, user, 400 - i * 2, revenge ? 30 + (i % 5) : 60 + (i % 7)]);
    if (revenge) await q("insert into coach_flags (user_id, linked_id, key, kind, severity, coin, trip_key, evidence, line) values ($1,$2,$3,'revenge','warn','ETH',$4,'{}','test')", [user, linkedId, `rev:${key}`, key]);
  }
  expect((await habitRows()).length).toBeGreaterThanOrEqual(60);
  await setConfig("coach.habit_min_rows", "40");
  const g = await refitHabits();
  expect(g.accepted).toBe(true);
  const yes = await habitCosts();
  expect(yes.active).toBe(true);
  if (yes.active) { expect(yes.costs.revenge).toBeLessThan(-10); expect(yes.costs.chasing).toBeCloseTo(0, 5); }
  expect((await refitHabits()).accepted).toBe(false);          // the live model is not replaced by an equal one
}, 60_000);

test("fingerprints of an opted-in user's closed trades go into one devnet memo, hashes only", async () => {
  const n = await fingerprintTrades();
  expect(n).toBeGreaterThanOrEqual(63);
  expect(await fingerprintTrades()).toBe(0);
  expect(Number((await one<{ n: string }>("select count(*) as n from trade_fingerprints where user_id = $1", [other]))!.n)).toBe(0);   // not opted in
  const r = (await commitTradeBatch())!;
  expect(r.n).toBeGreaterThanOrEqual(63);
  expect(r.root).toMatch(/^[0-9a-f]{64}$/);
  const c = (await one<{ tx: string | null; error: string | null; hashes: string[] }>("select tx, error, hashes from trade_commits where batch = $1", [r.batch]))!;
  expect(c.error, c.error ?? "").toBeNull();
  expect(c.tx).toBe(r.tx);
  expect(c.hashes).toHaveLength(r.n);
  expect((await dataSummary(user)).fingerprintsOnChain).toBeGreaterThanOrEqual(63);
}, 120_000);

test("trade fingerprints get public receipts only for a proven address of a user who accepted the data terms", async () => {
  const mine = () => one<{ n: number }>("select count(*)::int as n from data_receipts where user_id = $1 and kind = 'trade'", [user]).then((r) => r!.n);
  // opted in the old way but no recorded consent: nothing is issued
  await receiptTrades();
  expect(await mine()).toBe(0);
  const t = await activeTerms();
  await acceptConsent(user, t.tos.version, t.privacy.version);
  await receiptTrades();
  const prints = (await one<{ n: number }>("select count(*)::int as n from trade_fingerprints f join linked_addresses l on l.id = f.linked_id and l.proven where f.user_id = $1", [user]))!.n;
  expect(prints).toBeGreaterThanOrEqual(63);
  expect(await mine()).toBe(prints);
  const before = await mine();
  await receiptTrades();   // nothing is issued twice
  expect(await mine()).toBe(before);
  const rec = await one<any>("select content_sha256, metadata from data_receipts where user_id = $1 and kind = 'trade' limit 1", [user]);
  expect(await one("select 1 from trade_fingerprints where user_id = $1 and hash = $2", [user, rec.content_sha256])).not.toBeNull();
  expect(rec.metadata.contributor.anon_id).toBe(anonId(user));
  expect(rec.metadata.provider_payload).toEqual({ kind: "trade", schema: "tome-trade-v1", venue: "hyperliquid", network: "mainnet" });
  const text = JSON.stringify(rec.metadata).toLowerCase();
  expect(text).not.toContain(ADDR.slice(2, 12));
  expect(text).not.toMatch(/pnl|entry|coin|max_size|address/);
  expect((await one<{ n: number }>("select count(*)::int as n from data_receipts where user_id = $1", [other]))!.n).toBe(0);
  // withdrawing marks them all and nothing new is issued
  const w = await withdrawConsent(user);
  expect(w.receipts).toBe(before);
  await receiptTrades();
  expect(await mine()).toBe(before);
  // the rest of this file runs with the user opted in, as before
  await acceptConsent(user, t.tos.version, t.privacy.version);
}, 120_000);

test("research: templated from live data, cached per ticker, budgeted per hour; a summary with a made-up figure is dropped", async () => {
  await q("delete from research_cache where coin = 'ETH'");
  let calls = 0;
  const good = async (d: any) => { calls++; return `ETH is at ${d.market.price}.`; };
  // the busy-account sync earlier in this package can leave Hyperliquid rate-limiting us for a few seconds
  let a = await researchTicker(user, "eth", { summarize: good });
  for (let i = 0; i < 6 && !a.ok && /not reachable/.test(a.error); i++) { await new Promise((r) => setTimeout(r, 5000)); a = await researchTicker(user, "eth", { summarize: good }); }
  expect(a.ok, a.ok ? "" : a.error).toBe(true);
  if (!a.ok) return;
  expect(a.coin).toBe("ETH");
  expect(a.cached).toBe(false);
  expect(a.market.price).toBeGreaterThan(0);
  expect(a.summary).toBe(`ETH is at ${a.market.price}.`);
  expect(a.notWired).toEqual(["news", "X posts"]);
  expect(a.yours.rules).toEqual({ maxLeverage: 5, maxRiskPctAtStop: 1 });
  expect(a.yours.ideas.length).toBeGreaterThanOrEqual(1);       // the user's own ETH idea from the link test
  expect(a.eventMoves.every((m) => m.pastEvents > 0)).toBe(true);
  const b = await researchTicker(user, "ETH", { summarize: good });
  expect(b.ok && b.cached).toBe(true);
  expect(calls).toBe(1);
  expect((await researchTicker(user, "NOT_A_MARKET_XYZ", { summarize: null })).ok).toBe(false);
  await setConfig("research.max_per_hour", "2");
  const over = await researchTicker(user, "ETH", { summarize: good });
  expect(over.ok).toBe(false);
  if (!over.ok) expect(over.error).toMatch(/limited to 2 tickers an hour/);
});

test("page events can be read back, and delete-all empties every coach table for the user", async () => {
  await recordEvent(user, { origin: "https://app.hyperliquid.xyz", kind: "order_form", payload: { coin: "ETH", leverage: 12 } });
  const ev = await coachEvents(user, { kind: "order_form" });
  expect(ev[0]).toMatchObject({ origin: "https://app.hyperliquid.xyz", confidence: "page" });
  expect(await coachEvents(other)).toEqual([]);
  await deleteCoachData(user);
  const d = await dataSummary(user);
  expect(Object.values(d).every((v) => v === 0), JSON.stringify(d)).toBe(true);
  for (const t of ["trip_outcomes", "trade_links", "trade_fingerprints", "rule_proposals", "address_proofs", "research_log", "trader_ratings", "trader_profiles", "user_rules"]) {
    expect(Number((await one<{ n: string }>(`select count(*) as n from ${t} where user_id = $1`, [user]))!.n), t).toBe(0);
  }
  // the committed batch still rebuilds: its leaves (hashes only) stay
  expect(Number((await one<{ n: string }>("select count(*) as n from trade_commits where jsonb_array_length(hashes) > 0"))!.n)).toBeGreaterThan(0);
});
