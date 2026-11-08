// Idea memory: rank = similarity x quality x freshness, with a share of slots kept for unproven ideas
// so new authors get tested. Pure functions; services/ideas loads the candidates.
import { cosine } from "./embed.ts";

export interface Candidate { id: string; embedding: number[]; s: number | null; resolved: boolean; createdAt: Date }
export interface Ranked { id: string; similarity: number; rank: number; explore: boolean }

export function rankIdeas(query: number[], cands: Candidate[], opts: { limit: number; exploreShare: number; halfLifeDays: number; now?: Date; minSimilarity?: number }): Ranked[] {
  const now = (opts.now ?? new Date()).getTime();
  const minSim = opts.minSimilarity ?? 0.55;
  const scored = cands
    .map((c) => {
      const similarity = cosine(query, c.embedding);
      const ageDays = Math.max(0, (now - c.createdAt.getTime()) / 86400e3);
      const fresh = Math.pow(0.5, ageDays / opts.halfLifeDays);
      const quality = 0.5 + (c.s ?? 50) / 200; // 0.5..1
      return { c, similarity, rank: similarity * quality * (0.5 + 0.5 * fresh) };
    })
    .filter((x) => x.similarity >= minSim);
  const nExplore = Math.max(0, Math.round(opts.limit * opts.exploreShare));
  const proven = scored.filter((x) => x.c.resolved).sort((a, b) => b.rank - a.rank);
  const fresh = scored.filter((x) => !x.c.resolved).sort((a, b) => b.similarity - a.similarity);
  const out: Ranked[] = [];
  const take = (x: (typeof scored)[number], explore: boolean) => out.push({ id: x.c.id, similarity: +x.similarity.toFixed(4), rank: +x.rank.toFixed(4), explore });
  // exploration slots go to the most similar unproven ideas; the rest by full rank across everything
  for (const x of fresh.slice(0, nExplore)) take(x, true);
  const used = new Set(out.map((o) => o.id));
  const rest = [...proven, ...fresh.slice(nExplore)].sort((a, b) => b.rank - a.rank);
  for (const x of rest) { if (out.length >= opts.limit) break; if (!used.has(x.c.id)) take(x, false); }
  return out.sort((a, b) => b.rank - a.rank);
}
