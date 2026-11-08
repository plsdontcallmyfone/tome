// Figures an idea may not invent. Ported from ~/x-agents/src/guards.mjs (unsupportedFigures).
// A figure is money, a percentage, a multiple, a decimal or anything with 3+ digits; small counts and
// years are free.
const FIGURE_RE = /[$€£]\s?\d[\d,.]*\s?[kmbt]?\b|\d[\d,.]*\s?(?:%|x\b|bps\b|[kmbt]\b)|\b\d{1,3}(?:,\d{3})+\b|\b\d+\.\d+\b|\b\d{3,}\b/gi;
const core = (f: string) => f.toLowerCase().replace(/[$€£\s,]/g, "");

export function unsupportedFigures(text: string, sourceText: string): string[] {
  const source = sourceText.toLowerCase().replace(/[\s,]/g, "");
  return [...new Set(text.match(FIGURE_RE) ?? [])].filter((f) => {
    const c = core(f);
    if (/^(19|20)\d\d$/.test(c)) return false;
    const digits = c.replace(/[^\d.]/g, "");
    return !source.includes(c) && !source.includes(digits);
  });
}

/** A number field is kept only if the source contains it (as written or as plain digits). */
export function numberInSource(n: number, sourceText: string): boolean {
  const source = sourceText.toLowerCase().replace(/[\s,$]/g, "");
  const forms = new Set([String(n), n.toFixed(0), n.toFixed(1), n.toFixed(2), String(+n.toPrecision(4))]);
  return [...forms].some((f) => source.includes(f.replace(/\.0+$/, "")) || source.includes(f));
}
