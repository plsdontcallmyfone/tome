// The idea scorer: tome's own weights. Features come from the judges' rubric plus the idea's structure;
// the target is the realised outcome P of the idea's paper trade. v0 is a hand-set prior; refits are
// ridge regressions that only go live if they beat the active version on a later, unseen slice.
import type { Idea } from "@tome/core";
import { FEATURES, ITEMS, type Feature, type ItemKey } from "./manifest.ts";

export type Items = Record<ItemKey, number>; // 0..4 each
export interface LinearParams { bias: number; weights: Record<Feature, number> }

export function features(idea: Idea, items: Items): Record<Feature, number> {
  const f = {} as Record<Feature, number>;
  for (const k of ITEMS) f[k] = clamp((items[k] ?? 0) / 4, 0, 1);
  f.dated_catalyst = idea.catalysts.some((c) => c.date || c.window) ? 1 : 0;
  f.has_horizon = idea.horizonSecs ? 1 : 0;
  f.has_invalidation = idea.invalidation || idea.invalidationPrice !== undefined ? 1 : 0;
  f.mechanism_len = Math.min(idea.mechanism.length, 4) / 4;
  f.principle = idea.abstraction === "principle" ? 1 : 0;
  return f;
}

/** The prior as linear params: item weights rescaled so a perfect rubric scores 100. */
export function priorParams(prior: Record<Feature, number>): LinearParams {
  const sum = ITEMS.reduce((a, k) => a + (prior[k] ?? 0), 0) || 1;
  const weights = {} as Record<Feature, number>;
  for (const k of FEATURES) weights[k] = ((prior[k] ?? 0) * 100) / sum;
  return { bias: 0, weights };
}

export function predict(p: LinearParams, f: Record<Feature, number>): number {
  let y = p.bias;
  for (const k of FEATURES) y += (p.weights[k] ?? 0) * (f[k] ?? 0);
  return clamp(y, 0, 100);
}

/** Composite score: lean on quality while unproven, on results once resolved. alpha = 3 / (3 + n). */
export function composite(q: number, p: number | null, nResolved: number): number {
  if (p === null || nResolved <= 0) return q;
  const a = 3 / (3 + nResolved);
  return a * q + (1 - a) * p;
}

/**
 * Outcome score P (0..100) of a resolved paper trade.
 * - Excess return over the benchmark, in units of the market's typical move over the horizon, squashed: 50 = matched it.
 * - Brier skill on the stated confidence against the 0.25 coin-flip baseline.
 * Ideas without a stated confidence get no forecast part.
 */
export function outcomeP(x: { excessPct: number; dailyVolPct: number; horizonDays: number; confidence: number; confidenceStated: boolean; hit: boolean }) {
  const risk = Math.max(x.dailyVolPct * Math.sqrt(Math.max(x.horizonDays, 1 / 24)), 0.01);
  const z = x.excessPct / risk;
  const ret = 50 + 50 * Math.tanh(z / 2);
  const brier = (x.confidence - (x.hit ? 1 : 0)) ** 2;
  if (!x.confidenceStated) return { p: ret, brier, z };
  const skill = clamp(1 - brier / 0.25, -1, 1);
  return { p: 0.7 * ret + 0.3 * (50 + 50 * skill), brier, z };
}

export interface Row { f: Record<Feature, number>; y: number; t: number }

/** Ridge regression with an unpenalised intercept (closed form on centred data). */
export function fitRidge(rows: Row[], lambda: number): LinearParams {
  const n = rows.length, d = FEATURES.length;
  if (n < 2) throw new Error("need at least 2 rows");
  const X = rows.map((r) => FEATURES.map((k) => r.f[k] ?? 0));
  const y = rows.map((r) => r.y);
  const xm = FEATURES.map((_, j) => X.reduce((a, row) => a + row[j]!, 0) / n);
  const ym = y.reduce((a, b) => a + b, 0) / n;
  const A = Array.from({ length: d }, (_, i) => Array.from({ length: d }, (_, j) => (i === j ? lambda : 0)));
  const b = new Array(d).fill(0);
  for (let r = 0; r < n; r++) {
    const xc = X[r]!.map((v, j) => v - xm[j]!);
    const yc = y[r]! - ym;
    for (let i = 0; i < d; i++) {
      b[i] += xc[i]! * yc;
      for (let j = 0; j < d; j++) A[i]![j]! += xc[i]! * xc[j]!;
    }
  }
  const w = solve(A, b);
  const weights = {} as Record<Feature, number>;
  FEATURES.forEach((k, j) => (weights[k] = w[j]!));
  return { bias: ym - FEATURES.reduce((a, _, j) => a + xm[j]! * w[j]!, 0), weights };
}

function solve(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[piv]![c]!)) piv = r;
    [M[c], M[piv]] = [M[piv]!, M[c]!];
    const p = M[c]![c]!;
    if (Math.abs(p) < 1e-12) continue;
    for (let j = c; j <= n; j++) M[c]![j]! /= p;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r]![c]!;
      if (f) for (let j = c; j <= n; j++) M[r]![j]! -= f * M[c]![j]!;
    }
  }
  return M.map((row) => row[n]!);
}

function ranks(a: number[]): number[] {
  const idx = a.map((v, i) => [v, i] as const).sort((x, y) => x[0] - y[0]);
  const r = new Array(a.length).fill(0);
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1]![0] === idx[i]![0]) j++;
    for (let k = i; k <= j; k++) r[idx[k]![1]] = (i + j) / 2 + 1;
    i = j + 1;
  }
  return r;
}

export function spearman(a: number[], b: number[]): number {
  const ra = ranks(a), rb = ranks(b), n = a.length;
  const ma = ra.reduce((x, y) => x + y, 0) / n, mb = rb.reduce((x, y) => x + y, 0) / n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) { num += (ra[i]! - ma) * (rb[i]! - mb); da += (ra[i]! - ma) ** 2; db += (rb[i]! - mb) ** 2; }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

/**
 * Time-split refit gate: fit on the earliest 70%, compare against the active params on the latest 30%.
 * The candidate ships only if its holdout rank correlation beats the active one by at least minGain.
 */
export function refitGate(rows: Row[], active: LinearParams, opts: { lambda: number; minGain: number; minRows: number }) {
  if (rows.length < opts.minRows) return { accepted: false as const, reason: `only ${rows.length} resolved ideas, need ${opts.minRows}` };
  const sorted = [...rows].sort((a, b) => a.t - b.t);
  const cut = Math.floor(sorted.length * 0.7);
  const train = sorted.slice(0, cut), hold = sorted.slice(cut);
  const candidate = fitRidge(train, opts.lambda);
  const ys = hold.map((r) => r.y);
  const candRho = spearman(hold.map((r) => predict(candidate, r.f)), ys);
  const activeRho = spearman(hold.map((r) => predict(active, r.f)), ys);
  const metrics = { train: train.length, holdout: hold.length, candidateSpearman: candRho, activeSpearman: activeRho };
  if (candRho - activeRho < opts.minGain) return { accepted: false as const, reason: `holdout gain ${(candRho - activeRho).toFixed(3)} is below ${opts.minGain}`, metrics };
  return { accepted: true as const, params: fitRidge(sorted, opts.lambda), metrics };
}

function clamp(x: number, lo: number, hi: number) { return Math.min(hi, Math.max(lo, x)); }
