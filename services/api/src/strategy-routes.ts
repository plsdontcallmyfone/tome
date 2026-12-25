// The workflow view's server side (docs/WORKFLOW.md W1): a strategy's draft can be edited, every edit is
// a new revision, and the page reads the strategy's own readings, results and activity from here.
// Editing never changes what is running: a running strategy must be stopped first, and a saved edit
// leaves the strategy as a draft until the user presses Start again.
import http from "node:http";
import { StrategyDraft } from "@tome/core";
import { db, q, one, config } from "@tome/db";
import { market } from "@tome/signals";
import { budgetUsed, cashOf, markFor, pnlUsd, practiceFeeUsd, usdOf } from "@tome/executor";

type Json = (res: http.ServerResponse, code: number, body: unknown) => void;
export type RevisionSource = "chat" | "edit" | "restore" | "created";

/** A refused edit. `code` is the HTTP answer: 400 not valid, 404 not this user's, 409 running. */
export class StrategyEditError extends Error {
  code: 400 | 404 | 409;
  issues?: string[];
  constructor(code: 400 | 404 | 409, message: string, issues?: string[]) {
    super(message);
    this.code = code;
    this.issues = issues;
  }
}

/**
 * The checks every draft passes before it is stored (draft_strategy, revise_strategy, the save route):
 * the StrategyDraft shape, then each Hyperliquid action's market must exist and allow its leverage.
 */
