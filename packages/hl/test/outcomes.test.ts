// Outcome markets (HIP-4), pure parts: description parsing, encoding and asset ids, share rounding, prices,
// expiry filter. The descriptions below are copied from the real testnet outcomeMeta (2026-11-29).
import { test, expect } from "vitest";
import {
  decodeOutcome, floorShares, isOpenMarket, outcomeAssetId, outcomeBalanceCoin, outcomeCoin, outcomeEnc, outcomeIocPrice, outcomeMarketId,
  outcomePricesFrom, outcomeShares, parseDescription, parseOutcomeMarket, parseOutcomeMeta, parseOutcomeTime, roundOutcomePrice,
  searchOutcomeMarkets, settlePriceFor,
} from "../src/outcomes";

const META = {
  outcomes: [
    { outcome: 27728, name: "Recurring", description: "class:priceBinary|underlying:BTC|expiry:20261130-0300|targetPrice:60591|period:1d", sideSpecs: [{ name: "Yes" }, { name: "No" }], quoteToken: "USDC" },
    { outcome: 24274, name: "template:sportsContestWinner7", description: "competition:NBA|contestType:game|officialSource:ESPN|participantA:Atlanta Hawks|participantB:Dallas Mavericks|resolutionDeadline:20261017-0600|scheduledStart:20261017-0000|season:2027|shortNameA:Hawks|shortNameB:Mavericks|sport:basketball|stage:Preseason", sideSpecs: [{ name: "template:{shortNameA}" }, { name: "template:{shortNameB}" }], quoteToken: "USDC", venue: "wren" },
    { outcome: 20115, name: "template:binaryPriceExternal", description: "feed:Coinbase Exchange trades API: api.exchange.coinbase.com/products/BTC-USD/trades|shortName:BTC-USD|threshold:100000|time:20261001-1600|brandNewKey:whatever: with a colon", sideSpecs: [{ name: "template:Yes" }, { name: "template:No" }], quoteToken: "USDC" },
    { outcome: 10396, name: "Draw", description: "This outcome resolves to Yes if the Game ends in a draw, or if the Game is canceled by July 19, 2026 at 23:59 UTC.", sideSpecs: [{ name: "Yes" }, { name: "No" }], quoteToken: "USDC" },
    { outcome: 17208, name: "template:sportsContestParticipant", description: "participant:SHP", sideSpecs: [{ name: "Yes" }, { name: "No" }], quoteToken: "USDC" },
    { outcome: 17209, name: "template:sportsContestDraw", description: "", sideSpecs: [{ name: "Yes" }, { name: "No" }], quoteToken: "USDC" },
    { outcome: 50000, name: "Something new", description: "", sideSpecs: [], quoteToken: "USDC", extraField: 1 },
    { outcome: "not a number", name: "broken" },
  ],
  questions: [
    { question: 1283, name: "template:sportsContestResult", description: "competition:Super League|participantA:Shanghai Port FC|participantB:Beijing Guoan FC|resolutionDeadline:20991212-1135|scheduledStart:20991205-1135", fallbackOutcome: 17207, namedOutcomes: [17209], settledNamedOutcomes: [17208] },
  ],
  deployers: [],
  feeScale: "1.0",
};

test("encoding, coins and asset ids: 10 * outcome + side, Yes = 0", () => {
  expect(outcomeEnc(9001, "yes")).toBe(90010);
  expect(outcomeEnc(9001, "no")).toBe(90011);
  expect(outcomeCoin(9001, "no")).toBe("#90011");
  expect(outcomeBalanceCoin(9001, "yes")).toBe("+90010");
  expect(outcomeAssetId(9001, "yes")).toBe(100_090_010);
  expect(outcomeAssetId(27728, 1)).toBe(100_000_000 + 277281);
  expect(outcomeMarketId(27728, "no")).toBe("outcome:27728:no");
  expect(decodeOutcome("#277281")).toEqual({ outcome: 27728, side: "no" });
  expect(decodeOutcome("+90010")).toEqual({ outcome: 9001, side: "yes" });
  expect(decodeOutcome(100_090_011)).toEqual({ outcome: 9001, side: "no" });
  expect(decodeOutcome("#90012")).toBeNull(); // side 2 does not exist
  expect(parseOutcomeMarket("outcome:27728:YES")).toEqual({ outcome: 27728, side: "yes" });
  expect(parseOutcomeMarket("outcome:27728:maybe")).toBeNull();
  expect(parseOutcomeMarket("ETH")).toBeNull();
});

