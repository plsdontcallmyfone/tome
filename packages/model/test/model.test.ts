import { test, expect } from "vitest";
import { FEATURES, type Feature } from "../src/manifest.ts";
import { fitRidge, predict, refitGate, spearman, priorParams, composite, outcomeP, type Row } from "../src/scorer.ts";
import { updateGlicko } from "../src/glicko.ts";
import { merkleRoot, merkleProof, verifyProof, ideaHash, canonical } from "../src/merkle.ts";
import { unsupportedFigures } from "../src/guards.ts";
import { sanitize } from "../src/distill.ts";
import { rankIdeas } from "../src/retrieve.ts";
import { benchOutliers, medianItems, type Verdict } from "../src/judge.ts";

// Test-only generated rows (seeded), never shown anywhere.
function rng(seed: number) { return () => ((seed = (seed * 1664525 + 1013904223) % 2 ** 32) / 2 ** 32); }
function rows(n: number, w: Partial<Record<Feature, number>>, noise: number, seed = 1): Row[] {
  const r = rng(seed);
  return Array.from({ length: n }, (_, t) => {
    const f = {} as Record<Feature, number>;
    for (const k of FEATURES) f[k] = r();
    let y = 10;
    for (const k of FEATURES) y += (w[k] ?? 0) * f[k];
    return { f, y: y + (r() - 0.5) * noise, t };
  });
}

test("ridge recovers known weights", () => {
  const p = fitRidge(rows(400, { causal_depth: 40, catalyst: 25, novelty: -10 }, 1), 0.01);
  expect(p.weights.causal_depth).toBeCloseTo(40, 0);
  expect(p.weights.catalyst).toBeCloseTo(25, 0);
  expect(p.weights.novelty).toBeCloseTo(-10, 0);
  expect(p.bias).toBeCloseTo(10, 0);
});

test("refit gate accepts a better model and rejects one that does not beat the active by the margin", () => {
  const data = rows(200, { expression: 60, falsifiability: 20 }, 5);
  const prior = priorParams({ falsifiability: 0.2, causal_depth: 0.2, catalyst: 0.15, abstraction: 0.1, novelty: 0.1, consistency: 0.1, expression: 0.15, dated_catalyst: 0, has_horizon: 0, has_invalidation: 0, mechanism_len: 0, principle: 0 });
  const g = refitGate(data, prior, { lambda: 1, minGain: 0.02, minRows: 50 });
  expect(g.accepted).toBe(true);
  // the truth itself as the active model: nothing can beat it by 0.02
  const truth = { bias: 0, weights: Object.fromEntries(FEATURES.map((k) => [k, k === "expression" ? 60 : k === "falsifiability" ? 20 : 0])) as Record<Feature, number> };
  expect(refitGate(data, truth, { lambda: 1, minGain: 0.02, minRows: 50 }).accepted).toBe(false);
  expect(refitGate(data.slice(0, 20), prior, { lambda: 1, minGain: 0.02, minRows: 50 }).accepted).toBe(false);
});

test("spearman handles ties and direction", () => {
  expect(spearman([1, 2, 3, 4], [10, 20, 30, 40])).toBeCloseTo(1);
  expect(spearman([1, 2, 3, 4], [4, 3, 2, 1])).toBeCloseTo(-1);
  expect(spearman([1, 1, 2, 2], [1, 1, 2, 2])).toBeCloseTo(1);
});

test("prior scores a perfect rubric 100 and composite leans on results as they resolve", () => {
  const prior = priorParams({ falsifiability: 0.2, causal_depth: 0.2, catalyst: 0.15, abstraction: 0.1, novelty: 0.1, consistency: 0.1, expression: 0.15, dated_catalyst: 0, has_horizon: 0, has_invalidation: 0, mechanism_len: 0, principle: 0 });
  const f = Object.fromEntries(FEATURES.map((k) => [k, 1])) as Record<Feature, number>;
  expect(predict(prior, f)).toBeCloseTo(100);
  expect(composite(80, null, 0)).toBe(80);
  expect(composite(80, 20, 1)).toBeCloseTo(0.75 * 80 + 0.25 * 20);
  expect(composite(80, 20, 9)).toBeCloseTo(0.25 * 80 + 0.75 * 20);
});

test("outcome P: matching the benchmark is 50, beating it scores higher, confident misses lose", () => {
  const base = { dailyVolPct: 3, horizonDays: 4, confidence: 0.6, confidenceStated: false, hit: true };
  expect(outcomeP({ ...base, excessPct: 0 }).p).toBeCloseTo(50);
  expect(outcomeP({ ...base, excessPct: 6 }).p).toBeGreaterThan(70);
  const sure = outcomeP({ ...base, excessPct: -6, confidence: 0.95, confidenceStated: true, hit: false });
  const humble = outcomeP({ ...base, excessPct: -6, confidence: 0.55, confidenceStated: true, hit: false });
  expect(sure.p).toBeLessThan(humble.p);
});

test("glicko-2 matches Glickman's worked example", () => {
  const r = updateGlicko({ mu: 1500, phi: 200, sigma: 0.06 }, [
    { mu: 1400, phi: 30, score: 1 }, { mu: 1550, phi: 100, score: 0 }, { mu: 1700, phi: 300, score: 0 },
  ]);
  expect(r.mu).toBeCloseTo(1464.06, 1);
  expect(r.phi).toBeCloseTo(151.52, 1);
  expect(r.sigma).toBeCloseTo(0.05999, 4);
});

