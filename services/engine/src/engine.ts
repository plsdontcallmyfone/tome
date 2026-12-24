// The engine: every few seconds, evaluate each running strategy that is due, store the evaluation
// (so the UI can say rule by rule why it has not traded), ask the user to approve its actions when every
// trigger holds (or, with branches, each action when the triggers it names hold) (docs/KEYS.md N5: nothing opens without an approve), and look after open positions.
//
// Exits (docs/VAULT.md V2). The server holds no key, so what the engine can do depends on the position:
// - practice: stops and targets are simulated here and fire without asking, as before.
// - live Hyperliquid with its stop and target resting on the exchange: the exchange fires them, with
//   the computer off. The engine never closes these; it reads the account's fills (public, no key) and
//   records what the exchange did (reconcilePositions).
// - live Solana, and a live Hyperliquid position whose exits are not on the exchange: when a stop or
//   target hits, the engine raises an urgent close request, because only a device can sign the close.
import { StrategyDraft, hasBranches, isSentimentOp, type Action } from "@tome/core";
import { q, one } from "@tome/db";
import { evaluate, judgeSentiment, readSignal, type Detail, type History, type Reading } from "@tome/signals";
import { execute, closePosition, closeOrAsk, exitHit, markFor, liquidatePractice, LimitError, dayPnl, getAccountLimits, killAll, requestTrade, requestClose, strategyHold, runsUsed, expireTrades, cancelRequests, reconcileHl, reconcileHlDue, setRefusal, PracticeCashError, type KillResult, type ReconcileDeps } from "@tome/executor";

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

/** What each reading was made of (headlines, posts, the market's question, the index label), by signal id; null when none had any. */
export function detailOf(readings: Record<string, Reading>): Record<string, Detail> | null {
  const out: Record<string, Detail> = {};
  for (const [id, r] of Object.entries(readings)) if (r.ok && r.detail && Object.keys(r.detail).length > 0) out[id] = r.detail;
  return Object.keys(out).length > 0 ? out : null;
}

/** `read` is the signal reader; tests pass their own so a tick needs no network. */
export async function tickStrategy(s: any, notify: Notify, read: typeof readSignal = readSignal): Promise<void> {
  const draft = StrategyDraft.parse(s.draft);
  const readings: Record<string, Reading> = {};
  // the strategy id lets event signals (news, posts, wallet activity) count what is new since this strategy last checked
  await Promise.all(draft.signals.map(async (sig) => { readings[sig.id] = await read(sig, { strategyId: s.id }); }));
  const prevRow = await one<{ at: Date; values: Record<string, number> }>("select at, values from evaluations where strategy_id = $1 order by at desc limit 1", [s.id]);
  const prev = prevRow ? { values: prevRow.values, at: new Date(prevRow.at).getTime() } : null;
  // sentiment triggers: Claude reads the items each signal counted this check (cached, capped per day; sentiment.ts)
  const sentiment = await judgeSentiment(draft, readings, { scope: s.id, userId: s.user_id }).catch(() => ({}));
  const e = evaluate(draft, readings, prev, await historyFor(s.id), sentiment);
  // the readers already keep only the newest few items per signal (config signals.detail_max_items)
  const detail = detailOf(readings);
  // met keeps, next to each trigger, what is missing (_missing, by signal id) and the sentiment tallies (_sentiment, by trigger id)
  const metRow = { ...e.met, _missing: e.missing, ...(Object.keys(sentiment).length ? { _sentiment: sentiment } : {}) };
  await q("insert into evaluations (strategy_id, values, met, fired, detail) values ($1,$2,$3,$4,$5)", [s.id, JSON.stringify(e.values), JSON.stringify(metRow), e.fired, detail ? JSON.stringify(detail) : null]);
  await q("update strategies set last_eval_at = now(), last_error = null where id = $1", [s.id]);
  notify(s.user_id, { type: "evaluation", strategyId: s.id, values: e.values, met: e.met, missing: e.missing, fired: e.fired, detail, ...(Object.keys(sentiment).length ? { sentiment } : {}) });
  if (!e.fired) return;
  // a watch has no actions and never trades, whatever its mode says: it only tells the user
  if (draft.watch) return fireWatch(s, draft, e.values, notify);
  const alerts = s.mode === "alerts";
  if (hasBranches(draft)) return tickBranches(s, draft, e.due, alerts, notify);
  if (s.runs >= draft.limits.maxRuns) return;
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
    if (await act(s, draft, action, plan, fire, alerts, notify)) break;
  }
  // a trading strategy is finished by the executor when its last run's request executes (request.ts countRun)
  if (alerts && s.runs + 1 >= draft.limits.maxRuns) {
    const open = await one("select 1 from positions where strategy_id = $1 and closed_at is null", [s.id]);
    if (!open) await q("update strategies set status = 'done', stopped_at = now() where id = $1", [s.id]);
  }
}

