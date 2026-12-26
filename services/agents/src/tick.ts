// One decision tick of one agent: what it sees, what the model says, what the checks allow, and the trade
// request that goes to the owner (docs/KEYS.md N5: an agent never opens or closes early without an approve;
// its stops, targets and halts still act by themselves). Every tick is stored in agent_ticks, including the ones that did nothing.
import type { Action, AgentCite, AgentDecision, Limits } from "@tome/core";
import { q, one, config } from "@tome/db";
import { requestTrade, requestClose, markFor, pnlUsd, budgetUsed, LimitError } from "@tome/executor";
import { findIdeas } from "@tome/ideas";
import { market, readSignal } from "@tome/signals";
import { checkDecision, haltReason, type Check, type CheckCtx } from "./checks.ts";
import { agentVersion, decide as realDecide, checkCitesWithModel as realCheck, type Decide, type CheckCitesModel, type ModelUsage } from "./model.ts";
import { agentPnl, ensureStrategy, openPositions, stopAgent, type AgentDeps, type AgentRow } from "./store.ts";

export type Notify = (userId: string, event: Record<string, unknown>) => void;
export interface TickDeps extends AgentDeps { decide?: Decide; checkCites?: CheckCitesModel }
export interface TickResult { tickId: string; outcome: string; detail: string; positionId?: string; requestId?: string; cites: AgentCite[]; checks: Check[]; decision: AgentDecision | null }

/** Hyperliquid's smallest order, in USD of position value. A venue rule, not a tome setting. */
const HL_MIN_NOTIONAL_USD = 10;
const r2 = (n: number) => Math.round(n * 100) / 100;

async function marketView(a: AgentRow) {
  const out: Record<string, unknown>[] = [];
  for (const m of a.markets) {
    try {
      if (a.venue === "hyperliquid") {
        const c = await market.perp(m);
        out.push({ market: c.coin, price: c.mid ?? c.mark, change24hPct: +c.change24hPct.toFixed(2), fundingPctPerHour: +(c.fundingHourly * 100).toFixed(5), openInterestUsd: Math.round(c.openInterestUsd), volume24hUsd: Math.round(c.dayVolumeUsd), maxLeverage: c.maxLeverage });
      } else {
        const r = await readSignal({ id: "p", kind: "price", label: "price", params: { venue: "solana", market: m } });
        out.push(r.ok ? { market: m, priceUsd: r.value, source: r.source } : { market: m, unavailable: r.reason });
      }
    } catch (e) {
      out.push({ market: m, unavailable: (e as Error).message });
    }
  }
  return out;
}

async function positionView(open: any[]) {
  const out: Record<string, unknown>[] = [];
  for (const p of open) {
    const row: Record<string, unknown> = { market: p.market, side: p.side, entryPrice: Number(p.entry_px), size: Number(p.size), marginUsd: p.margin_usd === null ? null : Number(p.margin_usd), stopPrice: p.stop_px === null ? null : Number(p.stop_px), targetPrice: p.target_px === null ? null : Number(p.target_px), openedAt: p.opened_at };
    try { const mark = await markFor(p); row.price = mark; row.pnlUsd = r2(pnlUsd(p.side, Number(p.entry_px), mark, Number(p.size))); } catch { row.price = "unavailable right now"; }
    out.push(row);
  }
  return out;
}

async function callsToday(agentId: string): Promise<number> {
  return (await one<{ n: number }>("select coalesce(sum((usage->>'calls')::int), 0)::int as n from agent_ticks where agent_id = $1 and at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'", [agentId]))!.n;
}

