// Local embeddings (bge-small, 384-d). Runs on this machine; idea text never leaves tome for this.
import type { Idea } from "@tome/core";
import { manifest } from "./manifest.ts";

let extractor: Promise<any> | null = null;
async function ex() {
  extractor ??= import("@huggingface/transformers").then((t) => t.pipeline("feature-extraction", manifest().embed.model, { dtype: "fp32" }));
  return extractor;
}

export async function embed(texts: string[], asQuery = false): Promise<number[][]> {
  if (texts.length === 0) return [];
  const e = await ex();
  const input = asQuery ? texts.map((t) => manifest().embed.queryPrefix + t) : texts;
  const out = await e(input, { pooling: "cls", normalize: true });
  return (out.tolist() as number[][]).map((v) => v.map((x) => +x.toFixed(6)));
}

/** The text an idea is embedded and judged as. */
export function ideaText(title: string | null, i: Idea): string {
  const mech = i.mechanism.map((m) => `${m.cause} -> ${m.effect}`).join("; ");
  const cats = i.catalysts.map((c) => `${c.type}: ${c.desc}`).join("; ");
  const inst = i.instruments.map((x) => x.symbol).join(", ");
  const horizon = i.horizonSecs ? `Horizon: ${+(i.horizonSecs / 86400).toFixed(1)} days.` : "Horizon: none given.";
  const inval = i.invalidation || i.invalidationPrice !== undefined || i.invalidationMovePct !== undefined ? `Invalidation: ${[i.invalidation, i.invalidationPrice, i.invalidationMovePct !== undefined ? `${i.invalidationMovePct}% against` : undefined].filter((x) => x !== undefined).join(", ")}.` : "Invalidation: none given.";
  const target = i.target || i.targetPrice !== undefined ? `Target: ${[i.target, i.targetPrice].filter((x) => x !== undefined).join(", ")}.` : "";
  const conf = i.confidenceStated ? `Stated confidence: ${Math.round(i.confidence * 100)}%.` : "";
  return [title, i.thesis, `Direction: ${i.direction}.`, `Abstraction: ${i.abstraction}.`, mech && `Mechanism: ${mech}.`, cats && `Catalysts: ${cats}.`, inst && `Instruments: ${inst}.`, horizon, inval, target, conf].filter(Boolean).join(" ");
}

export function cosine(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * (b[i] ?? 0);
  return s; // both normalised
}
