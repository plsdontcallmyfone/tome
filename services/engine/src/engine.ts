// The engine: every few seconds, evaluate each running strategy that is due, store the evaluation
// (so the UI can say rule by rule why it has not traded), ask the user to approve its actions when every
// trigger holds (docs/KEYS.md N5: nothing opens without an approve), and watch open positions for their
// stops and targets, which fire without asking.
import { StrategyDraft } from "@tome/core";
import { q, one } from "@tome/db";
import { evaluate, readSignal, type History, type Reading } from "@tome/signals";
import { execute, closePosition, exitHit, markFor, LimitError, dayPnl, getAccountLimits, killAll, requestTrade, requestClose, strategyHold, expireTrades, cancelRequests, type KillResult } from "@tome/executor";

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
  // the strategy id lets event signals (news, posts, wallet activity) count what is new since this strategy last checked
  await Promise.all(draft.signals.map(async (sig) => { readings[sig.id] = await readSignal(sig, { strategyId: s.id }); }));
  const prevRow = await one<{ at: Date; values: Record<string, number> }>("select at, values from evaluations where strategy_id = $1 order by at desc limit 1", [s.id]);
  const prev = prevRow ? { values: prevRow.values, at: new Date(prevRow.at).getTime() } : null;
  const e = evaluate(draft, readings, prev, await historyFor(s.id));
  await q("insert into evaluations (strategy_id, values, met, fired) values ($1,$2,$3,$4)", [s.id, JSON.stringify(e.values), JSON.stringify({ ...e.met, _missing: e.missing }), e.fired]);
  await q("update strategies set last_eval_at = now(), last_error = null where id = $1", [s.id]);
  notify(s.user_id, { type: "evaluation", strategyId: s.id, values: e.values, met: e.met, missing: e.missing, fired: e.fired });
  if (!e.fired) return;
  if (s.runs >= draft.limits.maxRuns) return;
  const alerts = s.mode === "alerts";
  if (alerts) {
    // alerts never trade: the run is claimed first so two ticks can never both report it
    const claimed = await one("update strategies set runs = runs + 1 where id = $1 and runs = $2 returning runs", [s.id, s.runs]);
    if (!claimed) return;
  } else if (await strategyHold(s.id)) {
    // tome asks before every trade: while a request waits for the user (or was just turned down) a
    // trigger that keeps firing does not stack more requests
    return;
  }
  // every action of this firing shares one id, so the run is counted once, when a request executes
  const fire = `${s.id}:${Date.now()}`;
  const plan = `Your strategy "${draft.name}" fired: ${draft.triggers.map((t) => t.label).join(", ")}. ${draft.thesis}`;
  for (const action of draft.actions) {
    try {
      if (alerts) {
        const r = await execute({ strategyId: s.id, userId: s.user_id, mode: s.mode, action, limits: draft.limits });
        notify(s.user_id, { type: "action", strategyId: s.id, actionId: action.id, ...r });
      } else if (action.kind === "open" || action.kind === "buy") {
        await requestTrade({ userId: s.user_id, source: "strategy", strategyId: s.id, chatId: s.chat_id ?? undefined, mode: s.mode, action, limits: draft.limits, plan, meta: { name: draft.name, fire } }, { notify });
      } else {
        // a close the strategy decides on is not a stop or a target, so it asks too
        const held = await q<{ id: string }>(
          "select id from positions where strategy_id = $1 and closed_at is null and venue = $2 and ($3::text is null or market = $3)",
          [s.id, action.venue, action.venue === "solana" ? action.market : null],
        );
        await requestClose({ userId: s.user_id, source: "strategy", strategyId: s.id, positionIds: held.map((p) => p.id), reason: action.label, plan, actionId: action.id, meta: { name: draft.name, fire } }, { notify });
      }
    } catch (err) {
      const msg = (err as Error).message;
      await q("update strategies set last_error = $2 where id = $1", [s.id, msg]);
      if (err instanceof LimitError) {
        // a limit said no: say which one, and when a loss limit or the expiry is already hit, stop the strategy
        notify(s.user_id, { type: "limit", scope: err.scope, breach: err.breach, strategyId: s.id, name: draft.name, actionId: action.id, detail: msg });
        const killed = (err as LimitError & { killed?: KillResult }).killed;
        if (killed) notify(s.user_id, { type: "kill", reason: "account daily loss limit", mode: s.mode, detail: `Everything in ${s.mode} was stopped and closed: ${msg}.`, ...killed });
        if (err.breach === "strategy_daily_loss") await stopStrategy(s.id, true, "daily loss limit");
        if (err.breach === "expired") await stopStrategy(s.id, false, "expired");
        if (err.breach) break;
        continue;
      }
      notify(s.user_id, { type: "action", strategyId: s.id, actionId: action.id, ok: false, status: "rejected", detail: msg });
    }
  }
  // a trading strategy is finished by the executor when its last run's request executes (request.ts countRun)
  if (alerts && s.runs + 1 >= draft.limits.maxRuns) {
    const open = await one("select 1 from positions where strategy_id = $1 and closed_at is null", [s.id]);
    if (!open) await q("update strategies set status = 'done', stopped_at = now() where id = $1", [s.id]);
  }
}

