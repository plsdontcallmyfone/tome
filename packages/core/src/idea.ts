// An idea distilled from an opted-in chat. Scored before the outcome (judges) and after it
// (paper trade + forecast). See docs/PLAN.md "Idea scoring, attribution and rewards".
import { z } from "zod";

export const CatalystType = z.enum(["macro_print", "central_bank", "earnings", "unlock", "listing", "governance", "flow", "narrative", "regulatory", "geopolitical", "weather", "sports", "other"]);

export const Idea = z.object({
  thesis: z.string().min(10),
  mechanism: z.array(z.object({ cause: z.string(), effect: z.string(), evidence: z.array(z.string()).default([]) })).min(1),
  catalysts: z.array(z.object({ desc: z.string(), type: CatalystType, date: z.string().optional(), window: z.string().optional(), confirmableBy: z.string().optional() })).default([]),
  instruments: z.array(z.object({ venue: z.enum(["hyperliquid", "solana", "polymarket", "any"]), symbol: z.string() })).default([]),
  direction: z.enum(["long", "short", "yes", "no", "neutral"]),
  horizonSecs: z.number().int().positive().optional(),
  invalidation: z.string().optional(),
  invalidationPrice: z.number().optional(),
  invalidationMovePct: z.number().positive().optional(), // wrong if price moves this % against the idea from entry
  target: z.string().optional(),
  targetPrice: z.number().optional(),
  targetMovePct: z.number().positive().optional(), // done if price moves this % with the idea from entry
  confidence: z.number().min(0).max(1),
  confidenceStated: z.boolean(), // false when the distiller inferred it
  abstraction: z.enum(["trade", "principle"]),
});
export type Idea = z.infer<typeof Idea>;

/** Ideas without an invalidation or a horizon cannot be paper traded or forecast-scored. */
export function isFalsifiable(i: Idea): boolean {
  return Boolean(i.horizonSecs && (i.invalidation || i.invalidationPrice !== undefined || i.invalidationMovePct !== undefined));
}