export async function checkDraft(input: unknown): Promise<{ ok: true; draft: StrategyDraft } | { ok: false; error: string; issues?: string[] }> {
  const p = StrategyDraft.safeParse(input);
  if (!p.success) return { ok: false, error: "invalid strategy", issues: p.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  for (const a of p.data.actions) {
    if (a.venue !== "hyperliquid") continue;
    const c = await market.perp(a.market).catch(() => null);
    if (!c) return { ok: false, error: `${a.market} is not a Hyperliquid perp` };
    if ((a.leverage ?? 1) > c.maxLeverage) return { ok: false, error: `${a.market} allows at most ${c.maxLeverage}x` };
  }
  return { ok: true, draft: p.data };
}

/** A strategy made before revisions existed, or by a path that does not write one, gets its draft as its current revision. */
const ENSURE_FIRST = `insert into strategy_revisions (strategy_id, n, draft, source, created_at)
  select id, revision, draft, 'created', created_at from strategies where id = $1
  on conflict (strategy_id, n) do nothing`;

/**
 * Save a new draft as the next revision of the user's own strategy. Refused while it runs. A stopped,
 * done or failed strategy becomes a draft again: the user starts it themselves.
 */
export async function saveRevision(userId: string, strategyId: string, draftInput: unknown, opts: { note?: string | null; source: RevisionSource }): Promise<{ revision: number; draft: StrategyDraft }> {
  // an agent's strategy row belongs to the agent (its orders hang from it); it is not edited here
  const own = await one<{ status: string }>("select status from strategies where id = $1 and user_id = $2 and agent_id is null", [strategyId, userId]);
  if (!own) throw new StrategyEditError(404, "not found");
  if (own.status === "running") throw new StrategyEditError(409, "This strategy is running. Stop it before editing.");
  const checked = await checkDraft(draftInput);
  if (!checked.ok) throw new StrategyEditError(400, checked.error, checked.issues);
  const noteMax = Number(await config<number>("strategy.note_max_chars"));
  const note = opts.note?.trim() ? opts.note.trim().slice(0, noteMax) : null;
  const c = await db().connect();
  try {
    await c.query("begin");
    // the row is locked, so a Start pressed at the same moment either wins (and this is refused) or waits
    const s = (await c.query("select status, revision from strategies where id = $1 and user_id = $2 and agent_id is null for update", [strategyId, userId])).rows[0];
    if (!s) throw new StrategyEditError(404, "not found");
    if (s.status === "running") throw new StrategyEditError(409, "This strategy is running. Stop it before editing.");
    await c.query(ENSURE_FIRST, [strategyId]);
    const last = (await c.query("select coalesce(max(n), 0)::int as n from strategy_revisions where strategy_id = $1", [strategyId])).rows[0].n as number;
    const n = Math.max(last, Number(s.revision)) + 1;
    const json = JSON.stringify(checked.draft);
    await c.query("insert into strategy_revisions (strategy_id, n, draft, note, source) values ($1,$2,$3,$4,$5)", [strategyId, n, json, note, opts.source]);
    // an edit ends whatever refusal the page was showing (strategies.refusal)
    await c.query("update strategies set draft = $2, revision = $3, refusal = null, status = case when status in ('stopped', 'done', 'error') then 'draft' else status end where id = $1", [strategyId, json, n]);
    await c.query("commit");
    return { revision: n, draft: checked.draft };
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
  }
}

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

/** What a strategy may spend and has spent, for the Spends strip (GET /api/strategies/:id `spend`). Null where unset. */
export async function spendOf(s: { id: string; runs: number; draft: any }) {
  const d = s.draft ?? {}, L = d.limits ?? {};
  return {
    budgetUsd: num(L.budgetUsd), perTradeUsd: num(L.maxPerTradeUsd), maxRuns: num(L.maxRuns ?? 1), runs: Number(s.runs ?? 0),
    dailyLossUsd: num(L.dailyLossUsd), expiresAt: (L.expiresAt as string | undefined) ?? null, checkEverySecs: num(d.checkEverySecs ?? 30),
    // margin (or spend) at work in its open positions now: what the budget is measured against
    usedUsd: await budgetUsed(s.id),
  };
}

/**
 * Practice: the first open (or buy) of the draft must be payable from practice USDC, its margin plus the fee the
 * venue charges on it (the same fee rows a fill pays). Null when it is, or when there is no open to pay for.
 */
export async function startCashRefusal(userId: string, draft: StrategyDraft): Promise<{ error: string; cashUsd: number; neededUsd: number } | null> {
  const a = draft.actions.find((x) => x.kind === "open" || x.kind === "buy");
  if (!a) return null;
  let usd: number;
  try { usd = usdOf(a, draft.limits); } catch { return null; } // a size above the per-trade limit is refused when it fires, with its own reason
  let fee = 0;
  if (a.venue === "hyperliquid") fee = a.market.startsWith("outcome:") ? 0 : await practiceFeeUsd("hl_perp", usd * Math.min(a.leverage ?? 1, draft.limits.maxLeverage));
  else if (a.venue === "solana") fee = await practiceFeeUsd(a.network === "devnet" ? "sol_devnet" : "jupiter", usd); // left out = mainnet (Jupiter)
  else if (a.venue === "evm") fee = await practiceFeeUsd("evm", usd);
  const neededUsd = Math.round((usd + fee) * 1e6) / 1e6;
  const cashUsd = await cashOf(userId);
  if (cashUsd + 1e-9 >= neededUsd) return null;
  return { error: `Not enough practice USDC to start: you have $${cashUsd.toFixed(2)} and its first trade needs $${neededUsd.toFixed(2)} (margin plus fee). Lower the size or reset practice USDC.`, cashUsd, neededUsd };
}

/** `?limit=` within the configured bounds; anything unreadable falls back to the default. */
async function limitOf(u: URL, defKey: string, maxKey: string): Promise<number> {
  const [def, max] = [Number(await config<number>(defKey)), Number(await config<number>(maxKey))];
  const asked = Number(u.searchParams.get("limit"));
  return Math.min(max, Number.isInteger(asked) && asked > 0 ? asked : def);
}

/**
 * Fees a strategy's positions paid, in USD (positive). Practice: the practice ledger's `fee` rows of its positions
 * (open and close fees, migration 0033). Live: only what was recorded on its orders (orders.fee_builder, tome's
 * builder fee); Hyperliquid's own fee is not recorded, so with nothing recorded the answer is null, never a guess.
 */
export async function feesOf(strategyId: string, mode: "practice" | "live"): Promise<number | null> {
  if (mode === "practice") {
    const r = await one<{ s: string | null }>(
      "select -sum(l.amount_usd) as s from practice_ledger l join positions p on p.id = l.position_id where p.strategy_id = $1 and p.mode = 'practice' and l.kind = 'fee'",
      [strategyId],
    );
    return Number(r?.s ?? 0);
  }
  const r = await one<{ s: string | null; n: number }>("select sum(fee_builder) as s, count(fee_builder)::int as n from orders where strategy_id = $1 and mode = 'live'", [strategyId]);
  return r && r.n > 0 ? Number(r.s) : null;
}

// ------------------------------------------------------------------------------------------ the list

const money = (n: number) => `$${Number(n.toFixed(2))}`;
const shortId = (s: string) => (s.length > 14 ? `${s.slice(0, 4)}...${s.slice(-4)}` : s);
/** A market as words: a perp's coin, a prediction market side, a token address shortened. */
export function marketName(m: string): string {
  const o = /^outcome:(\d+):(yes|no)$/i.exec(m);
  if (o) return `${o[2]!.toLowerCase() === "yes" ? "Yes" : "No"} on prediction market ${o[1]}`;
  return shortId(m);
}
function actionWords(a: any, limits: any): string {
  const usd = a?.size && "usd" in a.size ? Number(a.size.usd) : a?.size?.pctOfBudget && limits?.budgetUsd ? (Number(limits.budgetUsd) * Number(a.size.pctOfBudget)) / 100 : null;
  const m = marketName(String(a?.market ?? ""));
  if (a?.kind === "open" && a?.side) return `${a.side === "short" ? "short" : "long"} ${m}${a.leverage && a.leverage !== 1 ? ` ${a.leverage}x` : ""}${usd !== null ? ` with ${money(usd)}` : ""}`;
  if (a?.kind === "open" || a?.kind === "buy") return `buy ${usd !== null ? `${money(usd)} of ` : ""}${m}`;
  if (a?.kind === "sell") return `sell ${m}`;
  return `close ${m}`;
}
const cap = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);
const lower = (s: string) => (s && !/^[A-Z]{2,}/.test(s) ? s[0]!.toLowerCase() + s.slice(1) : s);
const trimStop = (s: string) => s.replace(/[.?!\s]+$/, "");

