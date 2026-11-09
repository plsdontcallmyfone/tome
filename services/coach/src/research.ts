// Research while you browse (docs/COACH.md C3b): when the extension sees a ticker on the page, tome puts
// together what it already knows about it. The data parts are templated from tool-grade sources (live
// market data, the official event calendar and measured moves around past events, tome ideas, the user's
// own position and rules). The model only writes a 2 to 3 line summary of the shared market part, and a
// summary that uses a figure the data does not contain is dropped. The market part is cached per ticker;
// runs are budgeted per user per hour.
import { q, one, config } from "@tome/db";
import { market } from "@tome/signals";
import { betasFor, calendars } from "@tome/ideas";
import { anthropic, claudeModel, manifest, unsupportedFigures } from "@tome/model";
import { rulesFor } from "./sync.ts";
import { ruleDefaults } from "./rules.ts";

const HOUR = 3_600_000;
const EVENT_NAMES: Record<string, string> = { fomc_decision: "FOMC decision", us_cpi: "US CPI print" };

export interface MarketPart {
  coin: string;
  market: { price: number; change24hPct: number; fundingPctPerHour: number; openInterestUsd: number; volume24hUsd: number; maxLeverage: number };
  events: { name: string; catalystType: string; at: string; inHours: number }[];
  eventMoves: { catalystType: string; horizonHours: number; eventMovePct: number; ordinaryMovePct: number; pastEvents: number }[];
  ideas: { id: string; title: string | null; direction: string; score: number | null; author: string }[];
  notWired: string[];
  at: string;
}

export type Summarize = (data: MarketPart) => Promise<string | null>;

const SYSTEM = [
  "You write a 2 to 3 sentence briefing on one market for a trader who is looking at it right now.",
  "Use only the JSON you are given. Every number you write must appear in it exactly as written; if you want a number that is not there, leave it out.",
  "Say what stands out: the move today, funding (positive means longs pay), a scheduled event soon and how much this market moved around past ones, and whether tome users have ideas on it.",
  "Plain short sentences. No advice to buy or sell, no predictions, no hype, no em dashes.",
].join("\n");

/** The model's summary of the market part. Null when it refuses or writes a figure the data does not hold. */
export const summarizeWithModel: Summarize = async (data) => {
  const m = manifest();
  const source = JSON.stringify(data);
  const res: any = await anthropic().messages.create({
    model: claudeModel(m.distill.model), max_tokens: 600, system: SYSTEM,
    output_config: { effort: "low" },
    messages: [{ role: "user", content: `<data>\n${source}\n</data>` }],
  } as any);
  if (res.stop_reason === "refusal") return null;
  const text = res.content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("").trim();
  if (!text || unsupportedFigures(text, source).length > 0 || /[—–]/.test(text)) return null;
  return text;
};

const r = (x: number, d: number) => +x.toFixed(d);

export async function marketPart(coinAsked: string, now = Date.now()): Promise<MarketPart> {
  const c = await market.perp(coinAsked);
  const cals = calendars();
  const events = cals.flatMap((cal) => cal.releases
    .map((x) => Date.parse(x.at)).filter((t) => t > now && t - now < 14 * 24 * HOUR)
    .map((t) => ({ name: EVENT_NAMES[cal.event] ?? cal.event, catalystType: cal.catalystType, at: new Date(t).toISOString(), inHours: r((t - now) / HOUR, 1) })))
    .sort((a, b) => a.inHours - b.inHours).slice(0, 4);
  const eventMoves: MarketPart["eventMoves"] = [];
  for (const type of [...new Set(cals.map((x) => x.catalystType))]) {
    for (const h of manifest().betas.horizonsH) {
      const b = (await betasFor(type, [c.coin], h)).get(c.coin);
      if (b && b.n > 0) eventMoves.push({ catalystType: type, horizonHours: h, eventMovePct: r(b.moveMean, 2), ordinaryMovePct: r(b.baseMean, 2), pastEvents: b.n });
    }
  }
  const bare = c.coin.includes(":") ? c.coin.split(":")[1]! : c.coin;
  const ideas = await q<{ id: string; title: string | null; direction: string; s: string | null; author: string | null }>(
    `select i.id, i.title, i.body->>'direction' as direction, i.s, u.username as author
       from ideas i join users u on u.id = i.author_id
      where i.visibility = 'public' and i.status = 'scored' and i.merged_into is null
        and exists (select 1 from jsonb_array_elements(i.body->'instruments') x where upper(x->>'symbol') in (upper($1), upper($2)))
      order by i.s desc nulls last, i.created_at desc limit 5`, [c.coin, bare]);
  return {
    coin: c.coin,
    market: { price: c.mark, change24hPct: r(c.change24hPct, 2), fundingPctPerHour: r(c.fundingHourly * 100, 5), openInterestUsd: Math.round(c.openInterestUsd), volume24hUsd: Math.round(c.dayVolumeUsd), maxLeverage: c.maxLeverage },
    events, eventMoves,
    ideas: ideas.map((i) => ({ id: i.id, title: i.title, direction: i.direction, score: i.s === null ? null : +i.s, author: i.author ?? "anon" })),
    notWired: ["news", "X posts"],
    at: new Date(now).toISOString(),
  };
}

