// Royalty math, pure. Given the positions an account just closed and the ideas they cited, work out what
// share of the gain is credited to ideas, who is paid, and which citations pay nothing and why.
//
// Rules (docs/PLAN.md, anti-gaming):
// - only winning positions attribute, each by its share of the batch's profit times its citation weight;
// - no self-pay; a private idea is not payable; an idea created after the position opened pays nothing;
// - a merged duplicate pays the original it was merged into (the later author gets nothing);
// - an author earns only once enough of their own ideas have resolved;
// - a share of each payout passes up to parent ideas, level by level.
// A dropped citation is not charged to the payer: it lowers the attributed share instead.

export interface Cite { ideaId: string; w: number }
export interface ClosedPos { id: string; pnlUsd: number; openedAt: number; cites: Cite[] }
export interface IdeaInfo { id: string; authorId: string; createdAt: number; mergedInto: string | null; visibility: "public" | "private" }
export interface SplitCtx {
  payer: string;
  ideas: Map<string, IdeaInfo>;
  parents: Map<string, { parent: string; w: number }[]>;
  /** authors with enough resolved ideas to earn */
  established: Set<string>;
  /** share passed up to parents at each level (config royalty.lineage_lambda) */
  lambda: number;
  /** how many parent levels are paid (config royalty.lineage_levels) */
  levels: number;
}
export type DropReason = "unknown_idea" | "self_citation" | "private_idea" | "created_after_open" | "author_not_established";
/** `weight` is a fraction of the batch's gain; kept shares sum to `attributed`. */
export interface Share { ideaId: string; sourceIdea: string; payee: string; level: number; weight: number }
export interface Dropped { ideaId: string | null; sourceIdea: string; reason: DropReason; weight: number }
export interface SplitResult { attributed: number; shares: Share[]; dropped: Dropped[] }

/** The idea a citation finally pays: follow merged_into to the original. */
export function original(id: string, ideas: Map<string, IdeaInfo>): IdeaInfo | null {
  let cur = ideas.get(id) ?? null;
  for (let hop = 0; cur && cur.mergedInto && hop < 8; hop++) cur = ideas.get(cur.mergedInto) ?? null;
  return cur;
}

function whyNot(i: IdeaInfo | null, ctx: SplitCtx, openedAt: number | null): DropReason | null {
  if (!i) return "unknown_idea";
  if (i.authorId === ctx.payer) return "self_citation";
  if (i.visibility !== "public") return "private_idea";
  if (openedAt !== null && i.createdAt > openedAt) return "created_after_open";
  if (!ctx.established.has(i.authorId)) return "author_not_established";
  return null;
}

export function split(positions: ClosedPos[], ctx: SplitCtx): SplitResult {
  const winners = positions.filter((p) => p.pnlUsd > 0);
  const total = winners.reduce((s, p) => s + p.pnlUsd, 0);
  const shares = new Map<string, Share>();
  const dropped: Dropped[] = [];
  const add = (ideaId: string, sourceIdea: string, payee: string, level: number, weight: number) => {
    if (weight <= 0) return;
    const k = `${ideaId}|${sourceIdea}|${level}`;
    const cur = shares.get(k);
    if (cur) cur.weight += weight; else shares.set(k, { ideaId, sourceIdea, payee, level, weight });
  };
  // pay `weight` to an idea, passing lambda of it up to its payable parents while levels remain
  const pay = (idea: IdeaInfo, sourceIdea: string, weight: number, level: number, seen: Set<string>) => {
    const ups = level < ctx.levels
      ? (ctx.parents.get(idea.id) ?? [])
          .map((p) => ({ idea: original(p.parent, ctx.ideas), w: p.w }))
          .filter((p): p is { idea: IdeaInfo; w: number } => p.idea !== null && p.w > 0 && !seen.has(p.idea.id) && whyNot(p.idea, ctx, null) === null)
      : [];
    const wsum = ups.reduce((s, p) => s + p.w, 0);
    if (ups.length === 0 || wsum <= 0 || ctx.lambda <= 0) return add(idea.id, sourceIdea, idea.authorId, level, weight);
    const up = weight * ctx.lambda;
    add(idea.id, sourceIdea, idea.authorId, level, weight - up);
    const next = new Set(seen).add(idea.id);
    for (const p of ups) pay(p.idea, sourceIdea, (up * p.w) / wsum, level + 1, next);
  };

  if (total > 0) {
    for (const p of winners) {
      const wsum = p.cites.reduce((s, c) => s + Math.max(0, c.w), 0);
      const scale = wsum > 1 ? 1 / wsum : 1; // citation weights never credit more than the whole position
      for (const c of p.cites) {
        const weight = (p.pnlUsd / total) * Math.max(0, c.w) * scale;
        if (weight <= 0) continue;
        const target = original(c.ideaId, ctx.ideas);
        const why = whyNot(target, ctx, p.openedAt);
        if (why) { dropped.push({ ideaId: target?.id ?? null, sourceIdea: c.ideaId, reason: why, weight }); continue; }
        pay(target!, c.ideaId, weight, 0, new Set());
      }
    }
  }
  const out = [...shares.values()];
  return { attributed: Math.min(1, out.reduce((s, x) => s + x.weight, 0)), shares: out, dropped };
}

