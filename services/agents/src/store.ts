// Agents in the database: create, edit, start, stop, delete, and the views the API returns. An agent
// always belongs to one user; every query here is scoped by that user's id.
import { AgentRisk, AgentSpec, type StrategyDraft } from "@tome/core";
import { q, one, config } from "@tome/db";
import { closeOrAsk, markFor, pnlUsd, cancelRequests } from "@tome/executor";
import { market } from "@tome/signals";

export interface AgentRow {
  id: string; user_id: string; name: string; mandate: string; markets: string[]; venue: "hyperliquid" | "solana"; mode: "practice" | "live";
  budget_usd: string; max_leverage: string; risk: AgentRisk; tick_secs: number; last_tick_at: Date | null; strategy_id: string | null;
  peak_equity_usd: string | null; use_idea_pool: boolean; royalty_bps: number; status: "stopped" | "running" | "halted"; halted_reason: string | null;
  created_at: Date; deleted_at: Date | null;
}

/** Injected by the API: whether a venue is connected and ready for live trading, model usage, the spend cap. */
export interface AgentDeps {
  ready?: (userId: string, venue: "hyperliquid" | "solana") => Promise<{ ready: boolean; why?: string }>;
  recordUsage?: (userId: string, model: string, purpose: string, usage: Record<string, number>) => Promise<void>;
  usageToday?: (userId: string) => Promise<{ over: boolean; capUsd: number }>;
  /** false while the owner has an overdue royalty bill: the agent then trades without the idea pool */
  ideaPool?: (userId: string) => Promise<boolean>;
}

export async function riskDefaults(): Promise<AgentRisk> {
  return {
    perTradePct: Number(await config("agents.default_per_trade_pct")),
    dailyLossPct: Number(await config("agents.default_daily_loss_pct")),
    maxDrawdownPct: Number(await config("agents.default_max_drawdown_pct")),
  };
}

export async function agentDefaults() {
  return {
    risk: await riskDefaults(),
    minTickSecs: Number(await config("agents.min_tick_secs")),
    defaultTickSecs: Number(await config("agents.default_tick_secs")),
    maxPerUser: Number(await config("agents.max_per_user")),
    dailyModelCalls: Number(await config("agents.daily_model_calls")),
    defaultRoyaltyBps: Number(await config("royalty.default_bps")),
    maxRoyaltyBps: Number(await config("royalty.max_bps")),
  };
}

/** Hyperliquid markets are stored under the venue's own name (so "nvda" becomes "xyz:NVDA"); unknown ones are refused. */
async function resolveMarkets(venue: string, markets: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const m of markets) {
    if (venue === "hyperliquid") {
      let coin: string;
      try { coin = (await market.perp(m)).coin; } catch { throw new Error(`${m} is not a Hyperliquid market`); }
      if (!out.includes(coin)) out.push(coin);
    } else {
      if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(m)) throw new Error(`${m} is not a Solana token address`);
      if (!out.includes(m)) out.push(m);
    }
  }
  return out;
}

async function normalise(spec: AgentSpec) {
  const d = await agentDefaults();
  const risk = AgentRisk.parse({ ...d.risk, ...spec.risk });
  const tickSecs = spec.tickSecs ?? d.defaultTickSecs;
  if (tickSecs < d.minTickSecs) throw new Error(`An agent can think at most every ${d.minTickSecs} seconds.`);
  const royaltyBps = spec.royaltyBps ?? d.defaultRoyaltyBps;
  if (royaltyBps > d.maxRoyaltyBps) throw new Error(`The idea royalty can be at most ${d.maxRoyaltyBps / 100}%.`);
  const maxLeverage = spec.venue === "solana" ? 1 : spec.maxLeverage;
  return { risk, tickSecs, royaltyBps, maxLeverage, markets: await resolveMarkets(spec.venue, spec.markets) };
}

const mine = (userId: string, id: string) => one<AgentRow>("select * from agents where id = $1 and user_id = $2 and deleted_at is null", [id, userId]);

