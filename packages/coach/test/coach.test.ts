// Test-only synthetic fills and accounts. None of these numbers are ever shown in the UI.
import { describe, test, expect } from "vitest";
import { roundtrips, detect, checkOrder, profile, line, checkLine, Rules, FLAG_KINDS, type CoachConfig, type DetectCtx, type Fill, type Order, type Trip, type Account } from "../src/index.ts";

const T0 = Date.parse("2026-11-02T12:00:00Z");
const MIN = 60_000, HOUR = 3_600_000;

const cfg: CoachConfig = {
  defaultMaxLeverage: 10, defaultMaxRiskPct: 2, defaultStopGraceMin: 15, defaultMaxPositionPct: 50, defaultMaxTradesPerDay: 30,
  defaultCoolOffLosses: 3, defaultCoolOffMin: 60, defaultEventWindowMin: 30, revengeWindowMin: 30, revengeSizeMult: 1.5,
  overtradingBaselineMult: 2, overtradingMinDays: 7, stopWidenMinPct: 0.5, chasingKVol: 1, chasingLookbackMin: 60,
  fundingMaxDailyPct: 0.1, fundingMinHours: 24, concentrationMaxPct: 60, correlatedGroups: [["BTC", "ETH", "SOL"]],
  dispositionMinTrips: 10, dispositionRatio: 2, highSeverityMult: 2,
};

let tid = 1;
/** a fill; startPosition is tracked per coin so sequences stay consistent */
function fills(coin: string, steps: [time: number, side: "B" | "A", sz: number, px: number][], start = 0): Fill[] {
  let pos = start;
  return steps.map(([time, side, sz, px]) => {
    const f: Fill = { coin, px, sz, side, time, startPosition: pos, dir: "", closedPnl: 0, fee: 0, tid: tid++ };
    pos += side === "B" ? sz : -sz;
    return f;
  });
}
/** a closed trip: buy then sell (or the reverse) */
function trip(coin: string, open: number, close: number, entry: number, exit: number, sz = 1, side: "long" | "short" = "long"): Fill[] {
  return side === "long" ? fills(coin, [[open, "B", sz, entry], [close, "A", sz, exit]]) : fills(coin, [[open, "A", sz, entry], [close, "B", sz, exit]]);
}
const stop = (coin: string, px: number, placedAt: number, side: "A" | "B" = "A", status = "open", oid = tid++): Order =>
  ({ oid, coin, side, orderType: "Stop Market", isTrigger: true, triggerPx: px, limitPx: px, sz: 1, reduceOnly: true, isTpsl: false, placedAt, status });
const acct = (equity: number, positions: Account["positions"]): Account => ({ equity, positions });
const pos = (coin: string, szi: number, entryPx: number, markPx: number, leverage = 5) =>
  ({ coin, szi, leverage, entryPx, positionValue: Math.abs(szi) * markPx, unrealizedPnl: (markPx - entryPx) * szi, markPx });

function ctx(over: Partial<DetectCtx> & { fills?: Fill[] }): DetectCtx {
  const trips = over.trips ?? roundtrips(over.fills ?? []);
  return { now: T0, rules: {}, cfg, account: null, trips, openOrders: [], orders: [], plans: [], events: [], dailyVolPct: {}, moveBeforeEntry: {}, fundingHourly: {}, ...over };
}
const kinds = (c: DetectCtx, k?: string) => detect(c).filter((f) => !k || f.kind === k);