test("merkle proofs verify for every leaf, hashes are canonical", () => {
  const leaves = ["a", "b", "c", "d", "e"].map((x) => ideaHash({ x }));
  const root = merkleRoot(leaves);
  leaves.forEach((l, i) => expect(verifyProof(l, merkleProof(leaves, i), root)).toBe(true));
  expect(verifyProof(ideaHash({ x: "z" }), merkleProof(leaves, 0), root)).toBe(false);
  expect(canonical({ b: 1, a: { d: 2, c: 3 } })).toBe(canonical({ a: { c: 3, d: 2 }, b: 1 }));
});

test("figures the conversation never mentioned are stripped or rejected", () => {
  expect(unsupportedFigures("MU drops 15% to $640", "I think MU drops 15% when capex slows")).toEqual(["$640"]);
  const src = "user: short MU, AI capex slowing, 2 weeks, out if it closes above 780";
  const ok = sanitize({ title: "MU short", thesis: "AI capex slowing hits memory makers like MU", mechanism: [{ cause: "capex cuts", effect: "less HBM demand" }], catalysts: [], instruments: [{ venue: "hyperliquid", symbol: "xyz:MU" }], direction: "short", horizonHours: 336, invalidationPrice: 780, targetPrice: 600, confidence: 0.6, confidenceStated: false, abstraction: "trade" }, src);
  expect("idea" in ok && ok.idea.invalidationPrice).toBe(780);
  expect("idea" in ok && ok.idea.targetPrice).toBeUndefined();
  expect("idea" in ok && ok.dropped).toEqual(["targetPrice 600"]);
  const bad = sanitize({ title: "x", thesis: "MU falls 40% this month on capex cuts", mechanism: [{ cause: "a", effect: "b" }], direction: "short", confidence: 0.5, confidenceStated: false, abstraction: "trade" }, src);
  expect("error" in bad).toBe(true);
});

test("retrieval keeps slots for unproven ideas and drops unrelated ones", () => {
  const v = (x: number) => [x, Math.sqrt(1 - x * x)];
  const now = new Date("2026-11-08");
  const cands = [
    { id: "proven-close", embedding: v(0.95), s: 80, resolved: true, createdAt: now },
    { id: "proven-mid", embedding: v(0.9), s: 60, resolved: true, createdAt: now },
    { id: "new-close", embedding: v(0.85), s: null, resolved: false, createdAt: now },
    { id: "unrelated", embedding: v(0.1), s: 99, resolved: true, createdAt: now },
  ];
  const r = rankIdeas([1, 0], cands, { limit: 2, exploreShare: 0.5, halfLifeDays: 30, now });
  expect(r.map((x) => x.id).sort()).toEqual(["new-close", "proven-close"]);
  expect(r.find((x) => x.id === "new-close")!.explore).toBe(true);
});

test("a judge far from the others on most items is benched and left out of the median", () => {
  const it = (n: number) => ({ falsifiability: n, causal_depth: n, catalyst: n, abstraction: n, novelty: n, consistency: n, expression: n });
  const vs: Verdict[] = [{ judge: "a", items: it(3), benched: false }, { judge: "b", items: it(3), benched: false }, { judge: "c", items: it(0), benched: false }];
  benchOutliers(vs);
  expect(vs[2]!.benched).toBe(true);
  expect(medianItems(vs)!.causal_depth).toBe(3);
});

// generic ridge + gate (used by the coach habit model), with row weights
import { fitRidgeOn, predictOn, refitGateOn } from "../src/scorer.ts";

test("generic ridge recovers weights over any feature names, and zero-weight rows are left out", () => {
  const keys = ["a", "b"] as const;
  const rows = Array.from({ length: 200 }, (_, i) => {
    const a = (i * 7) % 2, b = (i * 3) % 5 === 0 ? 1 : 0;
    return { f: { a, b }, y: 50 - 8 * a + 3 * b, t: i };
  });
  const p = fitRidgeOn(keys, rows, 1e-6);
  expect(p.weights.a).toBeCloseTo(-8, 3);
  expect(p.weights.b).toBeCloseTo(3, 3);
  expect(predictOn(keys, p, { a: 1 })).toBeCloseTo(42, 2);
  // rows that say the opposite but carry no weight change nothing
  const noise = rows.map((r) => ({ ...r, y: 100 - r.y, w: 0 }));
  const q = fitRidgeOn(keys, [...rows, ...noise], 1e-6);
  expect(q.weights.a).toBeCloseTo(-8, 3);
  // and heavier rows pull the fit toward themselves
  const heavy = fitRidgeOn(keys, [...rows.map((r) => ({ ...r, w: 1 })), ...rows.map((r) => ({ ...r, y: 50 + 8 * (r.f.a ?? 0), w: 9 }))], 1e-6);
  expect(heavy.weights.a).toBeGreaterThan(5);
});

test("generic gate counts weight toward the minimum and names its rows", () => {
  const keys = ["a"] as const;
  const rows = Array.from({ length: 100 }, (_, i) => ({ f: { a: i % 2 }, y: 50 - 10 * (i % 2) + ((i * 13) % 7) / 10, t: i, w: 0.25 }));
  const nul = { bias: 50, weights: { a: 0 } };
  const few = refitGateOn(keys, rows, nul, { lambda: 1, minGain: 0.02, minRows: 50, what: "weighted real trades" });
  expect(few.accepted).toBe(false);
  if (!few.accepted) expect(few.reason).toBe("only 25 weighted real trades, need 50");
  const ok = refitGateOn(keys, rows, nul, { lambda: 1, minGain: 0.02, minRows: 20 });
  expect(ok.accepted).toBe(true);
  // a model that is already right is not replaced
  if (ok.accepted) expect(refitGateOn(keys, rows, ok.params, { lambda: 1, minGain: 0.02, minRows: 20 }).accepted).toBe(false);
});
