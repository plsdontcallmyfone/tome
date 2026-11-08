// Monthly (or on demand) refit of the idea scorer from resolved paper trades. A new version only goes
// live if it beats the active one on the most recent, unseen slice. Every score keeps its version.
import type { Idea } from "@tome/core";
import { q, db } from "@tome/db";
import { manifest, features, refitGate, type Items, type Row } from "@tome/model";
import { activeScorer, finishScore } from "./pipeline.ts";

export async function refitScorer(log: (s: string) => void = console.log) {
  const m = manifest().scorer;
  const data = await q<{ id: string; body: Idea; q_items: Items; p: string; exit_at: Date }>(
    `select i.id, i.body, i.q_items, pt.p, pt.exit_at from ideas i join paper_trades pt on pt.idea_id = i.id
      where pt.exit_at is not null and i.q_items is not null and pt.p is not null`);
  const rows: Row[] = data.map((d) => ({ f: features(d.body, d.q_items), y: Number(d.p), t: new Date(d.exit_at).getTime() }));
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