describe("round trips", () => {
  test("open, add, partial close, close", () => {
    const f = fills("ETH", [[T0, "B", 1, 100], [T0 + MIN, "B", 1, 110], [T0 + 2 * MIN, "A", 1, 120], [T0 + 3 * MIN, "A", 1, 90]]);
    const [t] = roundtrips(f);
    expect(t!.side).toBe("long");
    expect(t!.entryPx).toBe(105);
    expect(t!.maxSize).toBe(2);
    expect(t!.adds).toBe(1);
    expect(t!.addsLosing).toBe(0);
    expect(t!.pnl).toBe(15 - 15); // +15 on the first close, -15 on the second
    expect(t!.exitPx).toBe(105);
    expect(t!.closedAt).toBe(T0 + 3 * MIN);
  });
  test("a flip closes one trip and opens the other side", () => {
    const f = fills("BTC", [[T0, "B", 1, 100], [T0 + MIN, "A", 3, 110], [T0 + 2 * MIN, "B", 2, 100]]);
    const ts = roundtrips(f);
    expect(ts.map((t) => t.side)).toEqual(["long", "short"]);
    expect(ts[0]!.pnl).toBe(10);
    expect(ts[1]!.entryPx).toBe(110);
    expect(ts[1]!.pnl).toBe(20);
    expect(ts[1]!.closedAt).toBe(T0 + 2 * MIN);
  });
  test("a position opened before the window is partial, entry recovered from the venue pnl", () => {
    const f = fills("SOL", [[T0, "A", 2, 120]], 2);
    f[0]!.closedPnl = 40; // entry was 100
    const [t] = roundtrips(f);
    expect(t!.partial).toBe(true);
    expect(t!.entryPx).toBe(100);
    expect(t!.pnl).toBe(40);
  });
  test("adding below the average entry on a long counts as averaging down", () => {
    const [t] = roundtrips(fills("ETH", [[T0, "B", 1, 100], [T0 + MIN, "B", 1, 90]]));
    expect(t!.addsLosing).toBe(1);
    expect(t!.closedAt).toBeNull();
  });
});

