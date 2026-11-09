// Scheduled releases from data/catalysts (official FOMC and CPI schedules; sources are in the files).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { no, ok, type Reader } from "./types.ts";

const DIR = process.env.TOME_CATALYSTS_DIR ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../../data/catalysts");
const FILES: Record<string, string> = { fomc: "fomc.json", cpi: "cpi.json" };
const cache = new Map<string, number[]>();

export function releaseTimes(event: string): number[] | null {
  const k = event.trim().toLowerCase();
  const f = FILES[k];
  if (!f) return null;
  if (!cache.has(k)) {
    const j = JSON.parse(fs.readFileSync(path.join(DIR, f), "utf8")) as { releases: { at: string }[] };
    cache.set(k, j.releases.map((r) => Date.parse(r.at)).filter(Number.isFinite).sort((a, b) => a - b));
  }
  return cache.get(k)!;
}

const MIN = 60_000;

export const calendar: Reader<"calendar"> = {
  kind: "calendar", wired: true,
  params: "{ event: FOMC | CPI, metric: minutes_to (default) | minutes_since | released }",
  note: "From the official Fed and BLS schedules. minutes_to: minutes until the next release. minutes_since: minutes since the last one. released: 1 on the first check after a release, else 0. Other events (earnings and so on) are not wired. Free.",
  async read(p, ctx) {
    const times = releaseTimes(p.event);
    if (!times) return no(`calendar event "${p.event}" is not wired (FOMC and CPI are)`);
    const now = ctx.deps.now();
    const src = `data/catalysts/${FILES[p.event.trim().toLowerCase()]}`;
    const last = [...times].reverse().find((t) => t <= now);
    if (p.metric === "minutes_to") {
      const next = times.find((t) => t > now);
      if (next === undefined) return no(`no scheduled ${p.event} after today in the calendar file`);
      return ok(ctx, Math.round((next - now) / MIN), "minutes", src);
    }
    if (last === undefined) return no(`no past ${p.event} in the calendar file`);
    if (p.metric === "minutes_since") return ok(ctx, Math.round((now - last) / MIN), "minutes", src);
    // released: per-strategy cursor, so each strategy sees a release exactly once
    if (!ctx.scope) return ok(ctx, now - last <= 60 * MIN ? 1 : 0, "count", src);
    const cur = await ctx.deps.cursor.get(ctx.scope, ctx.signalId);
    if (!cur || Number(cur.last) !== last) await ctx.deps.cursor.set(ctx.scope, ctx.signalId, { last, at: now });
    return ok(ctx, cur && Number(cur.last) < last ? 1 : 0, "count", src);
  },
};
