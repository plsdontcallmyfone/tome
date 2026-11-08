// Eval check: is every figure in the answer backed by the prompt or a tool result? Compares values,
// not strings: "$11.4M" matches 11423456, rounding to the shown precision is fine, and so is one step of
// arithmetic on two source numbers (margin x leverage, distance to a level, per-hour to per-day).
const FIG = /[-+]?[$]?\d[\d,]*(?:\.\d+)?\s?(?:%|[kKmMbB]\b|bps\b|x\b)?/g;
const CONSTS = [1, 24, 100, 365, 8760, 1 / 24, 0.01, 1000];

export function sourceNumbers(text: string): number[] {
  const out = new Set<number>();
  for (const m of text.matchAll(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g)) { const v = Number(m[0]); if (Number.isFinite(v)) out.add(v); }
  return [...out];
}

function parseFig(f: string): { v: number; decimals: number; pct: boolean } | null {
  const s = f.replace(/[$,\s+]/g, "");
  const m = s.match(/^(-?\d+(?:\.\d+)?)(%|k|m|b|bps|x)?$/i);
  if (!m) return null;
  const mult = { k: 1e3, m: 1e6, b: 1e9 }[(m[2] ?? "").toLowerCase() as "k" | "m" | "b"] ?? 1;
  const decimals = (m[1]!.split(".")[1] ?? "").length;
  return { v: Math.abs(Number(m[1]) * mult), decimals, pct: m[2] === "%" };
}

const close = (a: number, b: number, tol: number) => Math.abs(Math.abs(a) - Math.abs(b)) <= tol;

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
    // tolerance: half a unit of the last digit shown (scaled by k/M/B), so only rounding is forgiven
    const scale = /b$/i.test(f.replace(/[\s,]/g, "")) ? 1e9 : /m$/i.test(f.replace(/[\s,]/g, "")) ? 1e6 : /k$/i.test(f.replace(/[\s,]/g, "")) ? 1e3 : 1;
    const tol = (Math.pow(10, -p.decimals) * scale) / 2 + 1e-9;
    const ok = (x: number) => close(x, p.v, tol);
    // 1) a source number as is, or converted by a fixed unit (per hour to per day/year, fraction to %)
    let found = all.some((s) => CONSTS.some((c) => ok(s * c)));
    // 2) one step of arithmetic between a source number and a number the user gave (margin x leverage, a 5% stop level)
    if (!found) {
      outer: for (const a of all) for (const u of user) {
        const near = (x: number) => Math.abs(x - p.v) <= Math.max(tol, p.v * 0.001);
        if (near(a * (1 - u / 100)) || near(a * (1 + u / 100)) || near((a * u) / 100)) { found = true; break outer; }
        if (ok(a * u) || ok(a / u) || ok(a - u) || ok(a + u) || ok(a * (1 - u / 100)) || ok(a * (1 + u / 100)) || ok((a * u) / 100)) { found = true; break outer; }
      }
    }
    if (!found) bad.push(f);
  }
  return bad;
}
