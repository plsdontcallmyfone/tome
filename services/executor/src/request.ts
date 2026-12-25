// The one gate every trade goes through (docs/KEYS.md N5, docs/VAULT.md V2): tome always asks first.
//
// requestTrade / requestClose do everything slow at once (limits, the account, market metadata, size, a
// quote) and store a row the user answers. approveTrade flips it atomically, takes one fresh price and
// refuses when the price moved too far from the quote. Then:
//   - practice: the executor simulates the fill at once, as before.
//   - live: the server holds no key, so approve only PREPARES the exact payload (sign.ts) and returns it
//     with status "sign". The user's device signs it and posts it to submitTrade, which checks that the
//     registered key signed exactly what was prepared, relays it and records the fill.
// There is no model call anywhere on the approve or submit path. Closing a live position needs the same
// signature: a stop or target tome has to act on itself, and stop-everything, raise urgent close requests
// (closeOrAsk) instead of closing.
import crypto from "node:crypto";
import { performance } from "node:perf_hooks";
import { PublicKey } from "@solana/web3.js";
import { hasBranches, type Action, type Limits } from "@tome/core";
import { one, q, config } from "@tome/db";
import { InfoClient, loadPerpMarket, type Network } from "@tome/hl";
import { market } from "@tome/signals";
import { cpOut } from "@tome/sol";
import { execute, closePosition, hlLiveAccount, practiceAccount, practiceSlipBps, maxSlipBps, type ExecResult } from "./execute.ts";
import { guardOpenOrKill, LimitError, type KillResult } from "./guard.ts";
import { exitPrices, lamportsForUsd, perpOrderSize, pnlUsd, tokenUsdFromFill, usdOf } from "./sizing.ts";
import { assertDevnet, markFor, poolFor, solLiveAccount, solPracticeAccount, solUsd } from "./sol.ts";
import { KeyError, signRefusal } from "./live-account.ts";
import { pluginFor, pluginNamed } from "./venues.ts";
import { practiceFeeUsd, PracticeCashError } from "./practice-cash.ts";
import { checkMainnetGate, withDefaultNetwork } from "./mainnet.ts";
import { hlVenue, prepareClose, prepareOpen, submitClose, submitOpen, verifySubmission, SubmitError, type HlVenue, type Prepared, type SignPayload, type SubmitBody } from "./sign.ts";

export type TradeNotify = (userId: string, event: Record<string, unknown>) => void;
/** "ticket": a one-off trade the user set up by hand on the ticket card (docs/WIDGETS.md). "system": a close tome raises itself because only a device can sign it (a stop or target hit, stop everything) */
export type TradeSource = "chat" | "ticket" | "strategy" | "agent" | "system";
export type TradeStatus = "pending" | "approved" | "rejected" | "expired" | "executed" | "failed";

export interface RequestInput {
  userId: string;
  source: TradeSource;
  strategyId?: string;
  agentId?: string;
  chatId?: string;
  mode: "practice" | "live";
  action: Action;
  limits: Limits;
  /** tome's reasoning, a few short lines; shown on the card */
  plan: string;
  /** bookkeeping for the source: { name, fire } for strategies, { name, cites } for agents */
  meta?: Record<string, unknown>;
}
export interface CloseInput {
  userId: string;
  source: TradeSource;
  strategyId?: string;
  agentId?: string;
  chatId?: string;
  positionIds: string[];
  /** why the positions are being closed; becomes the close reason on the position */
  reason: string;
  plan: string;
  actionId?: string;
  meta?: Record<string, unknown>;
  /** a close that cannot wait for a thought: a stop or target hit, or stop everything. Lives for trade.urgent_ttl_secs. */
  urgent?: boolean;
  /** do not ask again while the last request for these positions was turned down less than trade.reask_cooldown_secs ago */
  cooldown?: boolean;
}
export interface TradeDeps {
  notify?: TradeNotify;
  /** the price approve compares with the quote; tests replace it */
  price?: (order: Record<string, any>) => Promise<number>;
  /** Hyperliquid's info reads and the relay of a signed action; tests replace it */
  venue?: HlVenue;
}

/** What approve returns for a live request: the payload the device must sign, and what it says in plain words. */
export interface SignRequest { status: "sign"; sign: SignPayload; summary: string[]; trade: TradeView }
export const needsSignature = (r: TradeView | SignRequest): r is SignRequest => r.status === "sign";

/** What is kept in trade_requests.prepared. `payload` is a string so the key order of a Hyperliquid action survives jsonb. */
interface Stored { v: 1; token: string; kind: "open" | "close"; payload: string; summary: string[]; expiresAt: string; prepareMs: number; fresh?: number; drift?: number }

const short = (s: string) => (s.length > 12 ? `${s.slice(0, 6)}...${s.slice(-4)}` : s);
const money = (n: unknown) => (n !== null && Number.isFinite(Number(n)) ? `$${Number(Number(n).toFixed(2))}` : "an unset amount");
const planText = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 400) || "No plan was given.";

/** Display names of the EVM networks (config evm.<network>.name holds the same; this keeps summarize synchronous). */
const EVM_NAMES: Record<string, string> = { arbitrum: "Arbitrum", base: "Base", ethereum: "Ethereum", sepolia: "Sepolia", "base-sepolia": "Base Sepolia" };

/** One plain line for notifications: what is being asked. */
export function summarize(kind: string, o: Record<string, any>): string {
  const spot = o.venue === "solana" || o.venue === "evm";
  const where = o.venue === "evm" ? ` on ${EVM_NAMES[String(o.network)] ?? String(o.network ?? "EVM")}` : o.venue === "solana" ? (o.network === "devnet" ? " on Solana devnet" : " on Solana") : "";
  const name = o.symbol ? String(o.symbol) : spot ? short(String(o.market)) : String(o.market);
  // prediction markets carry their own wording ("Yes on <question>"), set by their plugin
  if (String(o.market).startsWith("outcome:")) return kind === "close" ? `Sell ${o.label ?? name} (${o.mode})` : `${o.label ?? `Buy ${name}`} (${o.mode})`;
  if (kind === "close") return spot ? `Sell ${name}${where} (${o.mode})` : `Close ${name}${o.side ? ` ${o.side}` : ""} (${o.mode})`;
  if (spot) return `Buy ${name}${where} with ${money(o.size_usd)} (${o.mode})`;
  return `${o.side === "short" ? "Short" : "Long"} ${name} ${o.leverage}x with ${money(o.size_usd)} margin (${o.mode})`;
}

