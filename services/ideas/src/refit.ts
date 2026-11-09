// Monthly (or on demand) refit of the idea scorer from resolved paper trades. A new version only goes
// live if it beats the active one on the most recent, unseen slice. Every score keeps its version.
import type { Idea } from "@tome/core";
import { q, db, config } from "@tome/db";
import { manifest, features, refitGate, type Items, type Row } from "@tome/model";
import { activeScorer, finishScore } from "./pipeline.ts";

export async function refitScorer(log: (s: string) => void = console.log) {
  const m = manifest().scorer;
  const data = await q<{ id: string; body: Idea; q_items: Items; p: string; exit_at: Date }>(
    `select i.id, i.body, i.q_items, pt.p, pt.exit_at from ideas i join paper_trades pt on pt.idea_id = i.id
      where pt.exit_at is not null and i.q_items is not null and pt.p is not null`);
  const rows: Row[] = data.map((d) => ({ f: features(d.body, d.q_items), y: Number(d.p), t: new Date(d.exit_at).getTime() }));
  rows.push(...(await realTradeRows()));
  const active = await activeScorer();
  const g = refitGate(rows, active.params, { lambda: m.ridgeLambda, minGain: m.minHoldoutGain, minRows: m.minResolvedToFit });
  if (!g.accepted) { log(`scorer stays on ${active.version}: ${g.reason}`); return { accepted: false, version: active.version, reason: g.reason, metrics: g.metrics }; }
  const version = `fit-${new Date().toISOString().slice(0, 10)}-${rows.length}`;
  const c = await db().connect();
  try {
    await c.query("begin");
    await c.query("update model_weights set active = false where kind = 'scorer' and active");
    await c.query("insert into model_weights (kind, version, params, metrics, trained_on, active) values ('scorer',$1,$2,$3,$4,true)", [version, JSON.stringify(g.params), JSON.stringify(g.metrics), rows.length]);
    await c.query("commit");
  } catch (e) { await c.query("rollback"); throw e; } finally { c.release(); }
  log(`scorer ${version} is live (holdout ${JSON.stringify(g.metrics)})`);
  // new ideas get the new version; existing scores keep the version that made them
  const pending = await q<{ id: string; body: Idea; q_items: Items }>("select id, body, q_items from ideas where status = 'scoring' and q_items is not null");
  for (const p of pending) await finishScore(p.id, p.body, p.q_items);
  return { accepted: true, version, metrics: g.metrics };
}

/**
 * Extra rows from real trades that express an idea (coach trade_links): the idea's features against the
 * outcome of the real round trip. Only proven addresses of users who switched on "teach tome" count, and
 * each row weighs the link's weight times the trader's track record (conservative rating mapped to 0..1,
 * scaled by how many rated trades stand behind it), so a thin or losing record adds about nothing.
 */
export async function realTradeRows(): Promise<Row[]> {
  const data = await q<{ body: Idea; q_items: Items; p: string; closed_at: Date; w: string; mu: string; phi: string; n: number }>(
    `select i.body, i.q_items, o.p, o.closed_at, tl.w, tr.mu, tr.phi, tr.n
       from trade_links tl
       join ideas i on i.id = tl.idea_id and i.q_items is not null
       join trip_outcomes o on o.linked_id = tl.linked_id and o.trip_key = tl.trip_key
       join linked_addresses la on la.id = tl.linked_id and la.proven
       join users u on u.id = o.user_id and u.teach_opt_in
       join trader_ratings tr on tr.user_id = o.user_id`);
  if (data.length === 0) return [];
  const floor = Number(await config("coach.weight_floor_rating")), full = Number(await config("coach.weight_full_rating")), minTrades = Number(await config("coach.weight_min_trades"));
  return data.map((d) => {
    // same mapping as the coach's trustWeight: rating between floor and full, scaled by rated trades
    const trust = Math.min(1, Math.max(0, (Number(d.mu) - 2 * Number(d.phi) - floor) / (full - floor))) * Math.min(1, d.n / minTrades);
    return { f: features(d.body, d.q_items), y: Number(d.p), t: new Date(d.closed_at).getTime(), w: Number(d.w) * trust };
  }).filter((r) => r.w! > 0);
}