export async function createAgent(userId: string, input: unknown): Promise<AgentRow> {
  const spec = AgentSpec.parse(input);
  const d = await agentDefaults();
  const n = (await one<{ n: number }>("select count(*)::int as n from agents where user_id = $1 and deleted_at is null", [userId]))!.n;
  if (n >= d.maxPerUser) throw new Error(`You can have up to ${d.maxPerUser} agents. Delete one first.`);
  const x = await normalise(spec);
  const row = await one<AgentRow>(
    `insert into agents (user_id, name, mandate, markets, venue, mode, budget_usd, max_leverage, risk, tick_secs, use_idea_pool, royalty_bps)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning *`,
    [userId, spec.name, spec.brief, JSON.stringify(x.markets), spec.venue, spec.mode, spec.budgetUsd, x.maxLeverage, JSON.stringify(x.risk), x.tickSecs, spec.useIdeaPool, x.royaltyBps],
  );
  return row!;
}

/** Edit a stopped agent. A running agent is stopped first by the owner, so limits never change under a live decision. */
export async function updateAgent(userId: string, id: string, input: unknown): Promise<AgentRow> {
  const cur = await mine(userId, id);
  if (!cur) throw new Error("no such agent");
  if (cur.status === "running") throw new Error("Stop the agent before changing it.");
  const spec = AgentSpec.parse({
    name: cur.name, brief: cur.mandate, markets: cur.markets, venue: cur.venue, mode: cur.mode, budgetUsd: Number(cur.budget_usd),
    maxLeverage: Number(cur.max_leverage), risk: cur.risk, tickSecs: cur.tick_secs, useIdeaPool: cur.use_idea_pool, royaltyBps: cur.royalty_bps,
    ...(input as object),
  });
  if (spec.venue !== cur.venue && (await openPositions(cur)).length > 0) throw new Error("Close its positions before changing the venue.");
  const x = await normalise(spec);
  const row = await one<AgentRow>(
    `update agents set name = $3, mandate = $4, markets = $5, venue = $6, mode = $7, budget_usd = $8, max_leverage = $9, risk = $10, tick_secs = $11,
       use_idea_pool = $12, royalty_bps = $13, updated_at = now() where id = $1 and user_id = $2 returning *`,
    [id, userId, spec.name, spec.brief, JSON.stringify(x.markets), spec.venue, spec.mode, spec.budgetUsd, x.maxLeverage, JSON.stringify(x.risk), x.tickSecs, spec.useIdeaPool, x.royaltyBps],
  );
  return row!;
}

/**
 * The strategy row an agent's orders, positions and citations hang from. It is never run by the engine
 * (status stays 'stopped' and its one trigger can never be true); the engine only watches its positions'
 * stops and targets like any other position.
 */
export async function ensureStrategy(a: AgentRow): Promise<string> {
  if (a.strategy_id) {
    await q("update strategies set mode = $2 where id = $1 and mode <> $2", [a.strategy_id, a.mode]);
    return a.strategy_id;
  }
  const budget = Number(a.budget_usd);
  const draft: StrategyDraft = {
    name: `Agent: ${a.name}`.slice(0, 80),
    thesis: a.mandate,
    signals: [{ id: "agent", kind: "time", label: "Decided by the agent, not by a trigger", params: {} }],
    triggers: [{ id: "never", signal: "agent", op: "lt", value: -1, label: "Never fires: the agent places these trades itself" }],
    actions: [{ id: "agent", venue: a.venue, kind: a.venue === "solana" ? "buy" : "open", market: a.markets[0]!, side: a.venue === "solana" ? undefined : "long", size: { pctOfBudget: 1 }, leverage: 1, label: "Placed by the agent" }],
    limits: { budgetUsd: budget, maxPerTradeUsd: budget, maxLeverage: Number(a.max_leverage), maxRuns: 1 },
    checkEverySecs: 3600,
    citedIdeas: [],
  };
  const s = await one<{ id: string }>(
    "insert into strategies (user_id, agent_id, draft, mode, status) values ($1,$2,$3,$4,'stopped') returning id",
    [a.user_id, a.id, JSON.stringify(draft), a.mode],
  );
  await q("update agents set strategy_id = $2 where id = $1", [a.id, s!.id]);
  a.strategy_id = s!.id;
  return s!.id;
}