/** What the API and the card see: the row without the executor's internals. */
export function tradeView(r: any) {
  const { action: _a, limits: _l, ...order } = r.order ?? {};
  return {
    id: r.id as string, source: r.source as TradeSource, kind: r.kind as "open" | "close", strategyId: r.strategy_id, agentId: r.agent_id, chatId: r.chat_id,
    name: (r.meta?.name as string | undefined) ?? null, order, plan: r.plan as string, quote: r.quote, exits: r.exits, status: r.status as TradeStatus,
    expiresAt: r.expires_at, decidedAt: r.decided_at, executedAt: r.executed_at, result: r.result, latencyMs: r.latency_ms as number | null, createdAt: r.created_at,
    summary: summarize(r.kind, r.order ?? {}), serverNow: new Date().toISOString(),
    /** a close only a device can sign, raised by a stop, a target or stop everything */
    urgent: Boolean(r.urgent),
    /** live requests: the registered key that must sign (null in practice) */
    keyAddress: (r.order?.key_address as string | undefined) ?? null,
    /** approved, the payload is prepared, and no device has signed it yet */
    awaitingSignature: r.status === "approved" && Boolean(r.prepared) && !r.submitted_at,
    signExpiresAt: r.status === "approved" && r.prepared && !r.submitted_at ? ((r.prepared as Stored).expiresAt ?? null) : null,
  };
}
export type TradeView = ReturnType<typeof tradeView>;

async function insert(x: { userId: string; source: TradeSource; strategyId?: string; agentId?: string; chatId?: string; meta?: Record<string, unknown>; urgent?: boolean }, kind: "open" | "close", order: unknown, plan: string, quote: unknown, exits: unknown): Promise<any> {
  const ttl = Number(await config<number>(x.urgent ? "trade.urgent_ttl_secs" : "trade.approval_ttl_secs"));
  return one<any>(
    `insert into trade_requests (user_id, source, strategy_id, agent_id, chat_id, kind, "order", plan, quote, exits, meta, expires_at, urgent)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, now() + make_interval(secs => $12), $13) returning *`,
    [x.userId, x.source, x.strategyId ?? null, x.agentId ?? null, x.chatId ?? null, kind, JSON.stringify(order), planText(plan), JSON.stringify(quote), JSON.stringify(exits), JSON.stringify(x.meta ?? {}), ttl, x.urgent === true],
  );
}

function announce(row: any, notify?: TradeNotify) {
  const v = tradeView(row);
  notify?.(row.user_id, {
    type: "trade_request", requestId: row.id, source: row.source, kind: row.kind, mode: row.order.mode, strategyId: row.strategy_id, agentId: row.agent_id, name: v.name,
    urgent: Boolean(row.urgent), summary: v.summary, plan: row.plan, expiresAt: row.expires_at,
    detail: row.urgent
      ? `${v.summary}. ${row.plan} Open tome on a device that holds this key and approve the close; until then the position stays open.`
      : `${v.summary}. ${row.plan} Nothing trades until you approve; the request expires at ${new Date(row.expires_at).toISOString().slice(11, 19)} UTC.`,
  });
}

/** A refusal before the request could be made is kept as a failed row, so the history shows it and a strategy does not ask again at once. */
async function recordRefusal(x: RequestInput, why: string): Promise<void> {
  const a = x.action;
  await q(
    `insert into trade_requests (user_id, source, strategy_id, agent_id, chat_id, kind, "order", plan, meta, status, expires_at, decided_at, result)
     values ($1,$2,$3,$4,$5,'open',$6,$7,$8,'failed', now(), now(), $9)`,
    [x.userId, x.source, x.strategyId ?? null, x.agentId ?? null, x.chatId ?? null, JSON.stringify({ venue: a.venue, mode: x.mode, market: a.market, side: a.side ?? "long", size_usd: "usd" in a.size ? a.size.usd : (x.limits.budgetUsd * a.size.pctOfBudget) / 100, leverage: a.leverage ?? 1, action: a, limits: x.limits }),
      planText(x.plan), JSON.stringify(x.meta ?? {}), JSON.stringify({ ok: false, reason: why, stage: "request" })],
  ).catch(() => {});
}

/**
 * Ask the user to approve an open. Runs the same checks an open runs (limits, the venue's rules, the
 * account), resolves everything the executor will need, stores the request and tells the user.
 * Throws (LimitError or a plain refusal) when the trade could not be placed anyway; nothing is asked then.
 */
export async function requestTrade(x: RequestInput, deps: TradeDeps = {}): Promise<TradeView> {
  let row: any;
  try {
    x = { ...x, action: await withDefaultNetwork(x.action) };
    const plugin = pluginFor({ venue: x.action.venue, network: x.action.network ?? null, market: x.action.market });
    const built = plugin
      ? await plugin.resolveOpen(x).then((r) => ({ ...r, order: { ...r.order, plugin: plugin.name } }))
      : x.action.venue === "solana" ? await resolveSol(x) : await resolveHl(x, deps);
    row = await insert(x, "open", built.order, x.plan, built.quote, built.exits);
  } catch (e) {
    // a second request for the same strategy action while one is still waiting is not an error worth keeping
    if ((e as { code?: string }).code === "23505") throw new Error("a request for this trade is already waiting for your answer");
    await recordRefusal(x, (e as Error).message);
    throw e;
  }
  announce(row, deps.notify);
  return tradeView(row);
}

/** The dex a Hyperliquid market lives on: "" for the main dex, the prefix for a HIP-3 market ("xyz:NVDA" -> "xyz"). allMids only lists one dex at a time. */
const dexOf = (market: string) => (market.includes(":") ? market.split(":")[0]! : "");