/**
 * A strategy with branches (docs/WORKFLOW.md W6): an action names the triggers it waits on (`when`), so
 * the actions fire apart. Only the due actions are acted on, and the rules are per action:
 * - runs: each action runs at most limits.maxRuns times, counted in strategies.action_runs when its
 *   request executes (request.ts countRun) or, in alerts mode, when its alert is sent. A branch whose
 *   triggers keep holding is therefore not asked again once it has used its runs.
 * - hold: while an action's request waits for the user, or was just turned down, expired or failed
 *   (trade.reask_cooldown_secs), that action does not ask again. The other branch still may: "bad news"
 *   must be able to ask for the short while the long from "good news" is unanswered.
 * - the plan of a request names only the triggers that led to that action.
 * - done: every action has used its runs and nothing is open or waiting (runsUsed, the same check the
 *   executor and finishIfDone make).
 * strategies.runs still counts firings with something executed; it no longer decides anything here.
 */
async function tickBranches(s: any, draft: StrategyDraft, due: string[], alerts: boolean, notify: Notify): Promise<void> {
  // read now, not from the row the loop selected: a request may have executed since
  const cur = await one<{ action_runs: Record<string, number> | null }>("select action_runs from strategies where id = $1", [s.id]);
  const used = cur?.action_runs ?? {};
  const labels = new Map(draft.triggers.map((t) => [t.id, t.label]));
  // the actions of one tick share a firing id, as they do without branches
  const fire = `${s.id}:${Date.now()}`;
  let alerted = 0;
  for (const action of draft.actions) {
    if (!due.includes(action.id)) continue;
    const n = Number(used[action.id] ?? 0);
    if (n >= draft.limits.maxRuns) continue;
    if (alerts) {
      // claimed first, so two ticks can never both send this action's alert
      const claimed = await one(
        "update strategies set action_runs = jsonb_set(action_runs, array[$2::text], to_jsonb($3::int + 1)) where id = $1 and coalesce((action_runs->>($2::text))::int, 0) = $3 returning id",
        [s.id, action.id, n],
      );
      if (!claimed) continue;
      alerted++;
    } else if (await strategyHold(s.id, action.id)) {
      continue;
    }
    const led = (action.when?.length ? action.when : draft.triggers.map((t) => t.id)).map((id) => labels.get(id) ?? id);
    const plan = `Your strategy "${draft.name}" fired: ${led.join(", ")}. ${draft.thesis}`;
    if (await act(s, draft, action, plan, fire, alerts, notify)) break;
  }
  if (alerts && alerted) {
    await q("update strategies set runs = runs + 1 where id = $1", [s.id]);
    await finishIfDone(s.id);
  }
}

/**
 * A watch (docs/WIDGETS.md): its one trigger holds, so tell the user. Nothing is asked and nothing trades.
 * - a level (above, below, a change) alerts when it starts to hold, not on every tick it keeps holding; an
 *   event trigger (a new post, a new headline) is new each time it holds, so it alerts each time.
 * - the run is claimed first (the same atomic claim alerts mode uses), so two ticks can never both alert.
 * - at limits.maxRuns the watch is finished: 1 for "once", config watch.every_time_max_runs for "every time".
 */
