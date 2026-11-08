// The judge panel: three models from different providers score an idea on the 7-item rubric. The
// median per item is the ex-ante quality; a judge far from the other two on most items is benched.
import { anthropic, claudeModel, openrouterKey } from "./llm.ts";
import { manifest, ITEMS, type ItemKey } from "./manifest.ts";
import type { Items } from "./scorer.ts";

export interface Verdict { judge: string; items: Items | null; rationale?: string; error?: string; benched: boolean }

function parseVerdict(text: string): { items: Items; rationale: string } {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error("no JSON in reply");
  const o = JSON.parse(m[0]);
  const items = {} as Items;
  for (const k of ITEMS) {
    const v = Number(o[k]);
    if (!Number.isFinite(v)) throw new Error(`missing ${k}`);
    items[k] = Math.max(0, Math.min(4, Math.round(v)));
  }
  return { items, rationale: String(o.rationale ?? "").slice(0, 600) };
}

async function ask(j: { provider: string; model: string }, user: string): Promise<string> {
  const system = manifest().prompts.judge;
  if (j.provider === "anthropic") {
    const r: any = await anthropic().messages.create({ model: claudeModel(j.model), max_tokens: 2000, system, output_config: { effort: "low" }, messages: [{ role: "user", content: user }] } as any);
    return r.content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
  }
  const key = openrouterKey();
  if (!key) throw new Error("no OpenRouter key");
  const r = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "x-title": "tome" },
    body: JSON.stringify({ model: j.model, max_tokens: 2000, temperature: 0, messages: [{ role: "system", content: system }, { role: "user", content: user }] }),
    signal: AbortSignal.timeout(90_000),
  });
  const body: any = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body?.error?.message ?? `openrouter ${r.status}`);
  return body.choices?.[0]?.message?.content ?? "";
}

export async function judge(ideaText: string, existing: string[]): Promise<{ verdicts: Verdict[]; median: Items | null }> {
  const user = `<idea>\n${ideaText}\n</idea>\n<existing>\n${existing.length ? existing.map((e, i) => `${i + 1}. ${e}`).join("\n") : "(none yet)"}\n</existing>`;
  const verdicts: Verdict[] = await Promise.all(
    manifest().judges.map(async (j) => {
      try {
        const v = parseVerdict(await ask(j, user));
        return { judge: j.id, items: v.items, rationale: v.rationale, benched: false };
      } catch (e) {
        return { judge: j.id, items: null, error: (e as Error).message.slice(0, 300), benched: true };
      }
    }),
  );
  benchOutliers(verdicts);
  return { verdicts, median: medianItems(verdicts) };
}

/** A judge more than 2 points from the median of the others on 4+ items is benched for this idea. */
export function benchOutliers(vs: Verdict[]) {
  const live = vs.filter((v) => v.items);
  if (live.length < 3) return;
  for (const v of live) {
    const others = live.filter((o) => o !== v);
    let far = 0;
    for (const k of ITEMS) {
      const med = median(others.map((o) => o.items![k]));
      if (Math.abs(v.items![k] - med) > 2) far++;
    }
    if (far >= 4) v.benched = true;
  }
}

export function medianItems(vs: Verdict[]): Items | null {
  const live = vs.filter((v) => v.items && !v.benched);
  if (live.length === 0) return null;
  const out = {} as Items;
  for (const k of ITEMS) out[k as ItemKey] = median(live.map((v) => v.items![k]));
  return out;
}

function median(a: number[]) {
  const s = [...a].sort((x, y) => x - y), n = s.length;
  return n % 2 ? s[(n - 1) / 2]! : (s[n / 2 - 1]! + s[n / 2]!) / 2;
}