async function resolveHl(x: RequestInput, deps: TradeDeps = {}) {
  const a = x.action;
  if (a.venue !== "hyperliquid") throw new Error(`${a.venue} is not a venue tome trades on`);
  if (a.kind !== "open" || !a.side) throw new Error("a Hyperliquid trade request needs a side (long or short)");
  const lev = Math.min(a.leverage ?? 1, x.limits.maxLeverage);
  const usd = usdOf(a, x.limits);
  const ctx = await market.perp(a.market);
  if (lev > ctx.maxLeverage) throw new Error(`${a.market} allows at most ${ctx.maxLeverage}x`);
  // practice pays the venue's taker fee on the position value from the practice USDC balance
  const practiceFee = x.mode === "practice" ? await practiceFeeUsd("hl_perp", usd * lev) : null;
  await guardOpenOrKill({ strategyId: x.strategyId, userId: x.userId, mode: x.mode, limits: x.limits, usd, leverage: lev, feeUsd: practiceFee ?? 0 });
  let accountId: string, label: string, network: string, px: number, source: string, szDecimals = ctx.szDecimals, assetIndex: number | undefined, keyAddress: string | null = null;
  let slip: number, estSlip: number | null = null, feeUsd: number | null = null, feeNote: string | null = null;
  if (x.mode === "practice") {
    accountId = await practiceAccount(x.userId);
    label = "Practice account";
    network = market.network;
    px = ctx.mid ?? ctx.mark;
    source = `Hyperliquid ${market.network} ${market.live ? "live feed" : "snapshot"}`;
    slip = await practiceSlipBps();
    estSlip = slip; // a practice fill applies exactly this
    feeUsd = practiceFee;
    feeNote = "Hyperliquid taker fee, paid from practice USDC";
  } else {
    const { net, acct } = await hlLiveAccount(x.userId, (a.network as Network | undefined) ?? null);
    if (net === "mainnet") await checkMainnetGate("hyperliquid");
    accountId = acct.id;
    keyAddress = String(acct.key_address).toLowerCase();
    label = acct.key_label ? `${acct.key_label} (Hyperliquid ${short(String(acct.address))})` : `Hyperliquid ${short(String(acct.address))}`;
    network = net;
    const info = (deps.venue ?? hlVenue).info(net);
    const m = await loadPerpMarket(info, a.market);
    assetIndex = m.assetIndex; szDecimals = m.szDecimals;
    px = Number((await info.allMids(dexOf(a.market)))[a.market]);
    if (!Number.isFinite(px)) throw new Error(`no ${net} mid for ${a.market}`);
    source = `Hyperliquid ${net}`;
    slip = await maxSlipBps();
    const builder = (await config<string | null>("fees.builder_address").catch(() => null)) ?? null;
    if (builder) {
      // tome's builder fee is in tenths of a basis point of the position value; the venue's own fee depends on the user's tier and is not estimated
      const tenths = Number(await config<number>("fees.hl_perp_builder_tenths_bp"));
      feeUsd = (usd * lev * tenths) / 100_000;
      feeNote = "tome fee; Hyperliquid's own fee is added by the venue";
    }
  }
  const size = perpOrderSize(usd, lev, px, szDecimals);
  const ex = exitPrices(px, a.side, lev, a.stopPct, a.targetPct);
  return {
    order: { venue: "hyperliquid", network, mode: x.mode, market: a.market, resolved_market: ctx.coin, side: a.side, size_usd: usd, leverage: lev, notional_usd: usd * lev, size, account_id: accountId, account_label: label, key_address: keyAddress, max_slippage_bps: slip, asset_index: assetIndex ?? null, sz_decimals: szDecimals, max_leverage: ctx.maxLeverage, action: a, limits: x.limits },
    quote: { px, at: new Date().toISOString(), source, est_fee_usd: feeUsd, fee_note: feeNote, est_slippage_bps: estSlip, route: null },
    // on_venue: the stop and target will rest on the exchange with the entry, so they fire with every device off
    exits: { stop_pct: a.stopPct ?? null, target_pct: a.targetPct ?? null, stop_px: ex.stop, target_px: ex.target, on_venue: x.mode === "live" && (ex.stop !== null || ex.target !== null) && (await config<boolean>("hl.tpsl_on_exchange")) === true },
  };
}

/** USD per token a buy of `usd` gets from the devnet pool right now, and how far that is from the pool's spot price. */
async function solBuyQuote(mintStr: string, usd: number) {
  const mint = new PublicKey(mintStr);
  const [su, pool] = await Promise.all([solUsd(), poolFor(mint)]);
  const lamports = lamportsForUsd(usd, su);
  const out = cpOut(pool.reserveQuote, pool.reserveBase, lamports);
  if (out <= 0n) throw new Error("the pool quotes nothing for this size");
  const f = tokenUsdFromFill(lamports, out, pool.decimals, su);
  const spot = Number(pool.reserveQuote) / 1e9 / (Number(pool.reserveBase) / 10 ** pool.decimals);
  return { px: f.usd, tokens: f.tokens, impactBps: spot > 0 ? (f.solPerToken / spot - 1) * 10_000 : null };
}

async function resolveSol(x: RequestInput) {
  const a = x.action;
  await assertDevnet();
  if (a.kind !== "buy" && a.kind !== "open") throw new Error("a Solana trade request is a buy");
  if (a.side === "short") throw new Error("Solana is spot only: tome can buy and sell tokens there, not short them");
  try { new PublicKey(a.market); } catch { throw new Error(`${a.market} is not a Solana token address`); }
  const usd = usdOf(a, x.limits);
  await guardOpenOrKill({ strategyId: x.strategyId, userId: x.userId, mode: x.mode, limits: x.limits, usd, leverage: 1, feeUsd: x.mode === "practice" ? await practiceFeeUsd("sol_devnet", usd) : 0 });
  const qd = await solBuyQuote(a.market, usd);
  let accountId: string, label: string, slip: number, keyAddress: string | null = null;
  if (x.mode === "practice") {
    accountId = await solPracticeAccount(x.userId);
    label = "Practice account";
    slip = Number(await config<number>("sol.practice_slippage_bps"));
  } else {
    const acct = await solLiveAccount(x.userId);
    accountId = acct.id;
    keyAddress = String(acct.key_address);
    label = `${acct.key_label} (Solana ${short(String(acct.address))})`;
    slip = Number(await config<number>("sol.max_slippage_bps"));
  }
  const ex = exitPrices(qd.px, "long", 1, a.stopPct, a.targetPct);
  return {
    order: { venue: "solana", network: "devnet", mode: x.mode, market: a.market, side: "long", size_usd: usd, leverage: 1, notional_usd: usd, size: qd.tokens, account_id: accountId, account_label: label, key_address: keyAddress, max_slippage_bps: slip, action: a, limits: x.limits },
    // the pool's own fee is inside the quoted price, so the price impact below already includes it
    quote: { px: qd.px, at: new Date().toISOString(), source: "devnet pool quote", est_fee_usd: null, fee_note: null, est_slippage_bps: qd.impactBps, route: "testamm pool on Solana devnet (the only venue there)" },
    exits: { stop_pct: a.stopPct ?? null, target_pct: a.targetPct ?? null, stop_px: ex.stop, target_px: ex.target, on_venue: false },
  };
}