test("descriptions: key:value fields keep later colons, free text stays text, unknown keys are kept", () => {
  const r = parseDescription(META.outcomes[0]!.description);
  expect(r.fields).toEqual({ class: "priceBinary", underlying: "BTC", expiry: "20261130-0300", targetPrice: "60591", period: "1d" });
  expect(r.text).toBeNull();
  const t = parseDescription(META.outcomes[2]!.description);
  expect(t.fields.feed).toBe("Coinbase Exchange trades API: api.exchange.coinbase.com/products/BTC-USD/trades");
  expect(t.fields.brandNewKey).toBe("whatever: with a colon");
  const d = parseDescription(META.outcomes[3]!.description);
  expect(d.fields).toEqual({});
  expect(d.text).toMatch(/^This outcome resolves to Yes/);
  expect(parseDescription("")).toEqual({ fields: {}, text: null });
  expect(parseDescription(undefined)).toEqual({ fields: {}, text: null });
  expect(parseOutcomeTime("20261130-0300")?.toISOString()).toBe("2026-11-30T03:00:00.000Z");
  expect(parseOutcomeTime("tomorrow")).toBeNull();
});

test("outcomeMeta to readable markets: recurring, templates, questions, unknown shapes", () => {
  const ms = parseOutcomeMeta(META);
  expect(ms).toHaveLength(7); // the broken row is skipped
  const rec = ms.find((m) => m.id === 27728)!;
  expect(rec).toMatchObject({ kind: "recurring", expiry: "2026-11-30T03:00:00.000Z", template: null, question: "Will BTC be above 60591 at 2026-11-30 03:00 UTC? (1d market)" });
  expect(rec.sides.map((s) => [s.side, s.name, s.coin, s.assetId, s.market])).toEqual([
    ["yes", "Yes", "#277280", 100_277_280, "outcome:27728:yes"],
    ["no", "No", "#277281", 100_277_281, "outcome:27728:no"],
  ]);
  const nba = ms.find((m) => m.id === 24274)!;
  expect(nba).toMatchObject({ kind: "sports", template: "sportsContestWinner7", question: "Atlanta Hawks vs Dallas Mavericks (NBA): who wins?", venue: "wren" });
  expect(nba.sides.map((s) => s.name)).toEqual(["Hawks", "Mavericks"]); // template side names filled in
  expect(nba.expiry).toBe("2026-10-17T06:00:00.000Z"); // the resolution deadline, not the start
  expect(nba.startsAt).toBe("2026-10-17T00:00:00.000Z");
  expect(ms.find((m) => m.id === 20115)).toMatchObject({ kind: "price", question: "Will BTC-USD be above 100000 at 2026-10-01 16:00 UTC?" });
  const draw = ms.find((m) => m.id === 10396)!;
  expect(draw).toMatchObject({ question: "Draw", expiry: null });
  expect(draw.text).toMatch(/draw/);
  // inside a question: its title, the outcome's label, and the question's deadline
  const qd = ms.find((m) => m.id === 17209)!;
  expect(qd).toMatchObject({ kind: "question", questionId: 1283, question: "Shanghai Port FC vs Beijing Guoan FC (Super League): Draw?", settled: false, expiry: "2099-12-12T11:35:00.000Z" });
  expect(ms.find((m) => m.id === 17208)).toMatchObject({ settled: true, question: "Shanghai Port FC vs Beijing Guoan FC (Super League): SHP?" });
  // no side specs: Yes and No by position
  expect(ms.find((m) => m.id === 50000)!.sides.map((s) => s.name)).toEqual(["Yes", "No"]);
});

