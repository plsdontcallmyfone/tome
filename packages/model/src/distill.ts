// Distil a conversation into the user's trade ideas (Claude with a JSON schema), then strip any figure
// the conversation does not contain.
import { Idea, CatalystType } from "@tome/core";
import { anthropic, claudeModel } from "./llm.ts";
import { manifest } from "./manifest.ts";
import { numberInSource, unsupportedFigures } from "./guards.ts";

const str = { type: "string" };
const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["ideas"],
  properties: {
    ideas: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "thesis", "mechanism", "catalysts", "instruments", "direction", "confidence", "confidenceStated", "abstraction"],
        properties: {
          title: str,
          thesis: str,
          mechanism: { type: "array", items: { type: "object", additionalProperties: false, required: ["cause", "effect"], properties: { cause: str, effect: str } } },
          catalysts: { type: "array", items: { type: "object", additionalProperties: false, required: ["desc", "type"], properties: { desc: str, type: { type: "string", enum: CatalystType.options }, date: str, window: str, confirmableBy: str } } },
          instruments: { type: "array", items: { type: "object", additionalProperties: false, required: ["venue", "symbol"], properties: { venue: { type: "string", enum: ["hyperliquid", "solana", "polymarket", "any"] }, symbol: str } } },
          direction: { type: "string", enum: ["long", "short", "yes", "no", "neutral"] },
          horizonHours: { type: "number" },
          invalidation: str,
          invalidationPrice: { type: "number" },
          invalidationMovePct: { type: "number" },
          target: str,
          targetPrice: { type: "number" },
          targetMovePct: { type: "number" },
          confidence: { type: "number" },
          confidenceStated: { type: "boolean" },
          abstraction: { type: "string", enum: ["trade", "principle"] },
        },
      },
    },
  },
} as const;

export interface Distilled { title: string; idea: Idea; dropped: string[] }

/** Turn raw input (from distill or from the save_idea tool) into a valid Idea, keeping only supported figures. */
export function sanitize(raw: any, source: string): Distilled | { error: string } {
  const dropped: string[] = [];
  const keepNum = (k: string) => {
    if (raw[k] === undefined) return undefined;
    if (numberInSource(raw[k], source)) return raw[k];
    dropped.push(`${k} ${raw[k]}`);
    return undefined;
  };
  const cleanText = (s: string | undefined, k: string) => {
    if (!s) return s;
    const bad = unsupportedFigures(s, source);
    if (bad.length) dropped.push(`${k}: ${bad.join(", ")}`);
    return bad.length ? undefined : s;
  };
  const horizonHours = raw.horizonHours ?? (raw.horizonSecs ? raw.horizonSecs / 3600 : undefined);
  const candidate = {
    thesis: raw.thesis,
    mechanism: (raw.mechanism ?? []).map((m: any) => ({ cause: m.cause, effect: m.effect, evidence: [] })),
    catalysts: (raw.catalysts ?? []).map((c: any) => ({ desc: c.desc, type: c.type, date: c.date || undefined, window: c.window || undefined, confirmableBy: c.confirmableBy || undefined })),
    instruments: raw.instruments ?? [],
    direction: raw.direction,
    horizonSecs: horizonHours ? Math.round(horizonHours * 3600) : undefined,
    invalidation: cleanText(raw.invalidation, "invalidation"),
    invalidationPrice: keepNum("invalidationPrice"),
    invalidationMovePct: keepNum("invalidationMovePct"),
    target: cleanText(raw.target, "target"),
    targetPrice: keepNum("targetPrice"),
    targetMovePct: keepNum("targetMovePct"),
    confidence: Math.min(1, Math.max(0, raw.confidence ?? 0.6)),
    confidenceStated: Boolean(raw.confidenceStated),
    abstraction: raw.abstraction ?? "trade",
  };
  const thesisBad = unsupportedFigures(candidate.thesis ?? "", source);
  if (thesisBad.length) return { error: `the thesis uses figures the conversation does not contain: ${thesisBad.join(", ")}` };
  const p = Idea.safeParse(candidate);
  if (!p.success) return { error: p.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
  return { title: String(raw.title ?? candidate.thesis).slice(0, 80), idea: p.data, dropped };
}

export async function distill(transcript: string): Promise<{ ideas: Distilled[]; rejected: string[] }> {
  const m = manifest();
  const res: any = await anthropic().messages.create({
    model: claudeModel(m.distill.model),
    max_tokens: 8000,
    system: m.prompts.distill,
    output_config: { effort: m.distill.effort, format: { type: "json_schema", schema: SCHEMA } },
    messages: [{ role: "user", content: `<conversation>\n${transcript}\n</conversation>` }],
  } as any);
  if (res.stop_reason === "refusal") return { ideas: [], rejected: ["refused"] };
  const text = res.content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
  const parsed = JSON.parse(text) as { ideas: any[] };
  const ideas: Distilled[] = [], rejected: string[] = [];
  for (const raw of parsed.ideas ?? []) {
    const s = sanitize(raw, transcript);
    if ("error" in s) rejected.push(s.error); else ideas.push(s);
  }
  return { ideas, rejected };
}