/**
 * Ask the user to approve closing positions. An early close (an agent's or a strategy's decision) asks
 * like any trade. With `urgent`, it is a close tome would have made itself if it could sign: a stop or
 * target that hit, or stop everything. Null when nothing is open or a request for these positions is
 * already waiting. Throws KeyError when the positions are live and their key is off or gone.
 */
export async function requestClose(x: CloseInput, deps: TradeDeps = {}): Promise<TradeView | null> {
  const open = await q<any>(
    `select p.*, coalesce(p.network, a.network) as network, a.address, a.trade_key_id, k.label as key_label, k.address as key_address, k.enabled as key_enabled, k.removed_at as key_removed_at
       from positions p join accounts a on a.id = p.account_id left join trade_keys k on k.id = a.trade_key_id
      where p.id = any($1::uuid[]) and a.user_id = $2 and p.closed_at is null order by p.opened_at`,
    [x.positionIds, x.userId],
  );
  if (open.length === 0) return null;
  const p0 = open[0];
  const live = p0.mode === "live";
  if (live) {
    const no = signRefusal(p0);
    if (no) throw new KeyError(no);
  }
  const ids = open.map((p) => p.id as string);
  // one request per position at a time, whoever asks
  if (await one(`select 1 from trade_requests where user_id = $1 and kind = 'close' and ((status = 'pending' and expires_at > now()) or status = 'approved') and "order"->'position_ids' ?| $2::text[]`, [x.userId, ids])) return null;
  if (x.cooldown) {
    const cool = Number(await config<number>("trade.reask_cooldown_secs"));
    if (await one(
      `select 1 from trade_requests where user_id = $1 and kind = 'close' and status in ('rejected','failed') and "order"->'position_ids' ?| $2::text[]
          and coalesce(decided_at, created_at) > now() - make_interval(secs => $3)`, [x.userId, ids, cool])) return null;
  }
  let mark: number | null = null, pnl: number | null = null;
  try {
    mark = await markFor(p0);
    pnl = 0;
    for (const p of open) pnl += pnlUsd(p.side, Number(p.entry_px), p.market === p0.market ? mark : await markFor(p), Number(p.size));
  } catch { mark = null; pnl = null; }
  const plugin = pluginFor({ venue: p0.venue, network: p0.network, market: p0.market });
  const meta = plugin ? await plugin.closeMeta(p0) : null;
  const venueName = meta?.venueName ?? (p0.venue === "solana" ? "Solana" : "Hyperliquid");
  const label = !live ? "Practice account" : `${p0.key_label} (${venueName} ${short(String(p0.address))})`;
  const order = {
    ...(plugin ? { plugin: plugin.name } : {}),
    venue: p0.venue, network: meta?.network ?? (p0.venue === "solana" ? "devnet" : p0.mode === "practice" ? market.network : (p0.network ?? await config<Network>("hl.network"))), mode: p0.mode, market: p0.market, side: p0.side,
    size_usd: open.reduce((s, p) => s + Number(p.margin_usd ?? Number(p.entry_px) * Number(p.size)), 0), leverage: null, size: open.reduce((s, p) => s + Number(p.size), 0),
    account_id: p0.account_id, account_label: label, key_address: live ? (p0.venue === "solana" ? String(p0.key_address) : String(p0.key_address).toLowerCase()) : null,
    max_slippage_bps: meta ? meta.maxSlippageBps : p0.venue === "solana" ? Number(await config<number>(p0.mode === "practice" ? "sol.practice_slippage_bps" : "sol.max_slippage_bps")) : p0.mode === "practice" ? await practiceSlipBps() : await maxSlipBps(),
    position_ids: ids, reason: x.reason, action: { id: x.actionId ?? `close-${p0.market}` },
  };
  const quote = { px: mark, at: new Date().toISOString(), source: meta?.quoteSource ?? (p0.venue === "solana" ? "devnet pool quote" : `Hyperliquid ${market.network}`), est_fee_usd: null, fee_note: null, est_slippage_bps: null, route: null, entry_px: Number(p0.entry_px), est_pnl_usd: pnl };
  let row: any;
  try {
    row = await insert(x, "close", order, x.plan, quote, null);
  } catch (e) {
    if ((e as { code?: string }).code === "23505") return null; // already asked
    throw e;
  }
  announce(row, deps.notify);
  return tradeView(row);
}

/**
 * Close positions, or ask for the signature that closes them. Practice positions close here and now. A
 * live position can only be closed by its key, which is on the user's device: each account and market
 * becomes one urgent close request. `asked` are the requests waiting for a device, new or already there.
 */
export async function closeOrAsk(
  positions: any[], reason: string,
  o: { notify?: TradeNotify; plan?: string; agentId?: string; meta?: Record<string, unknown>; cooldown?: boolean } = {},
): Promise<{ closed: string[]; failed: string[]; asked: TradeView[] }> {
  const closed: string[] = [], failed: string[] = [], asked: TradeView[] = [];
  const groups = new Map<string, any[]>();
  for (const p of positions) {
    if (p.mode === "live") { const k = `${p.account_id}:${p.market}:${p.side}`; groups.set(k, [...(groups.get(k) ?? []), p]); continue; }
    try {
      const note = await closePosition(p, reason);
      (/rejected|not possible/.test(note) ? failed : closed).push(note);
    } catch (e) {
      failed.push(`close ${p.market}: ${(e as Error).message}`);
    }
  }
  for (const g of groups.values()) {
    const p0 = g[0];
    try {
      const userId = p0.user_id ?? (await one<{ user_id: string }>("select user_id from accounts where id = $1", [p0.account_id]))!.user_id;
      const t = await requestClose({
        userId, source: "system", strategyId: p0.strategy_id ?? undefined, agentId: o.agentId, positionIds: g.map((p) => p.id), reason, urgent: true, cooldown: o.cooldown,
        plan: o.plan ?? `This position has to be closed (${reason}). Only a device that holds its key can sign the close.`, actionId: `exit-${p0.id}`, meta: o.meta,
      }, { notify: o.notify });
      if (t) { asked.push(t); continue; }
      // already asked: the request that is still waiting counts, so the caller knows a device is needed
      const waiting = await one<any>(
        `select * from trade_requests where user_id = $1 and kind = 'close' and ((status = 'pending' and expires_at > now()) or status = 'approved') and "order"->'position_ids' ?| $2::text[] order by created_at desc limit 1`,
        [userId, g.map((p) => p.id)],
      );
      if (waiting) asked.push(tradeView(waiting));
    } catch (e) {
      failed.push(`close ${p0.market} not possible: ${(e as Error).message}`);
    }
  }
  return { closed, failed, asked };
}