async function fireWatch(s: any, draft: StrategyDraft, values: Record<string, number>, notify: Notify): Promise<void> {
  const max = draft.limits.maxRuns;
  const t = draft.triggers[0]!;
  // an event (a new post, a new headline, one read as good or bad news) is new each time it holds
  if (s.runs < max && t.op !== "event" && !isSentimentOp(t.op)) {
    // the evaluation before this one, since the watch was last started: still holding means already told
    const before = await one<{ met: Record<string, unknown> }>(
      "select met from evaluations where strategy_id = $1 and ($2::timestamptz is null or at >= $2) order by at desc, id desc offset 1 limit 1",
      [s.id, s.started_at ?? null],
    );
    if (before?.met?.[t.id] === true) return;
  }
  const claimed = s.runs < max ? await one<{ runs: number }>("update strategies set runs = runs + 1 where id = $1 and runs = $2 and status = 'running' returning runs", [s.id, s.runs]) : null;
  if (claimed) {
    const v = values[t.signal];
    const now = typeof v === "number" && Number.isFinite(v) ? ` ${draft.signals[0]!.label} is ${+v.toPrecision(7)} now.` : "";
    // the event shape notify's describe() stores as an "alert" (bell, Telegram, events stream)
    notify(s.user_id, { type: "action", ok: true, status: "alert", watch: true, strategyId: s.id, triggerId: t.id, name: draft.name, run: claimed.runs, maxRuns: max, detail: `${draft.name}: ${t.label}.${now}` });
  }
  if ((claimed?.runs ?? s.runs) >= max) await q("update strategies set status = 'done', stopped_at = now() where id = $1 and status = 'running'", [s.id]);
}

/** Act on one action of a firing: send its alert, or ask the user to approve it. True when a limit stopped the firing and the remaining actions must not be tried. */
async function act(s: any, draft: StrategyDraft, action: Action, plan: string, fire: string, alerts: boolean, notify: Notify): Promise<boolean> {
  try {
    if (alerts) {
      const r = await execute({ strategyId: s.id, userId: s.user_id, mode: s.mode, action, limits: draft.limits });
      notify(s.user_id, { type: "action", strategyId: s.id, actionId: action.id, ...r });
    } else if (action.kind === "open" || action.kind === "buy") {
      await requestTrade({ userId: s.user_id, source: "strategy", strategyId: s.id, chatId: s.chat_id ?? undefined, mode: s.mode, action, limits: draft.limits, plan, meta: { name: draft.name, fire } }, { notify });
    } else {
      // a close the strategy decides on is not a stop or a target, so it asks too. It closes the action's own
      // market when the strategy holds it, otherwise everything the strategy holds on that venue; either way one
      // request per market and side, because one reduce-only order can only close one market in one direction.
      const held = await q<{ id: string; market: string; side: string }>(
        "select id, market, side from positions where strategy_id = $1 and closed_at is null and venue = $2 order by opened_at",
        [s.id, action.venue],
      );
      const own = held.filter((p) => p.market === action.market);
      const groups = new Map<string, string[]>();
      for (const p of own.length ? own : held) groups.set(`${p.market}:${p.side}`, [...(groups.get(`${p.market}:${p.side}`) ?? []), p.id]);
      for (const [key, ids] of groups) {
        await requestClose({ userId: s.user_id, source: "strategy", strategyId: s.id, positionIds: ids, reason: action.label, plan, actionId: groups.size > 1 ? `${action.id}:${key}` : action.id, meta: { name: draft.name, fire } }, { notify });
      }
    }
  } catch (err) {
    const msg = (err as Error).message;
    if (err instanceof PracticeCashError) {
      // treated like a limit: one notice, the page shows the refusal on the action, and the failed row the
      // request left (recordRefusal) holds the strategy for trade.reask_cooldown_secs, so it does not retry
      // every evaluation. last_error is not touched (each evaluation clears it, so it would flicker).
      await setRefusal(s.id, { actionId: action.id, reason: "cash", message: msg, cashUsd: err.haveUsd, neededUsd: err.needUsd });
      notify(s.user_id, { type: "limit", scope: "strategy", breach: "practice_cash", strategyId: s.id, name: draft.name, actionId: action.id, cashUsd: err.haveUsd, neededUsd: err.needUsd, detail: msg });
      return false;
    }
    if (err instanceof LimitError) {
      await setRefusal(s.id, { actionId: action.id, reason: "limit", message: msg });
    } else {
      await q("update strategies set last_error = $2 where id = $1", [s.id, msg]);
    }
    if (err instanceof LimitError) {
      // a limit said no: say which one, and when a loss limit or the expiry is already hit, stop the strategy
      notify(s.user_id, { type: "limit", scope: err.scope, breach: err.breach, strategyId: s.id, name: draft.name, actionId: action.id, detail: msg });
      const killed = (err as LimitError & { killed?: KillResult }).killed;
      if (killed) notify(s.user_id, { type: "kill", reason: "account daily loss limit", mode: s.mode, detail: `Everything in ${s.mode} was stopped: ${msg}.${needsDevice(killed.needsSignature)}`, ...killed });
      if (err.breach === "strategy_daily_loss") await stopStrategy(s.id, true, "daily loss limit", notify);
      if (err.breach === "expired") await stopStrategy(s.id, false, "expired");
      return Boolean(err.breach);
    }
    notify(s.user_id, { type: "action", strategyId: s.id, actionId: action.id, ok: false, status: "rejected", detail: msg });
  }
  return false;
}

