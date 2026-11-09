// The engine: every few seconds, evaluate each running strategy that is due, store the evaluation
// (so the UI can say rule by rule why it has not traded), fire its actions when every trigger holds,
// and watch open positions for their stops and targets.
import { StrategyDraft } from "@tome/core";
import { q, one } from "@tome/db";
import { evaluate, readSignal, market, type History, type Reading } from "@tome/signals";
import { execute, closePosition, exitHit, markFor } from "@tome/executor";

export type Notify = (userId: string, event: Record<string, unknown>) => void;

async function historyFor(strategyId: string): Promise<History> {
  const rows = await q<{ at: Date; values: Record<string, number> }>(
    "select at, values from evaluations where strategy_id = $1 and at > now() - interval '8 days' order by at desc limit 5000",
    [strategyId],
  );
  return {
    valueAt(signalId, secsAgo) {
      const target = Date.now() - secsAgo * 1000;
      let best: number | null = null, bestGap = Infinity;
      for (const r of rows) {
        const gap = Math.abs(new Date(r.at).getTime() - target);
        const v = r.values[signalId];
        if (v !== undefined && gap < bestGap) { best = v; bestGap = gap; }
      }
      // only trust a sample within 10% of the window (min 2 minutes)
      return bestGap <= Math.max(secsAgo * 100, 120_000) ? best : null;
    },
  };
}

export async function tickStrategy(s: any, notify: Notify): Promise<void> {
  const draft = StrategyDraft.parse(s.draft);
  const readings: Record<string, Reading> = {};
  await Promise.all(draft.signals.map(async (sig) => { readings[sig.id] = await readSignal(sig); }));
  const prevRow = await one<{ at: Date; values: Record<string, number> }>("select at, values from evaluations where strategy_id = $1 order by at desc limit 1", [s.id]);
  const prev = prevRow ? { values: prevRow.values, at: new Date(prevRow.at).getTime() } : null;
  const e = evaluate(draft, readings, prev, await historyFor(s.id));
  await q("insert into evaluations (strategy_id, values, met, fired) values ($1,$2,$3,$4)", [s.id, JSON.stringify(e.values), JSON.stringify({ ...e.met, _missing: e.missing }), e.fired]);
  await q("update strategies set last_eval_at = now(), last_error = null where id = $1", [s.id]);
  notify(s.user_id, { type: "evaluation", strategyId: s.id, values: e.values, met: e.met, missing: e.missing, fired: e.fired });
  if (!e.fired) return;
  if (s.runs >= draft.limits.maxRuns) return;
  // claim the run first so two ticks can never both fire it
  const claimed = await one("update strategies set runs = runs + 1 where id = $1 and runs = $2 returning runs", [s.id, s.runs]);
  if (!claimed) return;
  for (const action of draft.actions) {
    try {
      const r = await execute({ strategyId: s.id, userId: s.user_id, mode: s.mode, action, limits: draft.limits });
      notify(s.user_id, { type: "action", strategyId: s.id, actionId: action.id, ...r });
    } catch (err) {
      const msg = (err as Error).message;
      await q("update strategies set last_error = $2 where id = $1", [s.id, msg]);
      notify(s.user_id, { type: "action", strategyId: s.id, actionId: action.id, ok: false, status: "rejected", detail: msg });
    }
  }
  if (s.runs + 1 >= draft.limits.maxRuns) {
    const open = await one("select 1 from positions where strategy_id = $1 and closed_at is null", [s.id]);
    if (!open) await q("update strategies set status = 'done', stopped_at = now() where id = $1", [s.id]);
  }
}

export async function watchPositions(notify: Notify): Promise<void> {
  const open = await q<any>(
    "select p.*, a.agent_key_enc, s.user_id from positions p join accounts a on a.id = p.account_id join strategies s on s.id = p.strategy_id where p.closed_at is null",
  );
  for (const p of open) {
    try {
      // Hyperliquid: the perp's mark. Solana: USD per token if the position were sold into the pool now.
      const mark = await markFor(p);
      const hit = exitHit(p.side, mark, p.stop_px === null ? null : Number(p.stop_px), p.target_px === null ? null : Number(p.target_px));
      if (!hit) continue;
      const note = await closePosition(p, hit);
      notify(p.user_id, { type: "exit", strategyId: p.strategy_id, positionId: p.id, reason: hit, detail: note });
      const s = await one<any>("select * from strategies where id = $1", [p.strategy_id]);
      const more = await one("select 1 from positions where strategy_id = $1 and closed_at is null", [p.strategy_id]);
      if (s && !more && s.runs >= StrategyDraft.parse(s.draft).limits.maxRuns) await q("update strategies set status = 'done', stopped_at = now() where id = $1", [p.strategy_id]);
    } catch (err) {
      notify(p.user_id, { type: "error", positionId: p.id, detail: (err as Error).message });
    }
  }
}

/** Hold-to-stop: close everything the strategy holds and stop it. */
export async function killStrategy(strategyId: string, userId: string): Promise<string> {
  const s = await one<any>("select * from strategies where id = $1 and user_id = $2", [strategyId, userId]);
  if (!s) throw new Error("no such strategy");
  await q("update strategies set status = 'stopped', stopped_at = now() where id = $1", [strategyId]);
  const open = await q<any>("select p.*, a.agent_key_enc from positions p join accounts a on a.id = p.account_id where p.strategy_id = $1 and p.closed_at is null", [strategyId]);
  const notes: string[] = [];
  for (const p of open) notes.push(await closePosition(p, "stopped by you"));
  return notes.join("; ") || "stopped, nothing was open";
}

export function startEngine(notify: Notify, everyMs = 5_000): () => void {
  let busy = false;
  const t = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const due = await q<any>(
        `select * from strategies where status = 'running'
         and (last_eval_at is null or last_eval_at < now() - make_interval(secs => coalesce((draft->>'checkEverySecs')::int, 30)))`,
      );
      for (const s of due) {
        try { await tickStrategy(s, notify); }
        catch (err) { await q("update strategies set last_error = $2 where id = $1", [s.id, (err as Error).message]); }
      }
      await watchPositions(notify);
    } finally {
      busy = false;
    }
  }, everyMs);
  return () => clearInterval(t);
}
