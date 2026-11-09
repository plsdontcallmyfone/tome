// The two model calls of a tick: the decision (tome-1's Claude core, structured output) and the citation
// checker (a cheaper model). Idea text always goes in as quoted data between tags.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { AgentDecision } from "@tome/core";
import { config } from "@tome/db";
import { anthropic, claudeModel, manifest } from "@tome/model";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), "utf8").trim();
let prompts: { decide: string; check: string; hash: string } | null = null;
export function agentPrompts() {
  if (prompts) return prompts;
  const decide = read("prompts/decide.md"), check = read("prompts/check.md");
  prompts = { decide, check, hash: crypto.createHash("sha256").update(decide).update(check).digest("hex").slice(0, 8) };
  return prompts;
}
/** What produced a tick: the tome-1 version plus the hash of the agent prompts. */
export const agentVersion = () => `${manifest().version}+agent-${agentPrompts().hash}`;

export interface ModelUsage { model: string; input_tokens: number; output_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number }
const usageOf = (model: string, u: any): ModelUsage => ({
  model, input_tokens: u?.input_tokens ?? 0, output_tokens: u?.output_tokens ?? 0,
  cache_read_input_tokens: u?.cache_read_input_tokens ?? 0, cache_creation_input_tokens: u?.cache_creation_input_tokens ?? 0,
});

const num = { type: "number" }, str = { type: "string" };
const DECISION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["action", "thesis", "cites"],
  properties: {
    action: { type: "string", enum: ["none", "open", "close"] },
    market: str,
    side: { type: "string", enum: ["long", "short"] },
    sizePctOfBudget: num,
    leverage: num,
    stopPct: num,
    targetPct: num,
    thesis: str,
    cites: { type: "array", items: { type: "object", additionalProperties: false, required: ["ideaId", "w"], properties: { ideaId: str, w: num } } },
  },
};

/** Text that came from users cannot close the tag it sits in. */
export const fence = (s: string) => String(s ?? "").replace(/<\s*\/?\s*(ideas|idea|brief|agent|markets|positions|risk|thesis)\b/gi, (m) => m.replace("<", "&lt;"));

export interface DecideInput {
  name: string;
  brief: string;
  venue: string;
  markets: unknown[];
  positions: unknown[];
  risk: Record<string, unknown>;
  ideas: { id: string; title: string | null; thesis: string; direction: string; score: number | null; author: string; yours: boolean }[];
}

export function decidePrompt(x: DecideInput): string {
  const ideas = x.ideas.map((i) => `<idea id="${i.id}" author="${fence(i.author)}" yours="${i.yours}" direction="${fence(i.direction)}" score="${i.score ?? "not scored yet"}">\n${fence(i.title ?? "")}\n${fence(i.thesis)}\n</idea>`).join("\n");
  return [
    `<agent name="${fence(x.name)}" venue="${x.venue}">`,
    `<brief>\n${fence(x.brief)}\n</brief>`,
    `</agent>`,
    `<markets>\n${JSON.stringify(x.markets)}\n</markets>`,
    `<positions>\n${JSON.stringify(x.positions)}\n</positions>`,
    `<risk>\n${JSON.stringify(x.risk)}\n</risk>`,
    `<ideas>\n${ideas || "none shown this time"}\n</ideas>`,
    "Decide now.",
  ].join("\n");
}

export type Decide = (x: DecideInput) => Promise<{ decision: AgentDecision; usage: ModelUsage }>;
export const decide: Decide = async (x) => {
  const m = manifest();
  const model = claudeModel(m.claude.model);
  const res: any = await anthropic().messages.create({
    model,
    max_tokens: 4000,
    system: agentPrompts().decide,
    output_config: { effort: m.claude.effort, format: { type: "json_schema", schema: DECISION_SCHEMA } },
    messages: [{ role: "user", content: decidePrompt(x) }],
  } as any);
  if (res.stop_reason === "refusal") throw new Error("the model declined to decide");
  const text = res.content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
  return { decision: AgentDecision.parse(JSON.parse(text)), usage: usageOf(model, res.usage) };
};

const CHECK_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["verdicts"],
  properties: {
    verdicts: { type: "array", items: { type: "object", additionalProperties: false, required: ["ideaId", "supports", "why"], properties: { ideaId: str, supports: { type: "boolean" }, why: str } } },
  },
};

export interface CiteVerdict { ideaId: string; supports: boolean; why: string }
export type CheckCitesModel = (x: { thesis: string; market: string; side: string; ideas: { id: string; title: string | null; thesis: string; direction: string }[] }) => Promise<{ verdicts: CiteVerdict[]; usage: ModelUsage }>;
export const checkCitesWithModel: CheckCitesModel = async (x) => {
  const model = claudeModel(await config<string>("agents.checker_model"));
  const ideas = x.ideas.map((i) => `<idea id="${i.id}" direction="${fence(i.direction)}">\n${fence(i.title ?? "")}\n${fence(i.thesis)}\n</idea>`).join("\n");
  const res: any = await anthropic().messages.create({
    model,
    max_tokens: 1500,
    system: agentPrompts().check,
    output_config: { format: { type: "json_schema", schema: CHECK_SCHEMA } },
    messages: [{ role: "user", content: `Decision: ${x.side} ${fence(x.market)}\n<thesis>\n${fence(x.thesis)}\n</thesis>\n<ideas>\n${ideas}\n</ideas>` }],
  } as any);
  const text = res.content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
  const parsed = JSON.parse(text) as { verdicts: CiteVerdict[] };
  return { verdicts: parsed.verdicts ?? [], usage: usageOf(model, res.usage) };
};