/**
 * One plain sentence from the draft, made without a model: "When ETH is above 4000, long ETH 3x with $20."
 * With branches each action names its own triggers: "When good news, buy $5 of X; when bad news, short Y."
 */
export function describeDraft(d: any): string {
  const triggers: any[] = Array.isArray(d?.triggers) ? d.triggers : [];
  const actions: any[] = Array.isArray(d?.actions) ? d.actions : [];
  const label = new Map(triggers.map((t) => [t.id, trimStop(String(t.label ?? t.id))]));
  const all = triggers.map((t) => label.get(t.id)!).filter(Boolean);
  const join = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
  if (d?.watch) return `Tells you when ${lower(join(all)) || "its trigger holds"}.`.slice(0, 240);
  if (actions.length === 0) return `Watches for ${lower(join(all))}.`.slice(0, 240);
  const branched = actions.some((a) => Array.isArray(a.when) && a.when.length);
  if (!branched) return `When ${lower(join(all))}, ${join(actions.map((a) => actionWords(a, d.limits)))}.`.slice(0, 240);
  const parts = actions.map((a) => `when ${lower(join((a.when?.length ? a.when : triggers.map((t) => t.id)).map((id: string) => label.get(id) ?? id)))}, ${actionWords(a, d.limits)}`);
  return `${cap(parts.join("; "))}.`.slice(0, 240);
}

/** The markets a strategy trades or watches, for the icons: action markets first, then priced signals. */
export function assetsOf(d: any): string[] {
  const out: string[] = [];
  for (const a of d?.actions ?? []) if (a?.market) out.push(String(a.market));
  for (const sg of d?.signals ?? []) if (["price", "funding", "open_interest", "indicator"].includes(sg?.kind) && sg?.params?.market) out.push(String(sg.params.market));
  return [...new Set(out)];
}

export const LIST_SORTS = ["newest", "oldest", "pnl", "holdings"] as const;
export const LIST_STATUSES = ["draft", "running", "stopped", "done", "error"] as const;