async function store(a: AgentRow, t: { context: unknown; retrieved: string[]; decision: AgentDecision | null; checks: Check[]; cites: AgentCite[]; outcome: string; detail: string; positionId?: string; usage: ModelUsage[] }): Promise<string> {
  const usage = { calls: t.usage.length, input_tokens: t.usage.reduce((s, u) => s + u.input_tokens + u.cache_creation_input_tokens, 0), cached_tokens: t.usage.reduce((s, u) => s + u.cache_read_input_tokens, 0), output_tokens: t.usage.reduce((s, u) => s + u.output_tokens, 0), models: [...new Set(t.usage.map((u) => u.model))] };
  const row = await one<{ id: string }>(
    `insert into agent_ticks (agent_id, context, retrieved, decision, checks, cites, outcome, detail, position_id, model_version, usage)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
    [a.id, JSON.stringify(t.context), JSON.stringify(t.retrieved), t.decision ? JSON.stringify(t.decision) : null, JSON.stringify(t.checks), JSON.stringify(t.cites), t.outcome, t.detail.slice(0, 2000), t.positionId ?? null, agentVersion(), JSON.stringify(usage)],
  );
  return row!.id;
}

/** Run one tick now. The caller has already decided the agent is due (the loop) or was asked to (the owner). */
export async function tickAgent(a: AgentRow, notify: Notify, deps: TickDeps = {}): Promise<TickResult> {
  const usage: ModelUsage[] = [];
  const budget = Number(a.budget_usd);
  const finish = async (t: { context?: unknown; retrieved?: string[]; decision?: AgentDecision | null; checks?: Check[]; cites?: AgentCite[]; outcome: string; detail: string; positionId?: string; requestId?: string }): Promise<TickResult> => {
    for (const u of usage) await deps.recordUsage?.(a.user_id, u.model, "agent", u as unknown as Record<string, number>).catch(() => {});
    const tickId = await store(a, { context: t.context ?? {}, retrieved: t.retrieved ?? [], decision: t.decision ?? null, checks: t.checks ?? [], cites: t.cites ?? [], outcome: t.outcome, detail: t.detail, positionId: t.positionId, usage });
    await q("update agents set last_tick_at = now() where id = $1", [a.id]);
    // the request remembers its tick, so the log shows what became of it once the owner answers
    if (t.requestId) await q("update trade_requests set meta = meta || $2::jsonb where id = $1", [t.requestId, JSON.stringify({ tickId })]);
    if (t.outcome !== "none" && t.outcome !== "skipped") notify(a.user_id, { type: "agent", agentId: a.id, name: a.name, mode: a.mode, outcome: t.outcome, detail: t.detail, tickId, positionId: t.positionId });
    return { tickId, outcome: t.outcome, detail: t.detail, positionId: t.positionId, requestId: t.requestId, cites: t.cites ?? [], checks: t.checks ?? [], decision: t.decision ?? null };
  };

  try {
    const strategyId = await ensureStrategy(a);
    // 1. risk first: an agent past its daily loss or drawdown limit halts and closes, with no model call
    const pnl = await agentPnl(a);
    const peak = Math.max(Number(a.peak_equity_usd ?? budget), pnl.equityUsd, budget);
    if (peak !== Number(a.peak_equity_usd ?? 0)) await q("update agents set peak_equity_usd = $2 where id = $1", [a.id, peak]);
    const riskRoom = { budgetUsd: budget, risk: a.risk, dayPnlUsd: pnl.dayUsd, equityUsd: pnl.equityUsd, peakEquityUsd: peak };
    const halt = haltReason(riskRoom);
    if (halt) {
      const { closed } = await stopAgent(a.user_id, a.id, { close: true, status: "halted", reason: halt, notify });
      return finish({ context: { pnl }, outcome: "halted", detail: `Halted: ${halt}. ${closed.join("; ")}`.trim() });
    }
    // 2. things that skip the tick without spending on the model
    if (a.mode === "live") {
      const r = deps.ready ? await deps.ready(a.user_id, a.venue) : { ready: false, why: "live trading is not available here" };
      if (!r.ready) return finish({ outcome: "skipped", detail: `Not trading: ${r.why ?? "the venue is not connected"}.` });
    }
    // a request the owner has not answered yet: do not think (or spend) again until they have
    const waiting = await one("select 1 from trade_requests where agent_id = $1 and (status = 'approved' or (status = 'pending' and expires_at > now()))", [a.id]);
    if (waiting) return finish({ outcome: "skipped", detail: "Not thinking: a trade request is waiting for your answer." });
    const cap = deps.usageToday ? await deps.usageToday(a.user_id) : null;
    if (cap?.over) return finish({ outcome: "skipped", detail: (cap as { global?: boolean }).global ? "Not thinking: tome reached today's usage limit for everyone. It resets at midnight UTC." : `Not thinking: you reached today's usage limit ($${cap.capUsd}). It resets at midnight UTC.` });
    const maxCalls = Number(await config("agents.daily_model_calls"));
    if ((await callsToday(a.id)) >= maxCalls) return finish({ outcome: "skipped", detail: `Not thinking: this agent used its ${maxCalls} model calls for today.` });

    // 3. what the agent sees
    const open = await openPositions(a);
    const used = await budgetUsed(strategyId);
    const markets = await marketView(a);
    const positions = await positionView(open);
    const poolOk = a.use_idea_pool && (deps.ideaPool ? await deps.ideaPool(a.user_id) : true);
    const found = poolOk ? await findIdeas(a.user_id, `${a.mandate} ${a.markets.join(" ")}`, Number(await config("agents.retrieval_limit"))) : [];
    const retrieved = found.map((i) => ({ id: i.id, yours: i.yours }));
    const risk = {
      budgetUsd: budget, budgetFreeUsd: r2(Math.max(0, budget - used)), maxLeverage: Number(a.max_leverage),
      perTradeRiskPctOfBudget: a.risk.perTradePct, perTradeRiskUsd: r2((budget * a.risk.perTradePct) / 100),
      pnlTodayUsd: r2(pnl.dayUsd), dailyLossLimitUsd: r2((budget * a.risk.dailyLossPct) / 100), pnlAllTimeUsd: r2(pnl.totalUsd),
    };
    const context = { markets, positions, risk, mode: a.mode };

    // 4. the model proposes
    const { decision, usage: u1 } = await (deps.decide ?? realDecide)({
      name: a.name, brief: a.mandate, venue: a.venue, markets, positions, risk,
      ideas: found.map((i) => ({ id: i.id, title: i.title, thesis: i.thesis, direction: i.direction, score: i.score, author: i.author, yours: i.yours })),
    });
    usage.push(u1);
    const base = { context, retrieved: retrieved.map((r) => r.id), decision };
    if (decision.action === "none") return finish({ ...base, outcome: "none", detail: decision.thesis });

    // 5. deterministic checks
    const ctx: CheckCtx = { markets: a.markets, venue: a.venue, budgetUsd: budget, budgetUsedUsd: used, maxLeverage: Number(a.max_leverage), risk: a.risk, held: open.map((p) => p.market), retrieved, minNotionalUsd: a.venue === "hyperliquid" ? HL_MIN_NOTIONAL_USD : 0 };
    const checked = checkDecision(decision, ctx);
    const checks = [...checked.checks];
    if (!checked.ok || !checked.planned) return finish({ ...base, checks, outcome: "refused", detail: checks.filter((c) => !c.ok).map((c) => c.note).join(" ") || "The decision did not pass the checks." });
    const plan = checked.planned;

    // alerts mode only tells the owner what it would do; it never asks for a trade (Live asks before every trade)
    if (a.mode === "alerts") {
      const what = plan.kind === "close" ? `close ${plan.market}` : `${plan.side ?? "buy"} ${plan.market}`;
      return finish({ ...base, checks, outcome: "alert", detail: `Would ${what} (alerts only, nothing was asked or traded). ${decision.thesis}` });
    }

    if (plan.kind === "close") {
      // closing early is the agent's own decision, not a stop or a target, so the owner is asked first
      const held = open.filter((p) => p.market.toLowerCase() === plan.market.toLowerCase());
      const req = await requestClose({ userId: a.user_id, source: "agent", agentId: a.id, strategyId, positionIds: held.map((p) => p.id), reason: "agent decision", plan: decision.thesis, meta: { name: a.name } }, { notify });
      if (!req) return finish({ ...base, checks, outcome: "refused", detail: `Nothing open in ${plan.market} to close.` });
      return finish({ ...base, checks, outcome: "asked", detail: `Asked you to approve: ${req.summary}. ${decision.thesis}`, requestId: req.id });
    }

    // 6. a second, cheaper model confirms each cited idea really supports the thesis
    let cites = checked.cites;
    if (cites.length > 0) {
      const byId = new Map(found.map((i) => [i.id, i]));
      try {
        const { verdicts, usage: u2 } = await (deps.checkCites ?? realCheck)({
          thesis: decision.thesis, market: plan.market, side: plan.side ?? "long",
          ideas: cites.map((c) => { const i = byId.get(c.ideaId)!; return { id: i.id, title: i.title, thesis: i.thesis, direction: i.direction }; }),
        });
        usage.push(u2);
        const ok = new Map(verdicts.map((v) => [v.ideaId, v]));
        cites = cites.filter((c) => {
          const v = ok.get(c.ideaId);
          if (v?.supports) { checks.push({ check: "citation", ok: true, note: `"${byId.get(c.ideaId)?.title ?? c.ideaId}" supports the thesis: ${v.why}` }); return true; }
          checks.push({ check: "citation", ok: false, note: `Dropped the citation of "${byId.get(c.ideaId)?.title ?? c.ideaId}": ${v?.why ?? "the checker did not confirm it"}.` });
          return false;
        });
      } catch (e) {
        // no confirmation means no attribution; the trade itself does not depend on the checker
        checks.push({ check: "citation", ok: false, note: `Citations dropped: the checker could not run (${(e as Error).message}).` });
        cites = [];
      }
    }

    // 7. the owner is asked; on approve the executor places it, inside the same limits again, with no model call
    const action: Action = {
      id: `agent-${Date.now()}`, venue: a.venue, kind: a.venue === "solana" ? "buy" : "open", market: plan.market,
      side: a.venue === "solana" ? undefined : plan.side, size: { usd: plan.marginUsd! }, leverage: plan.leverage, stopPct: plan.stopPct, targetPct: plan.targetPct,
      label: `${a.name}: ${plan.side ?? "buy"} ${plan.market}`,
    };
    const limits: Limits = { budgetUsd: budget, maxPerTradeUsd: budget, maxLeverage: Number(a.max_leverage), dailyLossUsd: (budget * a.risk.dailyLossPct) / 100, maxRuns: 1 };
    let req;
    try {
      req = await requestTrade({ userId: a.user_id, source: "agent", agentId: a.id, strategyId, action, limits, plan: decision.thesis, meta: { name: a.name, cites } }, { notify });
    } catch (e) {
      const why = (e as Error).message;
      checks.push({ check: e instanceof LimitError ? "limit" : "venue", ok: false, note: why });
      return finish({ ...base, checks, cites: [], outcome: "refused", detail: `Not placed: ${why}.` });
    }
    // citations are stored when the request executes (request.ts afterOpen), against the position it opens
    return finish({ ...base, checks, cites, outcome: "asked", detail: `Asked you to approve: ${req.summary}. ${decision.thesis}`, requestId: req.id });
  } catch (e) {
    return finish({ outcome: "error", detail: (e as Error).message });
  }
}
