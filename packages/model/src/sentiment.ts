// The sentiment classifier behind sentiment triggers (services/signals/src/sentiment.ts): one Claude call per
// new post or headline, structured output that can only be positive, negative or neutral. The prompt is
// prompts/sentiment.md, hashed on its own (it is not part of the tome-1 chat manifest), and the hash goes into
// the model version stored with each cached answer.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { anthropic, claudeModel } from "./llm.ts";
import { promptText } from "./manifest.ts";

export type SentimentLabel = "positive" | "negative" | "neutral";
const LABELS: readonly SentimentLabel[] = ["positive", "negative", "neutral"];

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["sentiment"],
  properties: { sentiment: { type: "string", enum: LABELS } },
} as const;

let prompt: { text: string; hash: string } | null = null;
/** prompts/sentiment.md as the model reads it, and its own hash. */
export function sentimentPrompt(): { text: string; hash: string } {
  if (prompt) return prompt;
  const raw = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "prompts", "sentiment.md"), "utf8");
  const text = promptText(raw);
  prompt = { text, hash: crypto.createHash("sha256").update(text).digest("hex").slice(0, 12) };
  return prompt;
}

/** Quoted data cannot close its own tag: angle brackets are taken out of what is quoted. */
const quote = (s: string) => s.replace(/[<>]/g, " ").replace(/\s+/g, " ").trim();

/** The user message: subject and item as quoted data. */
export function sentimentMessage(x: { subject: string; text: string; by?: string }): string {
  return `<subject>${quote(x.subject)}</subject>\n<item${x.by ? ` by="${quote(x.by).replace(/"/g, "'")}"` : ""}>${quote(x.text)}</item>`;
}

/** Read Claude's answer; anything but exactly one of the three labels throws (the caller keeps the item unclassified). */
export function parseSentiment(res: any): SentimentLabel {
  if (res?.stop_reason === "refusal") throw new Error("the classifier refused");
  const text = (res?.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
  const v = (JSON.parse(text) as { sentiment?: unknown }).sentiment;
  if (typeof v !== "string" || !LABELS.includes(v as SentimentLabel)) throw new Error("the classifier gave no sentiment");
  return v as SentimentLabel;
}

type Client = { messages: { create(body: any): Promise<any> } };

/**
 * Classify one item for one subject. `model` is a Claude id (config signals.sentiment_model). Returns the label,
 * the version string stored with the cached answer, and the provider's usage (for the spend ledger).
 * `client` is for tests; the real one goes through OpenRouter like every other Claude call.
 */
export async function classifySentiment(x: { subject: string; text: string; by?: string; model: string }, client: Client = anthropic()): Promise<{ sentiment: SentimentLabel; version: string; model: string; usage: any }> {
  const p = sentimentPrompt();
  const model = claudeModel(x.model);
  const res = await client.messages.create({
    model,
    max_tokens: 50,
    system: p.text,
    output_config: { format: { type: "json_schema", schema: SCHEMA } },
    messages: [{ role: "user", content: sentimentMessage(x) }],
  });
  return { sentiment: parseSentiment(res), version: `${x.model}#${p.hash}`, model, usage: res?.usage ?? {} };
}
