// Eval check: is every figure in the answer backed by the prompt or a tool result? Compares values,
// not strings: "$11.4M" matches 11423456, rounding to the shown precision is fine ("$75,900" for 75905.5),
// and so is one step of arithmetic on traced numbers:
// - a unit conversion of one number (per hour to per day or year, fraction to percent);
// - a product or quotient of two numbers (margin x leverage, size x price, a ratio shown as 4.5x),
//   also as a percent (a / b x 100) or a percent change ((a - b) / b x 100);
// - a sum or difference, or a move of N%, between a number and one the user gave (a 5% stop level).
// Sums and differences of two tool numbers are not accepted: with hundreds of numbers almost any
// integer is the difference of two of them, so that would trace everything.
const FIG = /[-+]?[$]?\d[\d,]*(?:\.\d+)?\s?(?:%|[kKmMbB]\b|bps\b|x\b)?/g;
/** Fixed unit conversions: per hour to per day (24), per 8 h, per year (8760); fraction to percent and both at once. */
const CONSTS = [1, 8, 24, 100, 365, 8760, 1 / 24, 0.01, 1000, 2400, 876000, 3600, 1 / 3600];
/** Above this many source numbers the pairwise search keeps the first ones only (it is quadratic). */
const PAIR_CAP = 1500;

export function sourceNumbers(text: string): number[] {
  const out = new Set<number>();
  for (const m of text.matchAll(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g)) { const v = Number(m[0]); if (Number.isFinite(v)) out.add(v); }
  return [...out];
}

export function parseFig(f: string): { v: number; decimals: number; pct: boolean; tol: number; sig: number } | null {
  const s = f.replace(/[$,\s+]/g, "");
  const m = s.match(/^(-?\d+(?:\.\d+)?)(%|k|m|b|bps|x)?$/i);
  if (!m) return null;
  const unit = (m[2] ?? "").toLowerCase();
  const mult = { k: 1e3, m: 1e6, b: 1e9 }[unit as "k" | "m" | "b"] ?? 1;
  const [whole, frac = ""] = m[1]!.replace("-", "").split(".");
  const decimals = frac.length;
  // the last digit shown sets the precision: 1.5M is to 0.1M. Trailing zeros of a whole number of four or
  // more digits are read as rounding, keeping two significant digits ("$75,900" traces 75,905.5; "100" is exact)
  const zeros = decimals === 0 && whole!.length >= 4 ? whole!.length - whole!.replace(/0+$/, "").length : 0;
  const step = decimals > 0 ? Math.pow(10, -decimals) : Math.pow(10, Math.min(zeros, whole!.length - 2));
  const sig = (whole + frac).replace(/^0+/, "").replace(decimals === 0 ? /0+$/ : /$^/, "").length;
  return { v: Math.abs(Number(m[1]) * mult), decimals, pct: unit === "%", tol: (step * mult) / 2 + 1e-9, sig };
}

const close = (a: number, b: number, tol: number) => Math.abs(Math.abs(a) - Math.abs(b)) <= tol;

/** Whether value v (shown with tolerance tol) is one source number, or one step of arithmetic from them. */
export function traced(v: number, tol: number, user: number[], all: number[], sig = 3): boolean {
  const ok = (x: number) => Number.isFinite(x) && close(x, v, tol);
  // 1) a source number as is, or converted by a fixed unit
  for (const s of all) for (const c of CONSTS) if (ok(s * c)) return true;
  // 2) a number and one the user gave: sums, differences, products, quotients and moves of N%
  for (const a of all) for (const u of user) {
    if (ok(a * u) || ok(a / u) || ok(a - u) || ok(u - a) || ok(a + u) || ok(a * (1 - u / 100)) || ok(a * (1 + u / 100)) || ok((a * u) / 100)) return true;
  }
  // 3) two traced numbers multiplied or divided, also as a percent or a percent change. Only for figures with
  // three or more significant digits: a short round figure (15, 3%) matches some pair by chance
  if (sig < 3) return false;
  const pool = all.length > PAIR_CAP ? all.slice(0, PAIR_CAP) : all;
  for (let i = 0; i < pool.length; i++) {
    const a = pool[i]!;
    for (let j = 0; j < pool.length; j++) {
      const b = pool[j]!;
      if (j > i && ok(a * b)) return true;
      if (i === j || b === 0) continue;
      const q = a / b;
      if (ok(q) || ok(q * 100) || ok((q - 1) * 100) || ok(q * 24) || ok(q * 365)) return true;
    }
  }
  return false;
}

/** prompt: the user's words plus the model's own tool inputs (its chosen parameters); tools: tool results. */
export function untraced(answer: string, prompt: string, tools = ""): string[] {
  const user = sourceNumbers(prompt).filter((x) => x !== 0);
  const all = [...new Set([...user, ...sourceNumbers(tools).filter((x) => x !== 0)])];
  const bad: string[] = [];
  for (const raw of new Set(answer.match(FIG) ?? [])) {
    const f = raw.trim();
    const p = parseFig(f);
    if (!p) continue;
    const digits = f.replace(/[^\d]/g, "");
    if (p.v < 10 && !p.pct && p.decimals === 0) continue;          // small counts
    if (/^(19|20)\d\d$/.test(digits) && !/[$%.,]/.test(f)) continue; // years
    if (!traced(p.v, p.tol, user, all, p.sig)) bad.push(f);
  }
  return bad;
}
