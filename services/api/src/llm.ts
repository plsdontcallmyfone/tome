// Anthropic client. The key is read from the env file the owner pointed at (TOME_PROVIDERS_ENV,
// default ~/.config/units/providers.env); only ANTHROPIC_API_KEY is taken from it, nothing is copied.
import fs from "node:fs";
import os from "node:os";
import Anthropic from "@anthropic-ai/sdk";

/** First non-empty value of `name` across the owner's key files (units keeps Anthropic in model.env). */
export function keyFromFiles(name: string): string | undefined {
  const files = [
    process.env.TOME_PROVIDERS_ENV,
    `${os.homedir()}/.config/units/model.env`,
    `${os.homedir()}/.config/units/providers.env`,
  ].filter(Boolean) as string[];
  const re = new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=\\s*["']?([^"'\\s]+)["']?\\s*$`);
  for (const f of files) {
    if (!fs.existsSync(f)) continue;
    for (const line of fs.readFileSync(f, "utf8").split("\n")) {
      const m = line.match(re);
      if (m?.[1]) return m[1];
    }
  }
  return undefined;
}
const keyFromFile = () => keyFromFiles("ANTHROPIC_API_KEY");

let client: Anthropic | null = null;
export function anthropic(): Anthropic {
  client ??= new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY ?? keyFromFile() });
  return client;
}

/** Chat model. Opus 5.5 by default; override with TOME_CHAT_MODEL. */
export const CHAT_MODEL = process.env.TOME_CHAT_MODEL ?? "claude-opus-5-5";
/** Effort for chat turns (Opus 5.5 defaults to medium; set explicitly). */
export const CHAT_EFFORT = (process.env.TOME_CHAT_EFFORT ?? "medium") as "low" | "medium" | "high";