describe("detectors", () => {
  test("1 overleveraged", () => {
    const open = fills("ETH", [[T0 - HOUR, "B", 10, 100]]);
    expect(kinds(ctx({ fills: open, account: acct(1000, [pos("ETH", 10, 100, 100, 20)]) }), "overleveraged")).toHaveLength(1);
    expect(kinds(ctx({ fills: open, account: acct(1000, [pos("ETH", 10, 100, 100, 5)]) }), "overleveraged")).toHaveLength(0);
    // the user's rule wins over the default
    const f = kinds(ctx({ fills: open, rules: { maxLeverage: 3 }, account: acct(1000, [pos("ETH", 10, 100, 100, 5)]) }), "overleveraged")[0]!;
    expect(f.rule).toBe("maxLeverage");
  });
  test("2 no stop", () => {
    const open = fills("ETH", [[T0 - HOUR, "B", 1, 100]]);
    const a = acct(10_000, [pos("ETH", 1, 100, 100)]);
    expect(kinds(ctx({ fills: open, account: a }), "no_stop")).toHaveLength(1);
    expect(kinds(ctx({ fills: open, account: a, openOrders: [stop("ETH", 95, T0 - 50 * MIN)] }), "no_stop")).toHaveLength(0);
    // a buy-side stop does not protect a long
    expect(kinds(ctx({ fills: open, account: a, openOrders: [stop("ETH", 95, T0 - 50 * MIN, "B")] }), "no_stop")).toHaveLength(1);
  });
  test("3 stop moved away while losing", () => {
    const open = fills("ETH", [[T0 - HOUR, "B", 1, 100]]);
    const a = acct(10_000, [pos("ETH", 1, 100, 96)]);
    const s1 = stop("ETH", 95, T0 - 50 * MIN, "A", "canceled"), s2 = stop("ETH", 90, T0 - 10 * MIN);
    expect(kinds(ctx({ fills: open, account: a, orders: [s1], openOrders: [s2] }), "stop_moved")).toHaveLength(1);
    const s3 = stop("ETH", 97, T0 - 10 * MIN); // tightened
    expect(kinds(ctx({ fills: open, account: a, orders: [s1], openOrders: [s3] }), "stop_moved")).toHaveLength(0);
  });
  test("4 risk per trade", () => {
    const open = fills("ETH", [[T0 - HOUR, "B", 10, 100]]);
    const a = acct(1000, [pos("ETH", 10, 100, 100)]);
    expect(kinds(ctx({ fills: open, account: a, openOrders: [stop("ETH", 90, T0 - 50 * MIN)] }), "risk_per_trade")[0]!.evidence.riskPct).toBe(10);
    expect(kinds(ctx({ fills: open, account: a, openOrders: [stop("ETH", 99, T0 - 50 * MIN)] }), "risk_per_trade")).toHaveLength(0);
  });
  test("5 revenge trade", () => {
    const base = [...trip("ETH", T0 - 10 * HOUR, T0 - 9 * HOUR, 100, 101), ...trip("ETH", T0 - 8 * HOUR, T0 - 7 * HOUR, 100, 101), ...trip("ETH", T0 - 6 * HOUR, T0 - 5 * HOUR, 100, 101), ...trip("ETH", T0 - 4 * HOUR, T0 - 2 * HOUR, 100, 90)];
    const big = fills("SOL", [[T0 - 2 * HOUR + 10 * MIN, "B", 3, 100]]);
    expect(kinds(ctx({ fills: [...base, ...big] }), "revenge")).toHaveLength(1);
    const small = fills("SOL", [[T0 - 2 * HOUR + 10 * MIN, "B", 1, 100]]);
    expect(kinds(ctx({ fills: [...base, ...small] }), "revenge")).toHaveLength(0);
  });
  test("6 tilt: loss streak and daily loss", () => {
    const losses = [...trip("ETH", T0 - 5 * HOUR, T0 - 4 * HOUR, 100, 99), ...trip("ETH", T0 - 4 * HOUR + MIN, T0 - 3 * HOUR, 100, 99), ...trip("ETH", T0 - 3 * HOUR + MIN, T0 - 2 * HOUR, 100, 99)];
    expect(kinds(ctx({ fills: [...losses, ...fills("BTC", [[T0 - 2 * HOUR + 5 * MIN, "B", 1, 100]])] }), "tilt")).toHaveLength(1);
    expect(kinds(ctx({ fills: [...losses, ...fills("BTC", [[T0 - 2 * HOUR + 90 * MIN, "B", 1, 100]])] }), "tilt")).toHaveLength(0);
    const daily = kinds(ctx({ rules: { dailyLossLimitUsd: 3, coolOffAfterLosses: 10 }, fills: [...losses, ...fills("BTC", [[T0 - HOUR, "B", 1, 100]])] }), "tilt");
    expect(daily.map((f) => f.evidence.reason)).toEqual(["daily_loss"]);
  });
  test("7 overtrading", () => {
    const many = Array.from({ length: 6 }, (_, i) => trip("ETH", T0 + i * MIN * 2, T0 + i * MIN * 2 + MIN, 100, 100)).flat();
    expect(kinds(ctx({ fills: many, rules: { maxTradesPerDay: 5 } }), "overtrading")).toHaveLength(1);
    expect(kinds(ctx({ fills: many, rules: { maxTradesPerDay: 10 } }), "overtrading")).toHaveLength(0);
  });
  test("8 cutting winners: before own target, and disposition", () => {
    const t = trip("ETH", T0 - 3 * HOUR, T0 - 2 * HOUR, 100, 104);
    const plan = { id: "i1", source: "idea" as const, title: "ETH to 120", coin: "ETH", direction: "long" as const, targetPx: 120, createdAt: T0 - 5 * HOUR };
    expect(kinds(ctx({ fills: t, plans: [plan] }), "cutting_winners")[0]!.evidence.shareOfMoveTakenPct).toBe(20);
    expect(kinds(ctx({ fills: trip("ETH", T0 - 3 * HOUR, T0 - 2 * HOUR, 100, 121), plans: [plan] }), "cutting_winners")).toHaveLength(0);
    const quickWins = Array.from({ length: 6 }, (_, i) => trip("BTC", T0 - (40 - i * 5) * HOUR, T0 - (40 - i * 5) * HOUR + 30 * MIN, 100, 101)).flat();
    const slowLosses = Array.from({ length: 5 }, (_, i) => trip("SOL", T0 - (39 - i * 5) * HOUR, T0 - (39 - i * 5) * HOUR + 4 * HOUR, 100, 99)).flat();
    expect(kinds(ctx({ fills: [...quickWins, ...slowLosses] }), "cutting_winners").map((f) => f.evidence.reason)).toEqual(["disposition"]);
    const evenLosses = Array.from({ length: 5 }, (_, i) => trip("SOL", T0 - (39 - i * 5) * HOUR, T0 - (39 - i * 5) * HOUR + 30 * MIN, 100, 99)).flat();
    expect(kinds(ctx({ fills: [...quickWins, ...evenLosses] }), "cutting_winners")).toHaveLength(0);
  });
  test("9 holding losers past own invalidation", () => {
    const open = fills("ETH", [[T0 - HOUR, "B", 1, 100]]);
    const plan = { id: "i2", source: "idea" as const, coin: "ETH", direction: "long" as const, invalidationPx: 95 };
    expect(kinds(ctx({ fills: open, plans: [plan], account: acct(10_000, [pos("ETH", 1, 100, 93)]) }), "holding_losers")).toHaveLength(1);
    expect(kinds(ctx({ fills: open, plans: [plan], account: acct(10_000, [pos("ETH", 1, 100, 97)]) }), "holding_losers")).toHaveLength(0);
  });
  test("10 averaging down", () => {
    expect(kinds(ctx({ fills: fills("ETH", [[T0, "B", 1, 100], [T0 + MIN, "B", 1, 95]]) }), "averaging_down")).toHaveLength(1);
    expect(kinds(ctx({ fills: fills("ETH", [[T0, "B", 1, 100], [T0 + MIN, "B", 1, 105]]) }), "averaging_down")).toHaveLength(0);
  });
  test("11 against your own plan, and off your market list", () => {
    const open = fills("ETH", [[T0 - HOUR, "A", 1, 100]]);
    const plan = { id: "s1", source: "strategy" as const, coin: "ETH", direction: "long" as const, createdAt: T0 - 2 * HOUR };
    expect(kinds(ctx({ fills: open, plans: [plan] }), "against_plan")).toHaveLength(1);
    expect(kinds(ctx({ fills: open, plans: [{ ...plan, direction: "short" }] }), "against_plan")).toHaveLength(0);
    expect(kinds(ctx({ fills: open, rules: { allowedMarkets: ["BTC"] } }), "against_plan")[0]!.evidence.reason).toBe("off_list");
  });
  test("12 event risk", () => {
    const open = fills("BTC", [[T0 - 10 * MIN, "B", 1, 100]]);
    expect(kinds(ctx({ fills: open, events: [{ at: T0, name: "FOMC" }] }), "event_risk")[0]!.evidence.minutesBefore).toBe(10);
    expect(kinds(ctx({ fills: open, events: [{ at: T0 + 2 * HOUR, name: "FOMC" }] }), "event_risk")).toHaveLength(0);
  });
  test("13 concentration, single and correlated group", () => {
    const open = [...fills("ETH", [[T0 - HOUR, "B", 7, 100]]), ...fills("SOL", [[T0 - HOUR, "B", 4, 100]])];
    const k = kinds(ctx({ fills: open, account: acct(1000, [pos("ETH", 7, 100, 100), pos("SOL", 4, 100, 100)]) }), "concentration");
    expect(k.map((f) => f.evidence.reason).sort()).toEqual(["group", "single"]);
    expect(kinds(ctx({ fills: open, account: acct(10_000, [pos("ETH", 7, 100, 100), pos("SOL", 4, 100, 100)]) }), "concentration")).toHaveLength(0);
  });
  test("14 chasing", () => {
    const f = fills("SOL", [[T0 - HOUR, "B", 1, 100]]);
    const key = roundtrips(f)[0]!.key;
    expect(kinds(ctx({ fills: f, moveBeforeEntry: { [key]: 6 }, dailyVolPct: { SOL: 4 } }), "chasing")).toHaveLength(1);
    expect(kinds(ctx({ fills: f, moveBeforeEntry: { [key]: -6 }, dailyVolPct: { SOL: 4 } }), "chasing")).toHaveLength(0);
  });
  test("15 funding bleed", () => {
    const open = fills("ETH", [[T0 - 30 * HOUR, "B", 1, 100]]);
    const a = acct(10_000, [pos("ETH", 1, 100, 100)]);
    expect(kinds(ctx({ fills: open, account: a, fundingHourly: { ETH: 0.0001 } }), "funding_bleed")).toHaveLength(1);
    expect(kinds(ctx({ fills: open, account: a, fundingHourly: { ETH: -0.0001 } }), "funding_bleed")).toHaveLength(0);
  });
  test("every kind has a line with no dashes", () => {
    expect(FLAG_KINDS).toHaveLength(15);
    for (const kind of FLAG_KINDS) {
      const l = line({ kind, severity: "warn", key: "k", at: T0, coin: "ETH", rule: null, evidence: { leverage: 1, effective: 1, limit: 1, reason: "x", hasStop: false, day: "d", side: "long", plan: "p", source: "idea", event: "FOMC", action: "opened", coins: "a", allowed: "b" } });
      expect(l.length).toBeGreaterThan(10);
      expect(l).not.toMatch(/[—–]/);
    }
  });
});

