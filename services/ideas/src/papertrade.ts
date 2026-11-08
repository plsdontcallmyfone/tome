// Every falsifiable idea gets a paper trade, whether or not anyone trades it: in at the mid when it was
// scored (plus slippage), out at its invalidation price, target price or horizon. The result, measured
// against a benchmark in risk units, is the idea's outcome score P, and feeds the author's rating.
import type { Idea } from "@tome/core";
import { isFalsifiable } from "@tome/core";
import { q, one } from "@tome/db";
import { manifest, outcomeP, composite, updateGlicko, MARKET } from "@tome/model";
import { market } from "@tome/signals";

const benchFor = (coin: string) => (coin.includes(":") ? (coin === "xyz:SP500" ? null : "xyz:SP500") : coin === "BTC" ? null : "BTC");
const midOf = (c: { mid: number | null; mark: number }) => c.mid ?? c.mark;

async function dailyVolPct(coin: string): Promise<number> {
  const k = await market.candles(coin, "1d", 31 * 86400e3);
  const r = k.slice(1).map((x, i) => Math.log(x.c / k[i]!.c));
  if (r.length < 5) throw new Error(`not enough price history for ${coin}`);
  const m = r.reduce((a, b) => a + b, 0) / r.length;
  return Math.sqrt(r.reduce((a, b) => a + (b - m) ** 2, 0) / (r.length - 1)) * 100;
}

/** Why an idea cannot be paper traded, or null if it can. */
export function untradeable(i: Idea): string | null {
  if (!isFalsifiable(i)) return "no horizon or no invalidation, so it cannot be proven wrong";
  if (i.direction !== "long" && i.direction !== "short") return "only long or short ideas are paper traded today";
  if (!i.instruments.some((x) => x.venue === "hyperliquid" || x.venue === "any")) return "no Hyperliquid market named";
  return null;
}

export async function openPaperTrade(ideaId: string): Promise<{ opened: boolean; reason?: string }> {
  const row = await one<{ body: Idea; created_at: Date }>("select body, created_at from ideas where id = $1", [ideaId]);
  if (!row) return { opened: false, reason: "no idea" };
  if (await one("select 1 from paper_trades where idea_id = $1", [ideaId])) return { opened: false, reason: "already open" };
  const i = row.body;
  const why = untradeable(i);
  if (why) return { opened: false, reason: why };
  const cfg = manifest().papertrade;
  const sym = i.instruments.find((x) => x.venue === "hyperliquid" || x.venue === "any")!.symbol;
  const c = await market.perp(sym);
  const side = i.direction as "long" | "short";
  const slip = cfg.slippageBps / 1e4;
  const entry = midOf(c) * (side === "long" ? 1 + slip : 1 - slip);
  // a stop/target price only counts if it sits on the right side of the entry
  // percentage rules are applied to the entry; an explicit price wins when both are given
  const stopPx = i.invalidationPrice ?? (i.invalidationMovePct !== undefined ? entry * (side === "long" ? 1 - i.invalidationMovePct / 100 : 1 + i.invalidationMovePct / 100) : undefined);
  const targetPx = i.targetPrice ?? (i.targetMovePct !== undefined ? entry * (side === "long" ? 1 + i.targetMovePct / 100 : 1 - i.targetMovePct / 100) : undefined);
  const stop = stopPx !== undefined && (side === "long" ? stopPx < entry : stopPx > entry) ? stopPx : null;
  const target = targetPx !== undefined && (side === "long" ? targetPx > entry : targetPx < entry) ? targetPx : null;
  const horizonSecs = Math.min(i.horizonSecs ?? cfg.defaultHorizonDays * 86400, cfg.maxHorizonDays * 86400);
  const benchCoin = benchFor(c.coin);
  const bench = benchCoin ? midOf(await market.perp(benchCoin)) : 0;
  const vol = await dailyVolPct(c.coin);
  const now = new Date();
  await q(
    `insert into paper_trades (idea_id, market, side, entry_px, entry_at, stop_px, target_px, horizon_at, bench_market, bench_entry, daily_vol_pct)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) on conflict do nothing`,
    [ideaId, c.coin, side, entry, now, stop, target, new Date(now.getTime() + horizonSecs * 1000), benchCoin ?? "none", bench, vol.toFixed(4)],
  );
  return { opened: true };
}