/** The user's own side of the picture: their position on this market, their rules, their ideas and flags on it. */
async function yourPart(userId: string, coin: string) {
  const snaps = await q<{ snapshot: any; network: string; address: string }>("select snapshot, network, address from linked_addresses where user_id = $1 and snapshot is not null order by synced_at desc", [userId]);
  let position: Record<string, unknown> | null = null;
  for (const s of snaps) {
    const p = (s.snapshot?.account?.positions ?? []).find((x: any) => x.coin === coin);
    if (p) { position = { side: p.szi > 0 ? "long" : "short", size: Math.abs(p.szi), entryPx: p.entryPx, leverage: p.leverage, positionValueUsd: r(p.positionValue, 2), unrealizedPnlUsd: r(p.unrealizedPnl, 2), network: s.network, asOf: new Date(s.snapshot.at).toISOString() }; break; }
  }
  const bare = coin.includes(":") ? coin.split(":")[1]! : coin;
  const ideas = await q<{ id: string; title: string | null; direction: string; s: string | null }>(
    `select id, title, body->>'direction' as direction, s from ideas
      where author_id = $1 and status in ('scoring','scored') and merged_into is null
        and exists (select 1 from jsonb_array_elements(body->'instruments') x where upper(x->>'symbol') in (upper($2), upper($3)))
      order by created_at desc limit 5`, [userId, coin, bare]);
  const flags = await q<{ kind: string; severity: string; line: string; at: Date }>("select kind, severity, line, at from coach_flags where user_id = $1 and coin = $2 order by at desc limit 5", [userId, coin]);
  return {
    linked: snaps.length > 0, position,
    rules: await rulesFor(userId), defaults: await ruleDefaults(),
    ideas: ideas.map((i) => ({ id: i.id, title: i.title, direction: i.direction, score: i.s === null ? null : +i.s })),
    flags,
  };
}

/**
 * Research one ticker for a user. `summarize` can be swapped in tests; pass null to skip the model.
 * Refuses (ok: false) when the user is over research.max_per_hour or the market is not on Hyperliquid.
 */
export async function researchTicker(userId: string, coin: string, opts: { summarize?: Summarize | null; now?: number } = {}) {
  const now = opts.now ?? Date.now();
  const [ttl, maxPerHour] = [Number(await config("research.ticker_ttl_secs")), Number(await config("research.max_per_hour"))];
  const used = Number((await one<{ n: string }>("select count(*) as n from research_log where user_id = $1 and at > now() - interval '1 hour'", [userId]))!.n);
  if (used >= maxPerHour) return { ok: false as const, error: `Research is limited to ${maxPerHour} tickers an hour; you have used ${used}. Try again later.` };
  let resolved: string;
  try { resolved = (await market.perp(coin)).coin; } catch (e) {
    // an unknown market and an unreachable price feed are different things; say which
    if (/no Hyperliquid perp/.test((e as Error).message)) return { ok: false as const, error: `"${coin}" is not a market tome has data for (Hyperliquid perps only for now).` };
    return { ok: false as const, error: `Market data is not reachable right now (${(e as Error).message.slice(0, 80)}). Try again in a moment.` };
  }
  const hit = await one<{ data: MarketPart; summary: string | null; at: Date }>("select data, summary, at from research_cache where coin = $1", [resolved]);
  let data: MarketPart, summary: string | null, cached = false;
  if (hit && now - new Date(hit.at).getTime() < ttl * 1000) { data = hit.data; summary = hit.summary; cached = true; }
  else {
    data = await marketPart(resolved, now);
    const s = opts.summarize === undefined ? summarizeWithModel : opts.summarize;
    summary = s ? await s(data).catch(() => null) : null;
    await q(`insert into research_cache (coin, data, summary, model_version, at) values ($1,$2,$3,$4,to_timestamp($5 / 1000.0))
             on conflict (coin) do update set data = excluded.data, summary = excluded.summary, model_version = excluded.model_version, at = excluded.at`,
      [resolved, JSON.stringify(data), summary, manifest().version, now]);
  }
  await q("insert into research_log (user_id, coin, cached) values ($1,$2,$3)", [userId, resolved, cached]);
  return { ok: true as const, cached, ...data, summary, yours: await yourPart(userId, resolved), budget: { usedThisHour: used + 1, maxPerHour } };
}