const needsDevice = (n: number) => (n ? ` ${n} live ${n === 1 ? "position needs" : "positions need"} a signature from a device that holds the key before ${n === 1 ? "it closes" : "they close"}.` : "");

/** A strategy that has used its runs and holds nothing is finished. */
async function finishIfDone(strategyId: string | null): Promise<void> {
  if (!strategyId) return;
  const s = await one<any>("select * from strategies where id = $1", [strategyId]);
  const more = await one("select 1 from positions where strategy_id = $1 and closed_at is null", [strategyId]);
  // a strategy stopped with its positions kept open stays stopped when they close (killStrategy close: false)
  if (s && !more && runsUsed(s)) await q("update strategies set status = 'done', stopped_at = now() where id = $1 and status = 'running'", [strategyId]);
}

export async function watchPositions(notify: Notify): Promise<void> {
  const open = await q<any>(
    // every open position, including one-off trades that belong to no strategy; the owner is the account's user
    "select p.*, a.user_id from positions p join accounts a on a.id = p.account_id where p.closed_at is null",
  );
  for (const p of open) {
    // the exchange holds this position's stop and target and fires them itself; reconcilePositions records it
    if (p.mode === "live" && p.venue === "hyperliquid" && p.exits_on_venue) continue;
    try {
      // Hyperliquid: the perp's mark. Solana: USD per token if the position were sold into the pool now.
      const mark = await markFor(p);
      // a practice perp at its liquidation price is liquidated there first, so its loss stays inside the margin
      if (p.mode === "practice" && p.liq_px !== null) {
        const liq = await liquidatePractice(p, mark);
        if (liq) {
          notify(p.user_id, { type: "exit", strategyId: p.strategy_id, positionId: p.id, reason: "liquidation", detail: liq });
          await finishIfDone(p.strategy_id);
          continue;
        }
      }
      const hit = exitHit(p.side, mark, p.stop_px === null ? null : Number(p.stop_px), p.target_px === null ? null : Number(p.target_px));
      if (!hit) continue;
      if (p.mode === "live") {
        // only a device can sign the close: ask, urgently (one request at a time, and not again right after a no)
        await closeOrAsk([p], hit, { notify, cooldown: true, plan: `The ${hit} on this position was reached at ${+mark.toPrecision(7)}. Only a device that holds its key can sign the close.` });
        continue;
      }
      const note = await closePosition(p, hit);
      notify(p.user_id, { type: "exit", strategyId: p.strategy_id, positionId: p.id, reason: hit, detail: note });
      await finishIfDone(p.strategy_id);
    } catch (err) {
      notify(p.user_id, { type: "error", positionId: p.id, detail: (err as Error).message });
    }
  }
}

/**
 * Record what Hyperliquid did to live positions while nobody was signing: a stop or target that fired on
 * the exchange, a close made by hand there, a liquidation. Reads fills only (public info API, no key).
 * `force` skips the hl.reconcile_every_secs throttle (tests).
 */
export async function reconcilePositions(notify: Notify, deps: ReconcileDeps = {}, force = false): Promise<number> {
  const done = await (force ? reconcileHl(deps) : reconcileHlDue(deps));
  for (const r of done) {
    notify(r.userId, { type: "exit", strategyId: r.strategyId, positionId: r.positionId, reason: r.reason, detail: r.detail });
    await finishIfDone(r.strategyId);
  }
  return done.length;
}