/**
 * GET /api/strategies: the user's strategies (not agents'), newest first, at most 100, with what the list cards
 * show. Filtering and sorting happen here: `q` (name, thesis or description, any case), `status`, `sort`.
 * - holdingsUsd: what its open positions are worth now (cost plus unrealised P&L, at the live mark), in the
 *   strategy's own mode (live, else practice); 0 with nothing open; null when any open position cannot be priced.
 * - pnlUsd: all time, realised plus unrealised, less fees (practice: the ledger's fee rows; live: only fees
 *   recorded on its orders); null when an open position cannot be priced. pnlPct: pnlUsd over the cost basis
 *   of every position it opened in that mode, times 100; null when it opened none.
 * One query for every position; each Hyperliquid market is priced once for the whole list.
 */
export async function strategyList(userId: string, o: { q?: string | null; status?: string | null; sort?: string | null } = {}) {
  const rows = await q<any>("select id, draft, mode, status, runs, created_at, started_at, last_error from strategies where user_id = $1 and agent_id is null order by created_at desc limit 100", [userId]);
  const ids = rows.map((r) => r.id as string);
  const positions = ids.length
    ? await q<any>("select p.*, coalesce(p.network, a.network) as network from positions p join accounts a on a.id = p.account_id where p.strategy_id = any($1::uuid[])", [ids])
    : [];
  const fees = ids.length
    ? await q<{ strategy_id: string; mode: string; s: string }>(
      `select p.strategy_id, 'practice' as mode, -sum(l.amount_usd) as s from practice_ledger l join positions p on p.id = l.position_id
        where p.strategy_id = any($1::uuid[]) and p.mode = 'practice' and l.kind = 'fee' group by p.strategy_id
       union all
       select strategy_id, 'live' as mode, sum(fee_builder) as s from orders where strategy_id = any($1::uuid[]) and mode = 'live' and fee_builder is not null group by strategy_id`,
      [ids],
    )
    : [];
  const feeOf = new Map(fees.map((f) => [`${f.strategy_id}:${f.mode}`, Number(f.s)]));
  // one mark per Hyperliquid market for the whole list; spot and plugin marks depend on the size, so they are per position
  const marks = new Map<string, Promise<number | null>>();
  const markOf = (p: any) => {
    const key = p.venue === "hyperliquid" && !String(p.market).startsWith("outcome:") ? `hl:${p.market}` : `pos:${p.id}`;
    if (!marks.has(key)) marks.set(key, markFor(p).then((m) => (Number.isFinite(m) ? m : null), () => null));
    return marks.get(key)!;
  };
  const byStrategy = new Map<string, any[]>();
  for (const p of positions) byStrategy.set(p.strategy_id, [...(byStrategy.get(p.strategy_id) ?? []), p]);
  const items = await Promise.all(rows.map(async (s) => {
    const mode = s.mode === "live" ? "live" : "practice";
    const mine = (byStrategy.get(s.id) ?? []).filter((p) => p.mode === mode);
    let realised = 0, basis = 0, holdings: number | null = 0, unrealised: number | null = 0;
    for (const p of mine) {
      const cost = Number(p.cost_usd ?? p.margin_usd ?? Number(p.entry_px) * Number(p.size));
      if (Number.isFinite(cost)) basis += cost;
      if (p.closed_at) { realised += Number(p.pnl_usd ?? 0); continue; }
      const m = await markOf(p);
      if (m === null || holdings === null || unrealised === null) { holdings = null; unrealised = null; continue; }
      const u = pnlUsd(p.side, Number(p.entry_px), m, Number(p.size));
      unrealised += u;
      holdings += Number(p.margin_usd ?? Number(p.entry_px) * Number(p.size)) + u;
    }
    const fee = feeOf.get(`${s.id}:${mode}`) ?? 0;
    const pnl = unrealised === null ? null : realised + unrealised - fee;
    const description = describeDraft(s.draft);
    return {
      ...s, description, assets: assetsOf(s.draft), holdingsUsd: holdings, pnlUsd: pnl,
      pnlPct: pnl === null || !(basis > 0) ? null : (pnl / basis) * 100,
    };
  }));
  const needle = (o.q ?? "").trim().toLowerCase();
  let out = items.filter((x) => (!o.status || o.status === "all" || x.status === o.status)
    && (!needle || [x.draft?.name, x.draft?.thesis, x.description].some((v) => typeof v === "string" && v.toLowerCase().includes(needle))));
  const nullsLast = (a: number | null, b: number | null) => (a === null ? (b === null ? 0 : 1) : b === null ? -1 : b - a);
  if (o.sort === "oldest") out = out.reverse();
  else if (o.sort === "pnl") out.sort((a, b) => nullsLast(a.pnlUsd, b.pnlUsd));
  else if (o.sort === "holdings") out.sort((a, b) => nullsLast(a.holdingsUsd, b.holdingsUsd));
  return out;
}

