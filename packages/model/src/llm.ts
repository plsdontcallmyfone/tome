// Claude client for tome-1. Keys are read from the owner's key files; nothing is copied or printed.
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
/**
 * Where Claude calls go. "openrouter" (owner's choice 2026-11-08, after the direct Anthropic key was
 * revoked) uses OpenRouter's Anthropic-compatible endpoint with the same SDK; "anthropic" goes direct.
 * Override with TOME_CLAUDE_ROUTE.
 */
export const CLAUDE_ROUTE = (process.env.TOME_CLAUDE_ROUTE ?? "openrouter") as "openrouter" | "anthropic";

let client: Anthropic | null = null;
export function anthropic(): Anthropic {
  if (client) return client;
  if (CLAUDE_ROUTE === "openrouter") {
    const key = openrouterKey();
    if (!key) throw new Error("no OPENROUTER_API_KEY in the key files");
    client = new Anthropic({ baseURL: "https://openrouter.ai/api", apiKey: null, authToken: key });
  } else {
    client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY ?? keyFromFiles("ANTHROPIC_API_KEY") });
  }
  return client;
}

/** Model id for the active route: claude-opus-5-5 -> anthropic/claude-opus-5.5 on OpenRouter. */
export function claudeModel(id: string): string {
  if (CLAUDE_ROUTE !== "openrouter" || id.includes("/")) return id;
  return "anthropic/" + id.replace(/-(\d+)-(\d+)$/, "-$1.$2");
}

/** Request options only the direct Anthropic API accepts (server-side fallback). */
export function directOnly(): Record<string, unknown> {
  return CLAUDE_ROUTE === "anthropic" ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" } : {};
}

/** OpenRouter (other judges). Same key files; only OPENROUTER_API_KEY is read. */
export function openrouterKey(): string | undefined {
  return process.env.OPENROUTER_API_KEY ?? keyFromFiles("OPENROUTER_API_KEY");
}