/** Stop a running strategy; with `close`, also close what it holds (live positions ask for a device's signature). Returns the notes. */
async function stopStrategy(strategyId: string, close: boolean, reason: string, notify?: Notify): Promise<string[]> {
  await q("update strategies set status = 'stopped', stopped_at = now(), last_error = $2 where id = $1 and status = 'running'", [strategyId, `stopped: ${reason}`]);
  await cancelRequests({ strategyId }, `the strategy was stopped: ${reason}`);
  if (!close) return [];
  const open = await q<any>("select p.*, a.user_id from positions p join accounts a on a.id = p.account_id where p.strategy_id = $1 and p.closed_at is null", [strategyId]);
  const r = await closeOrAsk(open, reason, { notify });
  return [...r.closed, ...r.failed, ...(r.asked.length ? [needsDevice(r.asked.length).trim()] : [])];
}

/**
 * Limits that must act even when no new trade is asked for: a strategy past its expiry stops (its open
 * positions keep their stops and targets); a strategy at its daily loss limit stops and closes; an
 * account at its daily loss limit has everything in that mode stopped and closed. "Closed" means at once
 * for practice positions; a live position gets an urgent close request a device has to sign.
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
          const notes = await stopStrategy(s.id, true, "daily loss limit", notify);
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
      // while a close waits for a device there is nothing new to stop; do not raise the alarm again every tick
      if (u.mode === "live" && !(await one("select 1 from strategies where user_id = $1 and status = 'running' and mode = 'live'", [u.user_id]))
        && (await one(`select 1 from trade_requests where user_id = $1 and urgent and kind = 'close' and (status in ('pending','approved') or coalesce(decided_at, created_at) > now() - interval '15 minutes')`, [u.user_id]))) continue;
      const r = await killAll(u.user_id, { mode: u.mode, reason: "account daily loss limit", notify });
      notify(u.user_id, { type: "kill", reason: "account daily loss limit", mode: u.mode, detail: `Your ${u.mode} account is down $${Math.abs(d.totalUsd).toFixed(2)} today, at your daily loss limit of $${limits.dailyLossUsd}. Everything in ${u.mode} was stopped${u.mode === "practice" ? " and closed" : ""}.${needsDevice(r.needsSignature)}`, ...r });
    } catch (err) {
      notify(u.user_id, { type: "error", detail: `account limit check: ${(err as Error).message}` });
    }
  }
}

/**
 * Hold-to-stop: stop the strategy and, by default, close what it holds (a live position asks for a device's
 * signature). With `close: false` ("Stop watching") it only stops: no new firing, waiting opens cancelled,
 * and every open position stays open with its stop and target still managed: practice ones by the engine's
 * position watcher (watchPositions reads every open position, whatever its strategy's status), live
 * Hyperliquid ones resting on the venue (reconciled as before), other live ones raising an urgent close
 * when they hit.
 */
export async function killStrategy(strategyId: string, userId: string, notify?: Notify, o: { close?: boolean } = {}): Promise<string> {
  const s = await one<any>("select * from strategies where id = $1 and user_id = $2", [strategyId, userId]);
  if (!s) throw new Error("no such strategy");
  await q("update strategies set status = 'stopped', stopped_at = now() where id = $1", [strategyId]);
  await cancelRequests({ strategyId }, "the strategy was stopped by you");
  if (o.close === false) {
    const n = (await one<{ n: number }>("select count(*)::int as n from positions where strategy_id = $1 and closed_at is null", [strategyId]))!.n;
    return n ? `stopped watching; ${n} open ${n === 1 ? "position keeps its" : "positions keep their"} stop and target` : "stopped, nothing was open";
  }
  const open = await q<any>("select p.*, a.user_id from positions p join accounts a on a.id = p.account_id where p.strategy_id = $1 and p.closed_at is null", [strategyId]);
  const r = await closeOrAsk(open, "stopped by you", { notify });
  return [...r.closed, ...r.failed, ...(r.asked.length ? [needsDevice(r.asked.length).trim()] : [])].join("; ") || "stopped, nothing was open";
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
      await reconcilePositions(notify).catch((e) => console.error(`[engine] reconcile: ${(e as Error).message}`));
      await enforceLimits(notify);
    } finally {
      busy = false;
    }
  }, everyMs);
  return () => clearInterval(t);
}