export function strategyRoutes(json: Json, body: (req: http.IncomingMessage) => Promise<any>) {
  type H = (req: http.IncomingMessage, res: http.ServerResponse, c: { userId: string }, m: RegExpMatchArray) => Promise<void>;
  const mine = (id: string, userId: string) => one<{ id: string; mode: string; revision: number }>("select id, mode, revision from strategies where id = $1 and user_id = $2", [id, userId]);
  const refuse = (res: http.ServerResponse, e: unknown) => {
    if (!(e instanceof StrategyEditError)) throw e;
    json(res, e.code, e.issues ? { error: e.message, issues: e.issues } : { error: e.message });
  };
  const r: [string, RegExp, H][] = [
    ["GET", /^\/api\/strategies$/, async (req, res, c) => {
      const u = new URL(req.url ?? "/", "http://x");
      const status = u.searchParams.get("status"), sort = u.searchParams.get("sort");
      if (status && status !== "all" && !(LIST_STATUSES as readonly string[]).includes(status)) return json(res, 400, { error: `status must be all or one of ${LIST_STATUSES.join(", ")}` });
      if (sort && !(LIST_SORTS as readonly string[]).includes(sort)) return json(res, 400, { error: `sort must be one of ${LIST_SORTS.join(", ")}` });
      json(res, 200, await strategyList(c.userId, { q: u.searchParams.get("q")?.slice(0, 200), status, sort }));
    }],
    ["POST", /^\/api\/strategies\/([0-9a-f-]{36})\/draft$/, async (req, res, c, m) => {
      let b: any;
      try { b = await body(req); } catch { return json(res, 400, { error: "The request could not be read." }); }
      if (!b || typeof b !== "object" || b.draft === undefined) return json(res, 400, { error: "draft is required" });
      if (b.note !== undefined && b.note !== null && typeof b.note !== "string") return json(res, 400, { error: "note must be text" });
      try { json(res, 200, await saveRevision(c.userId, m[1]!, b.draft, { note: b.note, source: "edit" })); }
      catch (e) { refuse(res, e); }
    }],
    ["GET", /^\/api\/strategies\/([0-9a-f-]{36})\/revisions$/, async (_q, res, c, m) => {
      const s = await mine(m[1]!, c.userId);
      if (!s) return json(res, 404, { error: "not found" });
      await q(ENSURE_FIRST, [s.id]);
      const max = Number(await config<number>("strategy.revisions_list_max"));
      const revisions = await q("select n, note, source, created_at, draft from strategy_revisions where strategy_id = $1 order by n desc limit $2", [s.id, max]);
      json(res, 200, { current: s.revision, revisions });
    }],
    ["POST", /^\/api\/strategies\/([0-9a-f-]{36})\/revisions\/(\d{1,9})\/restore$/, async (_q, res, c, m) => {
      const s = await mine(m[1]!, c.userId);
      if (!s) return json(res, 404, { error: "not found" });
      await q(ENSURE_FIRST, [s.id]);
      const old = await one<{ n: number; draft: unknown }>("select n, draft from strategy_revisions where strategy_id = $1 and n = $2", [s.id, Number(m[2])]);
      if (!old) return json(res, 404, { error: "not found" });
      try { json(res, 200, await saveRevision(c.userId, s.id, old.draft, { note: `Restored revision ${old.n}`, source: "restore" })); }
      catch (e) { refuse(res, e); }
    }],
    ["GET", /^\/api\/strategies\/([0-9a-f-]{36})\/evaluations$/, async (req, res, c, m) => {
      const s = await mine(m[1]!, c.userId);
      if (!s) return json(res, 404, { error: "not found" });
      const limit = await limitOf(new URL(req.url ?? "/", "http://x"), "strategy.evaluations_limit", "strategy.evaluations_max");
      // the newest `limit` readings, returned oldest first (a line is drawn left to right)
      const rows = await q(
        `select at, "values", met, fired from (select id, at, "values", met, fired from evaluations where strategy_id = $1 order by at desc, id desc limit $2) e order by at, id`,
        [s.id, limit],
      );
      json(res, 200, { rows });
    }],
    ["GET", /^\/api\/strategies\/([0-9a-f-]{36})\/pnl$/, async (req, res, c, m) => {
      const s = await mine(m[1]!, c.userId);
      if (!s) return json(res, 404, { error: "not found" });
      // practice and live are never mixed: one mode per answer, the strategy's own when none is asked for
      const mode = new URL(req.url ?? "/", "http://x").searchParams.get("mode") ?? (s.mode === "live" ? "live" : "practice");
      if (mode !== "practice" && mode !== "live") return json(res, 400, { error: "mode must be practice or live" });
      const closed = await q<{ ms: string; pnl_usd: string }>(
        "select (extract(epoch from closed_at) * 1000)::bigint as ms, pnl_usd from positions where strategy_id = $1 and mode = $2 and closed_at is not null and pnl_usd is not null order by closed_at, id",
        [s.id, mode],
      );
      let sum = 0;
      const points = closed.map((p) => [Number(p.ms), (sum += Number(p.pnl_usd))] as [number, number]);
      const open = await q<any>("select venue, market, side, entry_px, size from positions where strategy_id = $1 and mode = $2 and closed_at is null", [s.id, mode]);
      // unrealised is priced now, from the venue; if any open position cannot be priced there is no figure
      let unrealised: number | null = 0;
      for (const p of open) {
        try { unrealised = (unrealised as number) + pnlUsd(p.side, Number(p.entry_px), await markFor(p), Number(p.size)); }
        catch { unrealised = null; break; }
      }
      const fees = await feesOf(s.id, mode);
      // after fees: realised plus unrealised less every fee paid; null when the open part cannot be priced or no fee was recorded (live)
      const netUsd = fees === null || (unrealised === null && open.length > 0) ? null : sum + (unrealised ?? 0) - fees;
      json(res, 200, { mode, points, realisedUsd: sum, unrealisedUsd: unrealised, closed: closed.length, open: open.length, feesUsd: fees, netUsd });
    }],
    ["GET", /^\/api\/strategies\/([0-9a-f-]{36})\/activity$/, async (req, res, c, m) => {
      const s = await mine(m[1]!, c.userId);
      if (!s) return json(res, 404, { error: "not found" });
      const limit = await limitOf(new URL(req.url ?? "/", "http://x"), "strategy.activity_limit", "strategy.activity_max");
      const orders = await q<any>("select id, mode, market, side, size_usd, leverage, status, fill_px, fill_sz, created_at from orders where strategy_id = $1 order by created_at desc limit $2", [s.id, limit]);
      const requests = await q<any>(
        `select id, kind, status, created_at, "order"->>'market' as market, "order"->>'side' as side, "order"->>'size_usd' as size_usd,
                "order"->>'leverage' as leverage, "order"->>'mode' as mode, result->>'reason' as reason
           from trade_requests where strategy_id = $1 order by created_at desc limit $2`,
        [s.id, limit],
      );
      const rows = [
        ...orders.map((o) => ({ kind: "order" as const, id: o.id, market: o.market, side: o.side, size_usd: num(o.size_usd), leverage: num(o.leverage), status: o.status, fill_px: num(o.fill_px), fill_sz: num(o.fill_sz), mode: o.mode, at: o.created_at as Date })),
        ...requests.map((t) => ({
          kind: "request" as const, id: t.id, request_kind: t.kind, market: t.market, side: t.side, size_usd: num(t.size_usd), leverage: num(t.leverage), status: t.status, mode: t.mode,
          // why it did not happen, for a refused, expired or failed request only
          reason: ["failed", "rejected", "expired"].includes(t.status) ? (t.reason as string | null) : null,
          at: t.created_at as Date,
        })),
      ].sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, limit);
      json(res, 200, { rows });
    }],
  ];
  return r;
}