export async function openPositions(a: Pick<AgentRow, "strategy_id">): Promise<any[]> {
  if (!a.strategy_id) return [];
  return q<any>("select p.*, acc.user_id from positions p join accounts acc on acc.id = p.account_id where p.strategy_id = $1 and p.closed_at is null order by p.opened_at", [a.strategy_id]);
}

export interface AgentPnl { realisedUsd: number; unrealisedUsd: number; totalUsd: number; dayUsd: number; equityUsd: number; open: number; closed: number; unpriced: number }

/** Realised and unrealised P&L of everything the agent has traded. Positions that cannot be priced now are counted in `unpriced`. */
export async function agentPnl(a: Pick<AgentRow, "strategy_id" | "budget_usd">): Promise<AgentPnl> {
  const budget = Number(a.budget_usd);
  if (!a.strategy_id) return { realisedUsd: 0, unrealisedUsd: 0, totalUsd: 0, dayUsd: 0, equityUsd: budget, open: 0, closed: 0, unpriced: 0 };
  const r = await one<{ all_time: string | null; today: string | null; n: number }>(
    `select sum(pnl_usd) as all_time, count(*)::int as n,
            sum(pnl_usd) filter (where closed_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc') as today
       from positions where strategy_id = $1 and closed_at is not null`,
    [a.strategy_id],
  );
  const open = await openPositions(a);
  let unrealised = 0, unpriced = 0;
  for (const p of open) {
    try { unrealised += pnlUsd(p.side, Number(p.entry_px), await markFor(p), Number(p.size)); } catch { unpriced++; }
  }
  const realised = Number(r?.all_time ?? 0);
  return { realisedUsd: realised, unrealisedUsd: unrealised, totalUsd: realised + unrealised, dayUsd: Number(r?.today ?? 0) + unrealised, equityUsd: budget + realised + unrealised, open: open.length, closed: r?.n ?? 0, unpriced };
}

export async function startAgent(userId: string, id: string, deps: AgentDeps = {}): Promise<AgentRow> {
  const a = await mine(userId, id);
  if (!a) throw new Error("no such agent");
  if (a.mode === "live") {
    if (!deps.ready) throw new Error("Live agents are not available here yet.");
    const r = await deps.ready(userId, a.venue);
    if (!r.ready) throw new Error(`Not ready to trade live on ${a.venue === "solana" ? "Solana" : "Hyperliquid"}: ${r.why ?? "connect it first"}`);
  }
  await ensureStrategy(a);
  // starting again after a halt is the owner's decision; the drawdown is measured from here
  const row = await one<AgentRow>("update agents set status = 'running', halted_reason = null, peak_equity_usd = null, last_tick_at = null, updated_at = now() where id = $1 returning *", [id]);
  return row!;
}

/** Stop thinking. With `close`, also close what it holds; without, positions keep their stops and targets. */
export async function stopAgent(userId: string, id: string, opts: { close?: boolean; status?: "stopped" | "halted"; reason?: string; notify?: (userId: string, event: Record<string, unknown>) => void } = {}): Promise<{ agent: AgentRow; closed: string[] }> {
  const a = await mine(userId, id);
  if (!a) throw new Error("no such agent");
  const row = await one<AgentRow>("update agents set status = $2, halted_reason = $3, updated_at = now() where id = $1 returning *", [id, opts.status ?? "stopped", opts.reason ?? null]);
  // a request still waiting for an answer dies with the stop
  await cancelRequests({ agentId: id }, `the agent was ${opts.status ?? "stopped"}${opts.reason ? `: ${opts.reason}` : ""}`);
  const closed: string[] = [];
  if (opts.close) {
    // practice positions close here; a live one needs a signature from the owner's device, so it becomes an urgent close request
    const r = await closeOrAsk(await openPositions(a), opts.reason ?? "agent stopped", { notify: opts.notify, agentId: id, meta: { name: a.name } });
    closed.push(...r.closed, ...r.failed.map((f) => `could not close: ${f}`));
    if (r.asked.length) closed.push(`${r.asked.length} live ${r.asked.length === 1 ? "position needs" : "positions need"} your signature on a device that holds the key`);
  }
  return { agent: row!, closed };
}