export async function watchPositions(notify: Notify): Promise<void> {
  const open = await q<any>(
    // every open position, including one-off trades that belong to no strategy; the owner is the account's user
    "select p.*, a.agent_key_enc, a.user_id from positions p join accounts a on a.id = p.account_id where p.closed_at is null",
  );
  for (const p of open) {
    try {
      // Hyperliquid: the perp's mark. Solana: USD per token if the position were sold into the pool now.
      const mark = await markFor(p);
      const hit = exitHit(p.side, mark, p.stop_px === null ? null : Number(p.stop_px), p.target_px === null ? null : Number(p.target_px));
      if (!hit) continue;
      const note = await closePosition(p, hit);
      notify(p.user_id, { type: "exit", strategyId: p.strategy_id, positionId: p.id, reason: hit, detail: note });
      if (!p.strategy_id) continue;
      const s = await one<any>("select * from strategies where id = $1", [p.strategy_id]);
      const more = await one("select 1 from positions where strategy_id = $1 and closed_at is null", [p.strategy_id]);
      if (s && !more && s.runs >= StrategyDraft.parse(s.draft).limits.maxRuns) await q("update strategies set status = 'done', stopped_at = now() where id = $1", [p.strategy_id]);
    } catch (err) {
      notify(p.user_id, { type: "error", positionId: p.id, detail: (err as Error).message });
    }
  }
}

/** Stop a running strategy; with `close`, also close what it holds. Returns the close notes. */
async function stopStrategy(strategyId: string, close: boolean, reason: string): Promise<string[]> {
  await q("update strategies set status = 'stopped', stopped_at = now(), last_error = $2 where id = $1 and status = 'running'", [strategyId, `stopped: ${reason}`]);
  await cancelRequests({ strategyId }, `the strategy was stopped: ${reason}`);
  if (!close) return [];
  const open = await q<any>("select p.*, a.agent_key_enc from positions p join accounts a on a.id = p.account_id where p.strategy_id = $1 and p.closed_at is null", [strategyId]);
  const notes: string[] = [];
  for (const p of open) notes.push(await closePosition(p, reason));
  return notes;
}

/**
 * Limits that must act even when no new trade is asked for: a strategy past its expiry stops (its open
 * positions keep their stops and targets); a strategy at its daily loss limit stops and closes; an
 * account at its daily loss limit has everything in that mode stopped and closed.
 */
export async function enforceLimits(notify: Notify): Promise<void> {
  const running = await q<any>("select id, user_id, mode, draft from strategies where status = 'running'");
  for (const s of running) {
    try {
      const L = s.draft?.limits ?? {};
      if (L.expiresAt && Date.now() >= Date.parse(L.expiresAt)) {
        await stopStrategy(s.id, false, "expired");
        notify(s.user_id, { type: "limit", scope: "strategy", breach: "expired", strategyId: s.id, name: s.draft?.name, detail: `Stopped: it expired on ${String(L.expiresAt).slice(0, 10)}. Open positions keep their stops and targets.` });
        continue;
      }
      if (typeof L.dailyLossUsd === "number") {
        const d = await dayPnl({ strategyId: s.id });
        if (d.totalUsd <= -L.dailyLossUsd) {
          const notes = await stopStrategy(s.id, true, "daily loss limit");
          notify(s.user_id, { type: "limit", scope: "strategy", breach: "strategy_daily_loss", strategyId: s.id, name: s.draft?.name, detail: `Stopped and closed: down $${Math.abs(d.totalUsd).toFixed(2)} today, at its daily loss limit of $${L.dailyLossUsd}. ${notes.join("; ")}`.trim() });
        }
      }
    } catch (err) {
      notify(s.user_id, { type: "error", strategyId: s.id, detail: `limit check: ${(err as Error).message}` });
    }
  }
  // account daily loss: only users with something open, one mode at a time
  const users = await q<{ user_id: string; mode: "practice" | "live" }>(
    "select distinct a.user_id, p.mode from positions p join accounts a on a.id = p.account_id where p.closed_at is null and p.mode in ('practice','live')",
  );
  for (const u of users) {
    try {
      const { limits } = await getAccountLimits(u.user_id);
      if (limits.dailyLossUsd === null) continue;
      const d = await dayPnl({ userId: u.user_id, mode: u.mode });
      if (d.totalUsd > -limits.dailyLossUsd) continue;
      const r = await killAll(u.user_id, { mode: u.mode, reason: "account daily loss limit" });
      notify(u.user_id, { type: "kill", reason: "account daily loss limit", mode: u.mode, detail: `Your ${u.mode} account is down $${Math.abs(d.totalUsd).toFixed(2)} today, at your daily loss limit of $${limits.dailyLossUsd}. Everything in ${u.mode} was stopped and closed.`, ...r });
    } catch (err) {
      notify(u.user_id, { type: "error", detail: `account limit check: ${(err as Error).message}` });
    }
  }
}

/** Hold-to-stop: close everything the strategy holds and stop it. */
export async function killStrategy(strategyId: string, userId: string): Promise<string> {
  const s = await one<any>("select * from strategies where id = $1 and user_id = $2", [strategyId, userId]);
  if (!s) throw new Error("no such strategy");
  await q("update strategies set status = 'stopped', stopped_at = now() where id = $1", [strategyId]);
  await cancelRequests({ strategyId }, "the strategy was stopped by you");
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
      // unanswered trade requests past their time expire; nothing trades
      await expireTrades(notify).catch((e) => console.error(`[engine] expire requests: ${(e as Error).message}`));
      const due = await q<any>(
        `select * from strategies where status = 'running'
         and (last_eval_at is null or last_eval_at < now() - make_interval(secs => coalesce((draft->>'checkEverySecs')::int, 30)))`,
      );
      for (const s of due) {
        try { await tickStrategy(s, notify); }
        catch (err) { await q("update strategies set last_error = $2 where id = $1", [s.id, (err as Error).message]); }
      }
      await watchPositions(notify);
      await enforceLimits(notify);
    } finally {
      busy = false;
    }
  }, everyMs);
  return () => clearInterval(t);
}
