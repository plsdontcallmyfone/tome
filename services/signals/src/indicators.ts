// Indicator math on candles, oldest first. Standard definitions (Wilder for RSI and ATR, 2 / (n + 1) EMA).
export interface Candle { t: number; o: number; h: number; l: number; c: number; v: number }

const need = (have: number, want: number) => { if (have < want) throw new Error(`need ${want} candles, have ${have}`); };

export function sma(xs: number[], n: number): number {
  need(xs.length, n);
  return xs.slice(-n).reduce((a, b) => a + b, 0) / n;
}

/** Every EMA value from index n - 1 on, seeded with the SMA of the first n. */
export function emaSeries(xs: number[], n: number): number[] {
  need(xs.length, n);
  const k = 2 / (n + 1);
  let e = xs.slice(0, n).reduce((a, b) => a + b, 0) / n;
  const out = [e];
  for (let i = n; i < xs.length; i++) { e = xs[i]! * k + e * (1 - k); out.push(e); }
  return out;
}
export const ema = (xs: number[], n: number) => emaSeries(xs, n).at(-1)!;

export function rsi(closes: number[], period: number): number {
  need(closes.length, period + 1);
  let gain = 0, loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i]! - closes[i - 1]!;
    if (d >= 0) gain += d; else loss -= d;
  }
  let ag = gain / period, al = loss / period;
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i]! - closes[i - 1]!;
    ag = (ag * (period - 1) + Math.max(d, 0)) / period;
    al = (al * (period - 1) + Math.max(-d, 0)) / period;
  }
  return al === 0 ? 100 : 100 - 100 / (1 + ag / al);
}

export function macd(closes: number[], fast = 12, slow = 26, signal = 9): { macd: number; signal: number; hist: number } {
  if (fast >= slow) throw new Error("macd fast must be shorter than slow");
  need(closes.length, slow + signal);
  const f = emaSeries(closes, fast), s = emaSeries(closes, slow);
  // align: f starts at index fast - 1, s at slow - 1
  const line = s.map((v, i) => f[i + (slow - fast)]! - v);
  const sig = ema(line, signal);
  const m = line.at(-1)!;
  return { macd: m, signal: sig, hist: m - sig };
}

export function bbands(closes: number[], n = 20, mult = 2): { upper: number; middle: number; lower: number; pctb: number } {
  need(closes.length, n);
  const w = closes.slice(-n);
  const mid = w.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(w.reduce((a, b) => a + (b - mid) ** 2, 0) / n);
  const upper = mid + mult * sd, lower = mid - mult * sd;
  return { upper, middle: mid, lower, pctb: upper === lower ? 0.5 : (closes.at(-1)! - lower) / (upper - lower) };
}

export function atr(candles: Candle[], n = 14): number {
  need(candles.length, n + 1);
  const tr: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i]!, pc = candles[i - 1]!.c;
    tr.push(Math.max(c.h - c.l, Math.abs(c.h - pc), Math.abs(c.l - pc)));
  }
  let a = tr.slice(0, n).reduce((x, y) => x + y, 0) / n;
  for (let i = n; i < tr.length; i++) a = (a * (n - 1) + tr[i]!) / n;
  return a;
}