/** The price an approve is checked against: the live feed when it is on, a fresh read otherwise. */
async function livePrice(o: Record<string, any>): Promise<number> {
  const plugin = pluginNamed(o.plugin);
  if (plugin) return plugin.livePrice(o);
  if (o.venue === "solana") return (await solBuyQuote(o.market, Number(o.size_usd))).px;
  if (o.mode === "practice" || o.network === market.network) {
    // the websocket mid when the feed is on (no network wait); a fresh REST read otherwise
    const now = market.midNow(String(o.resolved_market ?? o.market));
    if (now !== null) return now;
    const c = await market.perp(o.market);
    return c.mid ?? c.mark;
  }
  const px = Number((await InfoClient.forNetwork(o.network as Network).allMids(dexOf(String(o.market))))[o.market]);
  if (!Number.isFinite(px)) throw new Error(`no ${o.network} mid for ${o.market}`);
  return px;
}

async function finish(row: any, status: "executed" | "failed", result: Record<string, unknown>, latencyMs: number | null, notify?: TradeNotify): Promise<any> {
  const done = await one<any>(
    "update trade_requests set status = $2, result = $3, latency_ms = $4, executed_at = case when $2 = 'executed' then now() else executed_at end where id = $1 returning *",
    [row.id, status, JSON.stringify(result), latencyMs],
  );
  notify?.(row.user_id, { type: "trade_update", requestId: row.id, status });
  return done;
}

const fail = async (row: any, why: string, notify?: TradeNotify, extra: Record<string, unknown> = {}) => {
  const done = await finish(row, "failed", { ok: false, reason: why, ...extra }, null, notify);
  notify?.(row.user_id, { type: "action", requestId: row.id, strategyId: row.strategy_id, actionId: row.order?.action?.id, ok: false, status: "rejected", detail: `${summarize(row.kind, row.order)} was not placed: ${why}` });
  return done;
};

/** Keep the payload the device must sign and hand it back. Null when the request was cancelled meanwhile. */
async function awaitSignature(row: any, kind: "open" | "close", p: Prepared, expiresAt: string, t0: number, extra: { fresh?: number; drift?: number }, notify?: TradeNotify): Promise<SignRequest | null> {
  const stored: Stored = { v: 1, token: crypto.randomUUID(), kind, payload: JSON.stringify({ sign: p.sign, ctx: p.ctx }), summary: p.summary, expiresAt, prepareMs: Math.round(performance.now() - t0), ...extra };
  const saved = await one<any>("update trade_requests set prepared = $2, prepared_at = now() where id = $1 and status = 'approved' and submitted_at is null returning *", [row.id, JSON.stringify(stored)]);
  if (!saved) return null;
  notify?.(row.user_id, { type: "trade_update", requestId: row.id, status: "sign" });
  return { status: "sign", sign: p.sign, summary: p.summary, trade: tradeView(saved) };
}

const signExpiry = async () => new Date(Date.now() + Number(await config<number>("trade.sign_ttl_secs")) * 1000).toISOString();

/**
 * The user said yes. Atomic (a second approve changes nothing), no model call, nothing slow: one price
 * and the drift check. Practice then fills at once and the request comes back as it stands afterwards.
 * Live comes back as { status: "sign", sign, summary, trade }: the payload a device must sign and post to
 * submitTrade within trade.sign_ttl_secs. Approving again while no device has signed prepares a fresh one.
 */
export async function approveTrade(id: string, userId: string, deps: TradeDeps = {}): Promise<TradeView | SignRequest> {
  const t0 = performance.now();
  const row = await one<any>(
    `update trade_requests set status = 'approved', decided_at = now(), prepared = null, prepared_at = null
      where id = $1 and user_id = $2 and expires_at > now() and (status = 'pending' or (status = 'approved' and prepared is not null and submitted_at is null)) returning *`,
    [id, userId],
  );
  if (!row) {
    const cur = await one<any>("select * from trade_requests where id = $1 and user_id = $2", [id, userId]);
    if (!cur) throw new Error("no such trade request");
    if (cur.status === "pending") return tradeView((await expireOne(cur.id, deps.notify)) ?? (await one<any>("select * from trade_requests where id = $1", [id])));
    return tradeView(cur); // already answered: approving twice is safe
  }
  const o = row.order as Record<string, any>;
  const live = o.mode === "live";
  const current = async () => tradeView(await one<any>("select * from trade_requests where id = $1", [id]));
  try {
    if (row.kind === "close") {
      if (!live) return tradeView(await runClose(row, t0, deps.notify));
      const expiresAt = await signExpiry();
      const p = await prepareClose(row, expiresAt, deps.venue);
      if ("done" in p) {
        // nothing left to sign: the position is gone, or its tokens are
        if (p.done.length === 0) return tradeView(await fail(row, "the position is already closed", deps.notify));
        return tradeView(await finishClose(row, p.done, Math.round(performance.now() - t0), null, deps.notify));
      }
      return (await awaitSignature(row, "close", p, expiresAt, t0, {}, deps.notify)) ?? (await current());
    }
    // one fresh price; the limits are checked again on current numbers
    const fresh = await (deps.price ?? livePrice)(o);
    const quoted = Number(row.quote?.px);
    const drift = (Math.abs(fresh - quoted) / quoted) * 10_000;
    const maxDrift = Number(await config<number>("trade.max_drift_bps"));
    if (!(drift <= maxDrift)) {
      return tradeView(await fail(row, `The price moved ${(drift / 100).toFixed(2)}% since you were asked (from ${+quoted.toPrecision(7)} to ${+fresh.toPrecision(7)}), more than the ${(maxDrift / 100).toFixed(2)}% allowed. Nothing was traded.`, deps.notify, { drift_bps: Math.round(drift), quoted_px: quoted, fresh_px: fresh }));
    }
    if (live) {
      // strategy budget, daily loss and expiry, then the account limits, on current numbers (the executor does this for practice)
      await guardOpenOrKill({ strategyId: row.strategy_id ?? undefined, userId, mode: "live", limits: o.limits as Limits, usd: Number(o.size_usd), leverage: Number(o.leverage ?? 1), notify: deps.notify });
      const expiresAt = await signExpiry();
      const p = await prepareOpen(row, fresh, expiresAt, deps.venue);
      return (await awaitSignature(row, "open", p, expiresAt, t0, { fresh, drift: Math.round(drift) }, deps.notify)) ?? (await current());
    }
    let sentAt: number | null = null;
    const r = await execute({
      strategyId: row.strategy_id ?? undefined, userId, mode: o.mode, action: o.action as Action, limits: o.limits as Limits,
      prepared: { px: fresh, assetIndex: o.asset_index ?? undefined, szDecimals: o.sz_decimals ?? undefined, maxLeverage: o.max_leverage ?? undefined },
      onSend: () => { sentAt ??= performance.now(); },
    });
    const total = Math.round(performance.now() - t0);
    return tradeView(await finishOpen(row, r, { fresh, drift: Math.round(drift), total, latency: sentAt === null ? null : Math.max(0, Math.round(sentAt - t0)) }, deps.notify));
  } catch (e) {
    return tradeView(await failWith(row, e, deps.notify));
  }
}