interface Open { idea_id: string; market: string; side: "long" | "short"; entry_px: string; entry_at: Date; stop_px: string | null; target_px: string | null; horizon_at: Date; bench_market: string; bench_entry: string; daily_vol_pct: string }

/** Close every paper trade whose stop, target or horizon has been reached. Returns how many closed. */
export async function resolvePaperTrades(now = new Date()): Promise<number> {
  const open = await q<Open>("select * from paper_trades where exit_at is null");
  if (open.length === 0) return 0;
  const all = await market.perps();
  const slip = manifest().papertrade.slippageBps / 1e4;
  let closed = 0;
  for (const t of open) {
    const c = all.get(t.market);
    if (!c) continue;
    const px = midOf(c);
    const long = t.side === "long";
    const stop = t.stop_px === null ? null : Number(t.stop_px), target = t.target_px === null ? null : Number(t.target_px);
    let reason: "stop" | "target" | "horizon" | null = null;
    if (stop !== null && (long ? px <= stop : px >= stop)) reason = "stop";
    else if (target !== null && (long ? px >= target : px <= target)) reason = "target";
    else if (now >= new Date(t.horizon_at)) reason = "horizon";
    if (!reason) continue;
    const exit = px * (long ? 1 - slip : 1 + slip);
    const entry = Number(t.entry_px);
    const ret = (long ? exit / entry - 1 : 1 - exit / entry) * 100;
    let benchExit: number | null = null, excess = ret;
    if (t.bench_market !== "none") {
      const b = all.get(t.bench_market);
      if (!b) continue; // try again next tick
      benchExit = midOf(b);
      const benchRet = (benchExit / Number(t.bench_entry) - 1) * 100;
      excess = ret - (long ? benchRet : -benchRet); // same direction on the benchmark is the bar to beat
    }
    const idea = await one<{ body: Idea; author_id: string; q: string | null }>("select body, author_id, q from ideas where id = $1", [t.idea_id]);
    if (!idea) continue;
    const days = (now.getTime() - new Date(t.entry_at).getTime()) / 86400e3;
    const o = outcomeP({ excessPct: excess, dailyVolPct: Number(t.daily_vol_pct), horizonDays: days, confidence: idea.body.confidence, confidenceStated: idea.body.confidenceStated, hit: ret > 0 });
    await q(
      `update paper_trades set exit_px = $2, bench_exit = $3, exit_at = $4, exit_reason = $5, ret_pct = $6, excess_pct = $7, p = $8, brier = $9 where idea_id = $1 and exit_at is null`,
      [t.idea_id, exit, benchExit, now, reason, ret.toFixed(4), excess.toFixed(4), o.p.toFixed(2), o.brier.toFixed(4)],
    );
    const qScore = idea.q === null ? null : Number(idea.q);
    await q("update ideas set p = $2, s = $3 where id = $1", [t.idea_id, o.p.toFixed(2), qScore === null ? null : composite(qScore, o.p, 1).toFixed(2)]);
    await rateAuthor(idea.author_id, o.p / 100);
    closed++;
  }
  return closed;
}

async function rateAuthor(userId: string, score: number) {
  const r = await one<{ mu: string; phi: string; sigma: string; n: number }>("select mu, phi, sigma, n from author_ratings where user_id = $1", [userId]);
  const cur = r ? { mu: Number(r.mu), phi: Number(r.phi), sigma: Number(r.sigma) } : { mu: 1500, phi: 350, sigma: 0.06 };
  const next = updateGlicko(cur, [{ ...MARKET, score }]);
  await q(
    `insert into author_ratings (user_id, mu, phi, sigma, n, updated_at) values ($1,$2,$3,$4,1,now())
     on conflict (user_id) do update set mu = $2, phi = $3, sigma = $4, n = author_ratings.n + 1, updated_at = now()`,
    [userId, next.mu.toFixed(3), next.phi.toFixed(3), next.sigma.toFixed(6)],
  );
}
