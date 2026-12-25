// The tome-1 version manifest: everything that changes the model's behaviour, pinned and hashed.
// Bump the version file (versions/tome-1.x.json) and run the evals before shipping a change.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), "utf8");
/** A prompt as the model reads it: HTML comments (notes for whoever edits the file) are taken out. */
export const promptText = (raw: string) => raw.replace(/<!--[\s\S]*?-->\n?/g, "").trim();

export type ItemKey = "falsifiability" | "causal_depth" | "catalyst" | "abstraction" | "novelty" | "consistency" | "expression";
export const ITEMS: ItemKey[] = ["falsifiability", "causal_depth", "catalyst", "abstraction", "novelty", "consistency", "expression"];
export const FEATURES = [...ITEMS, "dated_catalyst", "has_horizon", "has_invalidation", "mechanism_len", "principle"] as const;
export type Feature = (typeof FEATURES)[number];

export interface Manifest {
  version: string;
  released: string;
  claude: { model: string; effort: "low" | "medium" | "high"; /** output cap per chat step (thinking included); 32000 when absent */ maxTokens?: number };
  distill: { model: string; effort: "low" | "medium" | "high" };
  judges: { id: string; provider: "anthropic" | "openrouter"; model: string }[];
  embed: { model: string; dim: number; queryPrefix: string };
  retrieval: { freshnessHalfLifeDays: number; exploreShare: number; limit: number };
  scorer: { version: string; note: string; minResolvedToFit: number; minHoldoutGain: number; ridgeLambda: number; prior: Record<Feature, number> };
  betas: { shrinkK: number; minN: number; horizonsH: number[] };
  papertrade: { slippageBps: number; defaultHorizonDays: number; maxHorizonDays: number };
  note?: string;
}

export const CURRENT = process.env.TOME_MODEL_VERSION ?? "tome-1.3";

let cached: (Manifest & { prompts: { chat: string; distill: string; judge: string; browser: string }; hash: string }) | null = null;
export function manifest() {
  if (cached) return cached;
  const raw = read(`versions/${CURRENT}.json`);
  const m = JSON.parse(raw) as Manifest;
  const prompts = { chat: promptText(read("prompts/chat.md")), distill: promptText(read("prompts/distill.md")), judge: promptText(read("prompts/judge.md")), browser: promptText(read("prompts/browser.md")) };
  const hash = crypto.createHash("sha256").update(raw).update(prompts.chat).update(prompts.distill).update(prompts.judge).update(prompts.browser).digest("hex").slice(0, 12);
  cached = { ...m, prompts, hash };
  return cached;
}