/** A refusal while approving or sending: the request fails, and a limit that is broken is acted on. */
async function failWith(row: any, e: unknown, notify?: TradeNotify): Promise<any> {
  const why = (e as Error).message, o = row.order as Record<string, any>;
  const done = await fail(row, why, notify);
  // the balance ran short between the ask and the approve: the page shows it on the action, like a refused firing
  if (e instanceof PracticeCashError && row.strategy_id && row.kind === "open") {
    await setRefusal(row.strategy_id, { actionId: String(o.action?.id ?? ""), reason: "cash", message: why, cashUsd: e.haveUsd, neededUsd: e.needUsd });
  }
  if (e instanceof LimitError) {
    notify?.(row.user_id, { type: "limit", scope: e.scope, breach: e.breach, strategyId: row.strategy_id, name: row.meta?.name, actionId: o.action?.id, detail: why });
    const killed = (e as LimitError & { killed?: KillResult }).killed;
    if (killed) notify?.(row.user_id, { type: "kill", reason: "account daily loss limit", mode: o.mode, detail: `Everything in ${o.mode} was stopped: ${why}.`, ...killed });
  }
  return done;
}

/** Record how an open ended (practice fill, or a live order a device signed) and tell everyone who listens. */
async function finishOpen(row: any, r: ExecResult, m: { fresh?: number; drift?: number; total: number; latency: number | null }, notify?: TradeNotify): Promise<any> {
  const o = row.order as Record<string, any>;
  if (!r.ok || !r.positionId) return fail(row, r.detail, notify, { orderId: r.orderId ?? null, total_ms: m.total });
  const pos = await one<any>("select entry_px, size, stop_px, target_px, exits_on_venue from positions where id = $1", [r.positionId]);
  const done = await finish(row, "executed", {
    ok: true, status: r.status, detail: r.detail, orderId: r.orderId, positionId: r.positionId, fill_px: Number(pos.entry_px), fill_sz: Number(pos.size),
    stop_px: pos.stop_px === null ? null : Number(pos.stop_px), target_px: pos.target_px === null ? null : Number(pos.target_px), exits_on_venue: Boolean(pos.exits_on_venue),
    fresh_px: m.fresh ?? null, drift_bps: m.drift ?? null, total_ms: m.total,
  }, m.latency, notify);
  console.log(`[trade] ${row.id} ${o.mode} ${o.market}: approve to order sent ${m.latency} ms, done in ${m.total} ms`);
  await afterOpen(done, r);
  notify?.(row.user_id, { type: "action", requestId: row.id, strategyId: row.strategy_id, actionId: o.action?.id, latencyMs: m.latency, ...r });
  if (row.source === "agent") notify?.(row.user_id, { type: "agent", agentId: row.agent_id, name: row.meta?.name, mode: o.mode, outcome: "opened", detail: r.detail, positionId: r.positionId, requestId: row.id });
  return done;
}

/**
 * The device signed. Checks, with no key, that the registered signer signed exactly what approve prepared;
 * refuses (and changes nothing) when it did not or when the payload expired. Then relays it and records
 * the fill. `latency_ms` = the prepare time plus submit received to order sent.
 * Body: Hyperliquid { signature: {r,s,v}, pre?: [{r,s,v}], post?: [{r,s,v}] }, Solana { signedTxBase64 }.
 */
export async function submitTrade(id: string, userId: string, body: SubmitBody, deps: TradeDeps = {}): Promise<TradeView> {
  const t1 = performance.now();
  const row = await one<any>("select * from trade_requests where id = $1 and user_id = $2", [id, userId]);
  if (!row) throw new Error("no such trade request");
  if (row.status === "executed") return tradeView(row); // sending twice is safe
  const st = row.prepared as Stored | null;
  if (row.status !== "approved" || !st) throw new SubmitError("This request is not waiting for a signature.");
  if (row.submitted_at) throw new SubmitError("This request was already sent.");
  if (Date.now() >= Date.parse(st.expiresAt)) throw new SubmitError("This signature request expired. Approve again to get a fresh one.");
  const p = { ...(JSON.parse(st.payload) as { sign: SignPayload; ctx: Record<string, any> }), summary: st.summary } as Prepared;
  verifySubmission(p, body);
  // from here on the request is spent: one payload, one send
  const claimed = await one<any>("update trade_requests set submitted_at = now() where id = $1 and status = 'approved' and submitted_at is null and prepared->>'token' = $2 returning *", [id, st.token]);
  if (!claimed) throw new SubmitError("This request is not waiting for a signature any more.");
  let sentAt: number | null = null;
  const onSend = () => { sentAt ??= performance.now(); };
  const latency = () => (sentAt === null ? null : Math.max(0, Math.round(st.prepareMs + sentAt - t1)));
  try {
    if (claimed.kind === "close") {
      const out = await submitClose(claimed, p, body, onSend, deps.venue);
      const total = Math.round(st.prepareMs + performance.now() - t1);
      if (!out.ok) return tradeView(await fail(claimed, out.notes.join("; "), deps.notify, { total_ms: total }));
      return tradeView(await finishClose(claimed, out.notes, total, latency(), deps.notify));
    }
    const r = await submitOpen(claimed, p, body, onSend, deps.venue);
    return tradeView(await finishOpen(claimed, r, { fresh: st.fresh, drift: st.drift, total: Math.round(st.prepareMs + performance.now() - t1), latency: latency() }, deps.notify));
  } catch (e) {
    return tradeView(await failWith(claimed, e, deps.notify));
  }
}

/** A strategy's latest refused firing, for the workflow page (strategies.refusal, migration 0035). */
export interface Refusal { actionId: string; reason: "cash" | "limit"; message: string; cashUsd?: number; neededUsd?: number; at?: string }