export async function deleteAgent(userId: string, id: string): Promise<{ closed: string[] }> {
  const { closed } = await stopAgent(userId, id, { close: true, reason: "agent deleted" });
  const a = await mine(userId, id);
  if (a && (await openPositions(a)).length > 0) throw new Error(`Some positions could not be closed, so the agent was stopped but kept: ${closed.join("; ")}`);
  await q("update agents set deleted_at = now() where id = $1 and user_id = $2", [id, userId]);
  return { closed };
}

const view = (a: AgentRow, pnl: AgentPnl) => ({
  id: a.id, name: a.name, brief: a.mandate, markets: a.markets, venue: a.venue, mode: a.mode, budgetUsd: Number(a.budget_usd), maxLeverage: Number(a.max_leverage),
  risk: a.risk, tickSecs: a.tick_secs, lastTickAt: a.last_tick_at, useIdeaPool: a.use_idea_pool, royaltyBps: a.royalty_bps, status: a.status, haltedReason: a.halted_reason,
  createdAt: a.created_at, pnl,
});
export type AgentView = ReturnType<typeof view>;

export async function listAgents(userId: string): Promise<AgentView[]> {
  const rows = await q<AgentRow>("select * from agents where user_id = $1 and deleted_at is null order by created_at desc", [userId]);
  return Promise.all(rows.map(async (a) => view(a, await agentPnl(a))));
}

export async function getAgent(userId: string, id: string, opts: { ticks?: number } = {}) {
  const a = await mine(userId, id);
  if (!a) return null;
  const ticks = await q<any>(
    "select id, at, context, retrieved, decision, checks, cites, outcome, detail, position_id, model_version from agent_ticks where agent_id = $1 order by id desc limit $2",
    [id, Math.min(opts.ticks ?? 30, 200)],
  );
  const positions = a.strategy_id
    ? await q<any>("select id, mode, venue, market, side, entry_px, size, stop_px, target_px, margin_usd, opened_at, closed_at, exit_px, pnl_usd from positions where strategy_id = $1 order by opened_at desc limit 100", [a.strategy_id])
    : [];
  const citations = a.strategy_id
    ? await q<any>(
        `select c.position_id, c.idea_id, c.w, c.created_at, i.title, u.username as author
           from citations c join ideas i on i.id = c.idea_id join users u on u.id = i.author_id
          where c.strategy_id = $1 order by c.id desc limit 200`,
        [a.strategy_id],
      )
    : [];
  // titles for every idea a tick showed or cited, so the log can name them
  const ids = [...new Set(ticks.flatMap((t) => [...(t.retrieved ?? []), ...((t.cites ?? []) as any[]).map((c) => c.ideaId)]))];
  const ideas = ids.length ? await q<{ id: string; title: string | null }>("select id, title from ideas where id = any($1)", [ids]) : [];
  const callsToday = (await one<{ n: number }>("select coalesce(sum((usage->>'calls')::int), 0)::int as n from agent_ticks where agent_id = $1 and at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'", [id]))!.n;
  return { agent: view(a, await agentPnl(a)), ticks, positions, citations, ideaTitles: Object.fromEntries(ideas.map((i) => [i.id, i.title])), callsToday, defaults: await agentDefaults() };
}

export { mine as agentOf };