describe("pre-trade check", () => {
  const a = acct(1000, []);
  const h = { now: T0, trips: [] as Trip[], events: [] };
  const draft = { coin: "ETH", side: "long" as const, notionalUsd: 500, leverage: 5, entryPx: 100, stopPx: 98 };
  const failing = (r: ReturnType<typeof checkOrder>) => r.checks.filter((c) => !c.ok).map((c) => c.rule);
  test("passes inside the rules", () => {
    expect(checkOrder(draft, {}, cfg, a, h).ok).toBe(true);
  });
  test("each rule can fail", () => {
    expect(failing(checkOrder({ ...draft, leverage: 12 }, { maxLeverage: 5 }, cfg, a, h))).toEqual(["maxLeverage"]);
    expect(failing(checkOrder({ ...draft, stopPx: 90 }, { maxRiskPctAtStop: 1 }, cfg, a, h))).toEqual(["maxRiskPctAtStop"]);
    expect(failing(checkOrder({ ...draft, stopPx: undefined }, { maxRiskPctAtStop: 100 }, cfg, a, h))).toEqual(["stopRequired"]);
    expect(failing(checkOrder({ ...draft, notionalUsd: 900, stopPx: 99.9 }, { maxPositionPctEquity: 50 }, cfg, a, h))).toEqual(["maxPositionPctEquity"]);
    expect(failing(checkOrder(draft, { allowedMarkets: ["BTC"] }, cfg, a, h))).toEqual(["allowedMarkets"]);
    expect(failing(checkOrder(draft, {}, cfg, a, { ...h, events: [{ at: T0 + 10 * MIN, name: "CPI" }] }))).toEqual(["eventBlackoutMin"]);
    const lost = roundtrips(trip("BTC", T0 - 3 * HOUR, T0 - 2 * HOUR, 100, 50));
    expect(failing(checkOrder(draft, { dailyLossLimitUsd: 10, coolOffAfterLosses: 9 }, cfg, a, { ...h, trips: lost }))).toEqual(["dailyLossLimitUsd"]);
    const busy = roundtrips(Array.from({ length: 3 }, (_, i) => trip("BTC", T0 - (i + 1) * HOUR, T0 - (i + 1) * HOUR + MIN, 100, 101)).flat());
    expect(failing(checkOrder(draft, { maxTradesPerDay: 3 }, cfg, a, { ...h, trips: busy }))).toEqual(["maxTradesPerDay"]);
    const streak = roundtrips(Array.from({ length: 3 }, (_, i) => trip("BTC", T0 - (i + 1) * 10 * MIN, T0 - (i + 1) * 10 * MIN + MIN, 100, 99)).flat());
    expect(failing(checkOrder(draft, { coolOffAfterLosses: 3, coolOffMinutes: 60 }, cfg, a, { ...h, trips: streak }))).toEqual(["coolOff"]);
  });
  test("reducing a position never fails", () => {
    expect(checkOrder({ ...draft, leverage: 50, reduceOnly: true }, { maxLeverage: 2 }, cfg, a, h).ok).toBe(true);
  });
  test("every check line has no dashes", () => {
    for (const c of checkOrder({ ...draft, leverage: 50, stopPx: undefined }, { allowedMarkets: ["BTC"], dailyLossLimitUsd: 1 }, cfg, a, h).checks) {
      expect(checkLine(c)).not.toMatch(/[—–]/);
    }
  });
});