/** Keep the latest refused firing of a strategy; it is held until the next fill, an edit or a start. */
export async function setRefusal(strategyId: string, r: Refusal): Promise<void> {
  await q("update strategies set refusal = $2 where id = $1", [strategyId, JSON.stringify({ ...r, at: r.at ?? new Date().toISOString() })]);
}
export async function clearRefusal(strategyId: string): Promise<void> {
  await q("update strategies set refusal = null where id = $1 and refusal is not null", [strategyId]);
}

/** What an executed open means for where it came from: a strategy's run is counted now, an agent's citations are stored. */
async function afterOpen(row: any, r: ExecResult): Promise<void> {
  // a fill ends whatever refusal the page was showing
  if (row.strategy_id) await clearRefusal(row.strategy_id);
  if (row.source === "strategy" && row.strategy_id) await countRun(row);
  if (row.source === "agent" && row.strategy_id) {
    for (const c of (row.meta?.cites ?? []) as { ideaId: string; w: number }[]) {
      await q("insert into citations (strategy_id, position_id, idea_id, w) values ($1,$2,$3,$4)", [row.strategy_id, r.positionId, c.ideaId, c.w]);
    }
    if (row.meta?.tickId) await q("update agent_ticks set outcome = 'opened', position_id = $2, detail = $3 where id = $1", [row.meta.tickId, r.positionId, `${r.detail}. ${row.plan}`.slice(0, 2000)]);
  }
}

/**
 * Has a strategy used its runs? Without branches it is its firings (strategies.runs) against limits.maxRuns,
 * as always. With branches (an action names its triggers with `when`) the actions fire apart, so each
 * action may run limits.maxRuns times and the strategy has used its runs when every action has.
 */
export function runsUsed(s: { runs: number; draft: any; action_runs?: Record<string, number> | null }): boolean {
  const max = Number(s.draft?.limits?.maxRuns ?? 1);
  const actions = (s.draft?.actions ?? []) as { id: string; when?: string[] }[];
  if (!hasBranches({ actions })) return s.runs >= max;
  return actions.every((a) => Number(s.action_runs?.[a.id] ?? 0) >= max);
}

/** A strategy that has used its runs and holds nothing is finished. */
async function finishStrategy(strategyId: string, exceptRequest: string): Promise<void> {
  const s = await one<{ runs: number; draft: any; action_runs: Record<string, number> | null }>("select runs, draft, action_runs from strategies where id = $1 and status = 'running'", [strategyId]);
  if (!s || !runsUsed(s)) return;
  const open = await one("select 1 from positions where strategy_id = $1 and closed_at is null", [strategyId]);
  const waiting = await one("select 1 from trade_requests where strategy_id = $1 and status in ('pending','approved') and id <> $2", [strategyId, exceptRequest]);
  if (!open && !waiting) await q("update strategies set status = 'done', stopped_at = now() where id = $1 and status = 'running'", [strategyId]);
}

/** A run is counted when a request of that firing executes, once per firing however many actions it has. */
async function countRun(row: any): Promise<void> {
  const fire = String(row.meta?.fire ?? row.id);
  // per action too (strategies.action_runs): a request is one action's and executes once, so this is exact
  const actionId = row.order?.action?.id;
  if (typeof actionId === "string") {
    await q("update strategies set action_runs = jsonb_set(action_runs, array[$2::text], to_jsonb(coalesce((action_runs->>($2::text))::int, 0) + 1)) where id = $1", [row.strategy_id, actionId]);
  }
  const s = await one<{ runs: number; draft: any }>(
    `update strategies set runs = runs + 1 where id = $1 and not exists (
       select 1 from trade_requests t where t.strategy_id = $1 and t.id <> $2 and t.status = 'executed' and coalesce(t.meta->>'fire', t.id::text) = $3)
     returning runs, draft`,
    [row.strategy_id, row.id, fire],
  );
  if (!s) {
    // this firing was counted before. Without branches there is nothing more to do, as always; with
    // branches this request may still be the last run of the last action
    const cur = await one<{ draft: any }>("select draft from strategies where id = $1", [row.strategy_id]);
    if (!cur || !hasBranches({ actions: cur.draft?.actions ?? [] })) return;
  }
  await finishStrategy(row.strategy_id, row.id);
}

/** A practice close: nothing to sign, it happens here. */
async function runClose(row: any, t0: number, notify?: TradeNotify): Promise<any> {
  const o = row.order as Record<string, any>;
  const open = await q<any>(
    "select p.* from positions p join accounts a on a.id = p.account_id where p.id = any($1::uuid[]) and a.user_id = $2 and p.closed_at is null",
    [o.position_ids, row.user_id],
  );
  if (open.length === 0) return fail(row, "the position is already closed", notify);
  const sentAt = performance.now();
  const notes: string[] = [];
  for (const p of open) notes.push(await closePosition(p, o.reason ?? "closed early"));
  const total = Math.round(performance.now() - t0);
  if (notes.every((n) => /rejected|not possible/.test(n))) return fail(row, notes.join("; "), notify, { total_ms: total });
  return finishClose(row, notes, total, Math.max(0, Math.round(sentAt - t0)), notify);
}

/** Record a close that happened (practice, or a live one a device signed) and tell everyone who listens. */
async function finishClose(row: any, notes: string[], total: number, latency: number | null, notify?: TradeNotify): Promise<any> {
  const o = row.order as Record<string, any>;
  const detail = notes.join("; ");
  const closed = await q<any>("select id, exit_px, pnl_usd, size from positions where id = any($1::uuid[]) and closed_at is not null", [o.position_ids]);
  const done = await finish(row, "executed", {
    ok: true, status: o.mode === "practice" ? "practice" : "filled", detail, fill_px: closed[0]?.exit_px === undefined || closed[0]?.exit_px === null ? null : Number(closed[0].exit_px),
    fill_sz: closed.reduce((s, p) => s + Number(p.size), 0), pnl_usd: closed.reduce((s, p) => s + Number(p.pnl_usd ?? 0), 0), total_ms: total,
  }, latency, notify);
  if (row.source === "strategy" && row.strategy_id) await countRun(done);
  else if (row.strategy_id) await finishStrategy(row.strategy_id, row.id);
  for (const p of closed) notify?.(row.user_id, { type: "exit", requestId: row.id, strategyId: row.strategy_id, positionId: p.id, reason: o.reason ?? "closed early", detail });
  if (row.source === "agent") {
    notify?.(row.user_id, { type: "agent", agentId: row.agent_id, name: row.meta?.name, mode: o.mode, outcome: "closed", detail, requestId: row.id });
    if (row.meta?.tickId) await q("update agent_ticks set outcome = 'closed', detail = $2 where id = $1", [row.meta.tickId, `${detail}. ${row.plan}`.slice(0, 2000)]);
  }
  return done;
}