test("expiry filter and search: ended and settled markets are left out, every word must match", () => {
  const ms = parseOutcomeMeta(META);
  const now = Date.parse("2026-11-29T12:00:00Z");
  expect(isOpenMarket(ms.find((m) => m.id === 27728)!, now)).toBe(true);
  expect(isOpenMarket(ms.find((m) => m.id === 27728)!, Date.parse("2026-11-30T03:00:00Z"))).toBe(false);
  expect(isOpenMarket(ms.find((m) => m.id === 24274)!, now)).toBe(false); // October game
  expect(isOpenMarket(ms.find((m) => m.id === 17208)!, now)).toBe(false); // settled in its question
  expect(searchOutcomeMarkets(ms, "btc", { now }).map((m) => m.id)).toEqual([27728]);
  expect(searchOutcomeMarkets(ms, "btc", { now, includeClosed: true }).map((m) => m.id)).toEqual([27728, 20115]);
  expect(searchOutcomeMarkets(ms, "hawks mavericks", { now, includeClosed: true }).map((m) => m.id)).toEqual([24274]);
  expect(searchOutcomeMarkets(ms, "hawks lakers", { now, includeClosed: true })).toEqual([]);
  expect(searchOutcomeMarkets(ms, "", { now }).map((m) => m.id).sort()).toEqual([10396, 17209, 27728, 50000]);
});

test("prices from allMids and contexts; settlement pays Yes f and No 1 - f", () => {
  const p = outcomePricesFrom({ BTC: "60000", "#277280": "0.62", "#277281": "0.38" }, [{ coin: "#277280", markPx: "0.6", midPx: null, prevDayPx: "0.5", dayNtlVlm: "120.5" }, { coin: "@1", markPx: "3" }]);
  expect(p.get("#277280")).toEqual({ mid: 0.62, mark: 0.6, prevDayPx: 0.5, dayNtlVlm: 120.5 });
  expect(p.get("#277281")).toEqual({ mid: 0.38, mark: null, prevDayPx: null, dayNtlVlm: null });
  expect(p.has("BTC")).toBe(false);
  expect(settlePriceFor("yes", 1)).toBe(1);
  expect(settlePriceFor("no", 1)).toBe(0);
  expect(settlePriceFor("no", 0.25)).toBe(0.75);
});

test("order math: 5 significant figures inside (0, 1), whole shares rounded down", () => {
  expect(roundOutcomePrice(0.123456)).toBe(0.12346);
  expect(roundOutcomePrice(1.2)).toBe(0.99999);
  expect(roundOutcomePrice(0)).toBe(0.00001);
  expect(outcomeIocPrice(0.62, true, 100)).toBe(0.6262);
  expect(outcomeIocPrice(0.62, false, 100)).toBe(0.6138);
  expect(outcomeIocPrice(0.995, true, 200)).toBe(0.99999); // capped below 1
  expect(outcomeShares(10, 0.5)).toBe(20);
  expect(outcomeShares(10, 0.6262)).toBe(15); // 15.97 rounds down: the cost never passes $10
  expect(15 * 0.6262).toBeLessThanOrEqual(10);
  expect(outcomeShares(10, 0.6262, 2)).toBe(15.96);
  expect(outcomeShares(0.3, 0.5)).toBe(0);
  expect(outcomeShares(10, 0)).toBe(0);
  expect(floorShares(20.9999)).toBe(20);
  expect(floorShares(3 * 0.1 * 10)).toBe(3); // 2.9999999999999996 is 3 shares
});

test("a tournament question is named by its competition and season, not by the template's id", () => {
  const ms = parseOutcomeMeta({
    outcomes: [{ outcome: 1488, name: "template:sportsTournamentParticipant", description: "participant:Buffalo Bills", sideSpecs: [{ name: "Yes" }, { name: "No" }] }],
    questions: [{ question: 1, name: "template:sportsTournamentWinner", description: "competition:NBA |season:2026/2027|resolutionDeadline:20270630-2359", namedOutcomes: [1488], settledNamedOutcomes: [] }],
  });
  expect(ms[0]!.question).toBe("NBA winner 2026/2027: Buffalo Bills?");
});