describe("profile and rules", () => {
  test("profile maths", () => {
    const ts = roundtrips([...trip("ETH", T0, T0 + HOUR, 100, 110), ...trip("ETH", T0 + 2 * HOUR, T0 + 5 * HOUR, 100, 95)]);
    const p = profile(ts);
    expect(p.trips).toBe(2);
    expect(p.winRate).toBe(0.5);
    expect(p.payoff).toBe(2);
    expect(p.netPnlUsd).toBe(5);
    expect(p.dispositionRatio).toBe(3);
  });
  test("rules schema rejects nonsense", () => {
    expect(Rules.safeParse({ maxLeverage: -1 }).success).toBe(false);
    expect(Rules.safeParse({ maxLeverage: 5, allowedMarkets: ["BTC"] }).success).toBe(true);
  });
});

describe("round trips with gaps", () => {
  test("missing fills mid-position end the trip as partial and resync to the venue", () => {
    const a = fills("ETH", [[T0, "B", 1, 100], [T0 + MIN, "A", 1, 101]]);
    // the venue says we were long 2 before this sell, though we saw the position go flat
    const b = fills("ETH", [[T0 + 2 * MIN, "B", 1, 102]], 2);
    const ts = roundtrips([...a, ...b]);
    expect(ts).toHaveLength(2);
    expect(ts[0]!.closedAt).toBe(T0 + MIN);
    expect(ts[1]!.partial).toBe(true);
    expect(ts[1]!.size).toBe(3);
  });
});