/** Only profit above the account's high-water mark pays. Returns the gain and the new marks. */
export function gainAbove(state: { realizedUsd: number; hwmUsd: number }, batchPnlUsd: number): { gainUsd: number; realizedUsd: number; hwmUsd: number } {
  const realizedUsd = state.realizedUsd + batchPnlUsd;
  const gainUsd = Math.max(0, realizedUsd - state.hwmUsd);
  return { gainUsd, realizedUsd, hwmUsd: Math.max(state.hwmUsd, realizedUsd) };
}

/** Split an integer amount (lamports, micro USDC) across weights; the remainder goes to the largest share. */
export function allot(total: bigint, weights: number[]): bigint[] {
  const sum = weights.reduce((s, w) => s + w, 0);
  if (total <= 0n || sum <= 0) return weights.map(() => 0n);
  const SCALE = 1_000_000_000_000n;
  const parts = weights.map((w) => (total * BigInt(Math.floor((w / sum) * 1e12))) / SCALE);
  const left = total - parts.reduce((s, x) => s + x, 0n);
  if (left > 0n) {
    let top = 0;
    for (let i = 1; i < weights.length; i++) if (weights[i]! > weights[top]!) top = i;
    parts[top] = parts[top]! + left;
  }
  return parts;
}

export interface PayerRow { payee: string; payer: string; amount: bigint }
/**
 * One payer may be at most `capBps` of what an author receives in an epoch. The cap only applies once the
 * author has `minPayers` distinct payers: with fewer, no split can satisfy it and every payout would be cut
 * to nothing. Returns the amount each (payee, payer) keeps; the rest is cut.
 */
export function capPayers(rows: PayerRow[], capBps: number, minPayers: number): { payee: string; payer: string; kept: bigint; cut: bigint }[] {
  const byPayee = new Map<string, Map<string, bigint>>();
  for (const r of rows) {
    const m = byPayee.get(r.payee) ?? new Map<string, bigint>();
    m.set(r.payer, (m.get(r.payer) ?? 0n) + r.amount);
    byPayee.set(r.payee, m);
  }
  const out: { payee: string; payer: string; kept: bigint; cut: bigint }[] = [];
  for (const [payee, payers] of byPayee) {
    const kept = new Map(payers);
    if (payers.size >= minPayers && capBps < 10_000) {
      // shrink the over-cap payers until the totals stop moving (each pass can only lower the total)
      for (let pass = 0; pass < 64; pass++) {
        const total = [...kept.values()].reduce((s, x) => s + x, 0n);
        const cap = (total * BigInt(capBps)) / 10_000n;
        let changed = false;
        for (const [payer, amt] of kept) if (amt > cap) { kept.set(payer, cap); changed = true; }
        if (!changed) break;
      }
    }
    for (const [payer, amt] of payers) out.push({ payee, payer, kept: kept.get(payer)!, cut: amt - kept.get(payer)! });
  }
  return out;
}
