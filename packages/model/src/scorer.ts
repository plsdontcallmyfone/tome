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

export interface Row { f: Record<Feature, number>; y: number; t: number; w?: number }

/** A row for any linear model: named features, a target, a time, and an optional weight (default 1). */
export interface RowOf<K extends string> { f: Partial<Record<K, number>>; y: number; t: number; w?: number }
export interface LinearParamsOf<K extends string> { bias: number; weights: Record<K, number> }

/**
 * Ridge regression over any named feature list, with an unpenalised intercept (closed form on centred
 * data). Rows may carry a weight; a weight of 0 leaves the row out, and unweighted rows count as 1.
 */
export function fitRidgeOn<K extends string>(keys: readonly K[], rows: RowOf<K>[], lambda: number): LinearParamsOf<K> {
  const used = rows.filter((r) => (r.w ?? 1) > 0);
  const n = used.length, d = keys.length;
  if (n < 2) throw new Error("need at least 2 rows");
  const X = used.map((r) => keys.map((k) => r.f[k] ?? 0));
  const y = used.map((r) => r.y);
  const w = used.map((r) => r.w ?? 1);
  const W = w.reduce((a, b) => a + b, 0);
  const xm = keys.map((_, j) => X.reduce((a, row, r) => a + w[r]! * row[j]!, 0) / W);
  const ym = y.reduce((a, b, r) => a + w[r]! * b, 0) / W;
  const A = Array.from({ length: d }, (_, i) => Array.from({ length: d }, (_, j) => (i === j ? lambda : 0)));
  const b = new Array(d).fill(0);
  for (let r = 0; r < n; r++) {
    const xc = X[r]!.map((v, j) => v - xm[j]!);
    const yc = y[r]! - ym;
    for (let i = 0; i < d; i++) {
      b[i] += w[r]! * xc[i]! * yc;
      for (let j = 0; j < d; j++) A[i]![j]! += w[r]! * xc[i]! * xc[j]!;
    }
  }
  const sol = solve(A, b);
  const weights = {} as Record<K, number>;
  keys.forEach((k, j) => (weights[k] = sol[j]!));
  return { bias: ym - keys.reduce((a, _, j) => a + xm[j]! * sol[j]!, 0), weights };
}

export function predictOn<K extends string>(keys: readonly K[], p: LinearParamsOf<K>, f: Partial<Record<K, number>>): number {
  let y = p.bias;
  for (const k of keys) y += (p.weights[k] ?? 0) * (f[k] ?? 0);
  return y;
}

/** Ridge regression for the idea scorer's features. */
export function fitRidge(rows: Row[], lambda: number): LinearParams {
  return fitRidgeOn(FEATURES, rows, lambda);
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
 * Time-split refit gate for any linear model: fit on the earliest 70%, compare against the active params
 * on the latest 30%. The candidate ships only if its holdout rank correlation beats the active one by at
 * least minGain. minRows counts weight (a row of weight 0.5 is half a row), so low-trust data cannot
 * trigger a fit on its own. `what` names the rows in the refusal text.
 */
export function refitGateOn<K extends string>(
  keys: readonly K[], rows: RowOf<K>[], active: LinearParamsOf<K>,
  opts: { lambda: number; minGain: number; minRows: number; what?: string; predict?: (p: LinearParamsOf<K>, f: Partial<Record<K, number>>) => number },
) {
  const pred = opts.predict ?? ((p, f) => predictOn(keys, p, f));
  const live = rows.filter((r) => (r.w ?? 1) > 0);
  const weight = live.reduce((a, r) => a + (r.w ?? 1), 0);
  const shown = Number.isInteger(weight) ? String(weight) : weight.toFixed(1);
  if (weight < opts.minRows) return { accepted: false as const, reason: `only ${shown} ${opts.what ?? "rows"}, need ${opts.minRows}` };
  const sorted = [...live].sort((a, b) => a.t - b.t);
  const cut = Math.floor(sorted.length * 0.7);
  const train = sorted.slice(0, cut), hold = sorted.slice(cut);
  const candidate = fitRidgeOn(keys, train, opts.lambda);
  const ys = hold.map((r) => r.y);
  const candRho = spearman(hold.map((r) => pred(candidate, r.f)), ys);
  const activeRho = spearman(hold.map((r) => pred(active, r.f)), ys);
  const metrics = { train: train.length, holdout: hold.length, candidateSpearman: candRho, activeSpearman: activeRho };
  if (candRho - activeRho < opts.minGain) return { accepted: false as const, reason: `holdout gain ${(candRho - activeRho).toFixed(3)} is below ${opts.minGain}`, metrics };
  return { accepted: true as const, params: fitRidgeOn(keys, sorted, opts.lambda), metrics };
}

/** The idea scorer's gate (see refitGateOn). */
export function refitGate(rows: Row[], active: LinearParams, opts: { lambda: number; minGain: number; minRows: number }) {
  return refitGateOn(FEATURES, rows, active, { ...opts, what: "resolved ideas", predict: (p, f) => predict(p as LinearParams, f as Record<Feature, number>) });
}

function clamp(x: number, lo: number, hi: number) { return Math.min(hi, Math.max(lo, x)); }