test("checks that pass read as passes, with no failure wording or missing values", () => {
  const r = checkOrder({ coin: "ETH", side: "long", notionalUsd: 1000, leverage: 3, entryPx: 3400, stopPx: 3300 }, { maxLeverage: 5 }, cfg, null, { now: Date.parse("2026-06-01T00:00:00Z"), trips: [], events: [] });
  for (const c of r.checks) {
    expect(c.ok).toBe(true);
    const l = checkLine(c);
    expect(l).not.toMatch(/undefined|NaN|-1 minutes|No stop set|above/);
  }
  expect(checkLine(r.checks.find((c) => c.rule === "maxLeverage")!)).toBe("3x is within your rule of 5x.");
});

// learning helpers (C5)
import { tripReturnPct, habitFeatures, trustWeight, matchTrips, tripFingerprint, flagCosts, mergeRules, RULE_LABELS, type LinkIdea } from "../src/index.ts";

describe("learning helpers", () => {
  test("trip return is net of fees on the largest notional carried", () => {
    expect(tripReturnPct({ pnl: 60, fees: 10, entryPx: 100, maxSize: 10 })).toBeCloseTo(5);
    expect(tripReturnPct({ pnl: 1, fees: 0, entryPx: NaN, maxSize: 1 })).toBeNull();
  });

  test("habit features: one 0/1 per flag kind", () => {
    const f = habitFeatures(["revenge", "no_stop", "not_a_kind"]);
    expect(Object.keys(f).sort()).toEqual([...FLAG_KINDS].sort());
    expect(f.revenge).toBe(1);
    expect(f.no_stop).toBe(1);
    expect(f.chasing).toBe(0);
    expect(Object.values(f).reduce((a, b) => a + b, 0)).toBe(2);
  });

  test("a new or losing record counts for nothing in shared models; a proven good one counts fully", () => {
    expect(trustWeight(null, 1000, 1500)).toBe(0);
    expect(trustWeight({ mu: 1500, phi: 350 }, 1000, 1500)).toBe(0);     // brand new: 1500 - 700 = 800
    expect(trustWeight({ mu: 1400, phi: 60 }, 1000, 1500)).toBeCloseTo(0.56);
    expect(trustWeight({ mu: 1700, phi: 50 }, 1000, 1500)).toBe(1);
    expect(trustWeight({ mu: 1700, phi: 50, n: 3 }, 1000, 1500, 30)).toBeCloseTo(0.1);   // three trades behind it: a tenth
    expect(trustWeight({ mu: 1700, phi: 50, n: 45 }, 1000, 1500, 30)).toBe(1);
  });

  const T0 = Date.parse("2026-06-01T00:00:00Z"), D = 86_400_000;
  const idea = (o: Partial<LinkIdea>): LinkIdea => ({ id: "i1", authorId: "me", visibility: "private", direction: "long", coins: ["ETH"], committedAt: T0, ...o });
  const trip = (o: object) => ({ key: "ETH:1", coin: "ETH", side: "long" as const, openedAt: T0 + D, partial: false, ...o });
  const opts = { maxDays: 14, publicWeight: 0.25 };

  test("a trade links to the trader's own idea on the same market and direction, opened after it", () => {
    expect(matchTrips("me", [trip({})], [idea({})], opts)).toEqual([{ tripKey: "ETH:1", ideaId: "i1", w: 1, matchedBy: "own_idea" }]);
    expect(matchTrips("me", [trip({ side: "short" })], [idea({})], opts)).toEqual([]);              // other direction
    expect(matchTrips("me", [trip({ coin: "SOL" })], [idea({})], opts)).toEqual([]);                // other market
    expect(matchTrips("me", [trip({ openedAt: T0 - 1 })], [idea({})], opts)).toEqual([]);           // opened before the idea existed
    expect(matchTrips("me", [trip({ openedAt: T0 + 15 * D })], [idea({})], opts)).toEqual([]);      // too long after
    expect(matchTrips("me", [trip({ partial: true })], [idea({})], opts)).toEqual([]);
  });

  test("someone else's idea links only when public, at the lower weight; listed markets match by ticker", () => {
    expect(matchTrips("me", [trip({})], [idea({ authorId: "other" })], opts)).toEqual([]);
    expect(matchTrips("me", [trip({})], [idea({ authorId: "other", visibility: "public" })], opts)).toEqual([{ tripKey: "ETH:1", ideaId: "i1", w: 0.25, matchedBy: "public_idea" }]);
    expect(matchTrips("me", [trip({ coin: "xyz:NVDA", key: "xyz:NVDA:9" })], [idea({ coins: ["NVDA"] })], opts)).toHaveLength(1);
  });

  test("fingerprints are stable and change with any field", () => {
    const base = { venue: "hyperliquid", network: "mainnet", address: "0xAbC", key: "ETH:1", coin: "ETH", side: "long", openedAt: 1, closedAt: 2, entryPx: 100, exitPx: 110, maxSize: 1, pnl: 10, fees: 0.1 };
    const h = tripFingerprint(base);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(tripFingerprint({ ...base, address: "0xabc" })).toBe(h);
    expect(tripFingerprint({ ...base, pnl: 10.01 })).not.toBe(h);
  });

  test("flag costs compare flagged trips with the trader's own baseline, and need enough trips", () => {
    const trips = Array.from({ length: 12 }, (_, i) => ({ key: `k${i}`, retPct: i < 6 ? -2 : 2 }));
    const by = new Map(trips.slice(0, 6).map((t) => [t.key, new Set(["revenge"])]));
    by.set("k11", new Set(["chasing"]));
    const c = flagCosts(trips, by);
    expect(c.baselinePct).toBe(0);
    expect(c.kinds.revenge).toEqual({ trips: 6, avgRetPct: -2, vsBaselinePct: -2 });
    expect(c.kinds.chasing).toBeUndefined();   // one trip says nothing
    expect(flagCosts([], new Map()).baselinePct).toBeNull();
  });

  test("a rules proposal merges onto current rules, null removes, unchanged fields are not changes", () => {
    const r = mergeRules({ maxLeverage: 5, maxTradesPerDay: 10 }, { maxLeverage: 3, maxTradesPerDay: null, coolOffMinutes: 60, eventBlackoutMin: undefined });
    expect(r.merged).toEqual({ maxLeverage: 3, coolOffMinutes: 60 });
    expect(r.changes).toEqual([{ rule: "maxLeverage", from: 5, to: 3 }, { rule: "maxTradesPerDay", from: 10, to: null }, { rule: "coolOffMinutes", from: null, to: 60 }]);
    expect(mergeRules({ maxLeverage: 5 }, { maxLeverage: 5 }).changes).toEqual([]);
    expect(() => mergeRules({}, { maxLeverage: -1 })).toThrow();
    expect(Object.keys(RULE_LABELS).sort()).toEqual(Object.keys(Rules.shape).sort());
  });
});