/** The user said no. Nothing trades. */
export async function rejectTrade(id: string, userId: string, deps: TradeDeps = {}): Promise<TradeView> {
  const row = await one<any>(
    "update trade_requests set status = 'rejected', decided_at = now(), result = $3 where id = $1 and user_id = $2 and (status = 'pending' or (status = 'approved' and prepared is not null and submitted_at is null)) returning *",
    [id, userId, JSON.stringify({ ok: false, reason: "rejected by you" })],
  );
  if (!row) {
    const cur = await one<any>("select * from trade_requests where id = $1 and user_id = $2", [id, userId]);
    if (!cur) throw new Error("no such trade request");
    return tradeView(cur);
  }
  deps.notify?.(userId, { type: "trade_update", requestId: id, status: "rejected" });
  return tradeView(row);
}

function announceExpiry(row: any, notify?: TradeNotify) {
  notify?.(row.user_id, { type: "trade_expired", requestId: row.id, strategyId: row.strategy_id, agentId: row.agent_id, name: row.meta?.name, detail: `${summarize(row.kind, row.order)} was not answered in time, so nothing was traded.` });
  notify?.(row.user_id, { type: "trade_update", requestId: row.id, status: "expired" });
}

async function expireOne(id: string, notify?: TradeNotify): Promise<any | null> {
  const row = await one<any>("update trade_requests set status = 'expired', result = $2 where id = $1 and status = 'pending' and expires_at <= now() returning *", [id, JSON.stringify({ ok: false, reason: "not answered in time" })]);
  if (row) announceExpiry(row, notify);
  return row;
}

/**
 * The sweeper (the engine loop runs it): unanswered requests past their time expire, and an approved
 * request that never finished (the process died mid-order) is marked failed so nothing waits on it.
 */
export async function expireTrades(notify?: TradeNotify, userId?: string): Promise<number> {
  const rows = await q<any>(
    "update trade_requests set status = 'expired', result = $2 where status = 'pending' and expires_at <= now() and ($1::uuid is null or user_id = $1) returning *",
    [userId ?? null, JSON.stringify({ ok: false, reason: "not answered in time" })],
  );
  for (const r of rows) announceExpiry(r, notify);
  // approved, but no device signed the payload before both it and the request ran out
  const unsigned = await q<any>(
    `update trade_requests set status = 'expired', result = $2 where status = 'approved' and prepared is not null and submitted_at is null
        and expires_at <= now() and (prepared->>'expiresAt')::timestamptz <= now() and ($1::uuid is null or user_id = $1) returning *`,
    [userId ?? null, JSON.stringify({ ok: false, reason: "approved, but no device signed it in time" })],
  );
  for (const r of unsigned) announceExpiry(r, notify);
  const stuckSecs = Number(await config<number>("trade.stuck_after_secs"));
  const stuck = await q<any>(
    `update trade_requests set status = 'failed', result = $2 where status = 'approved' and (prepared is null or submitted_at is not null)
        and coalesce(submitted_at, decided_at) < now() - make_interval(secs => $3) and ($1::uuid is null or user_id = $1) returning *`,
    [userId ?? null, JSON.stringify({ ok: false, reason: "it was interrupted before it finished; check your positions before trying again" }), stuckSecs],
  );
  for (const r of stuck) notify?.(r.user_id, { type: "action", requestId: r.id, strategyId: r.strategy_id, ok: false, status: "rejected", detail: `${summarize(r.kind, r.order)} was interrupted before it finished. Check your positions before trying again.` });
  return rows.length;
}

export async function getTrade(id: string, userId: string): Promise<TradeView | null> {
  const cur = await one<any>("select * from trade_requests where id = $1 and user_id = $2", [id, userId]);
  if (!cur) return null;
  if (cur.status === "pending" && new Date(cur.expires_at).getTime() <= Date.now()) return tradeView((await expireOne(id)) ?? (await one<any>("select * from trade_requests where id = $1", [id])));
  return tradeView(cur);
}

/**
 * A user's requests, newest first. status "waiting" = everything that still needs the user: pending ones, and
 * approved ones whose payload a device has not signed yet (an approve on another device, or a closed panel).
 */
export async function listTrades(userId: string, o: { status?: TradeStatus | "waiting"; limit?: number } = {}): Promise<TradeView[]> {
  const waiting = o.status === "waiting";
  const rows = await q<any>(
    `select * from trade_requests where user_id = $1
        and (${waiting ? "$2::text is null and (status = 'pending' or (status = 'approved' and prepared is not null and submitted_at is null))" : "($2::text is null or status = $2)"})
        and (status <> 'pending' or expires_at > now())
      order by created_at desc limit $3`,
    [userId, waiting ? null : o.status ?? null, Math.min(Math.max(o.limit ?? 30, 1), 100)],
  );
  return rows.map(tradeView);
}

/**
 * Why a strategy should not ask right now, or null when it may: a request is still waiting, or the last
 * one was rejected, expired or failed less than trade.reask_cooldown_secs ago.
 * With `actionId` only that action's requests count: the actions of a strategy with branches fire apart,
 * so one branch waiting for an answer (or just turned down) does not silence the other.
 */
export async function strategyHold(strategyId: string, actionId?: string): Promise<string | null> {
  const last = await one<any>(
    `select status, expires_at, coalesce(decided_at, expires_at) as at, expires_at <= now() as late from trade_requests
      where strategy_id = $1 and ($2::text is null or "order"->'action'->>'id' = $2) order by created_at desc limit 1`,
    [strategyId, actionId ?? null],
  );
  if (!last) return null;
  if (last.status === "approved" || (last.status === "pending" && !last.late)) return "waiting for your answer on a trade request";
  if (last.status === "executed") return null;
  const cool = Number(await config<number>("trade.reask_cooldown_secs"));
  const since = (Date.now() - new Date(last.status === "pending" ? last.expires_at : last.at).getTime()) / 1000;
  return since < cool ? `the last request was ${last.status === "pending" ? "expired" : last.status}; asking again in ${Math.ceil(cool - since)} s` : null;
}
