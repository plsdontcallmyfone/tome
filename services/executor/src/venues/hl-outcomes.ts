// Hyperliquid prediction markets (HIP-4 outcome markets) as a venue plugin (venues.ts). Network "testnet" (the
// default) or "mainnet", the owner's capped real-money test (2026-11-29): a live mainnet buy needs config
// hl.mainnet_enabled, fits the per-trade and daily caps (mainnet.ts checkMainnetGate, at request and again at
// prepare) and USDC in the account's spot balance; the relay to mainnet also needs HL_ALLOW_MAINNET=1 in the process.
// Every position records its network, and its closes, marks and settlement read that network.
//
// Market form "outcome:<id>:<yes|no>" on venue "hyperliquid". A position holds shares of one side, stored as
// side "long" with entry and exit in USDC per share, so P&L adds up like every other position.
// - buy: shares of a side for $X. shares = floor(usd / price) at the order's limit price (whole shares by
//   default, config hl.outcome_sz_decimals, UNVERIFIED until a real fill). Live: one IOC limit order within
//   hl.outcome_max_slippage_bps of the mid, price kept inside (0, 1), a normal `order` L1 action (no grouping
//   priority fee, no leverage, no builder fee), signed on the device by the account's registered key.
// - sell: a close. It sells the shares held (capped by the account's balance), IOC within the same slippage.
// - Practice: fills at the side's mid with hl.practice_slippage_bps, nothing is sent anywhere.
// - Stops and targets: local only (the engine watches the side's mid; a live hit raises an urgent close
//   request a device must sign, like Solana).
// - Settlement: settleOutcomePositions() closes open positions of a settled outcome at settleFraction (Yes) or
//   1 - settleFraction (No). Hyperliquid converts the shares to USDC itself, so nothing needs signing.
// Fees: Hyperliquid charges outcome fees only on closing or settlement; P&L here does not include them.
import { one, q, config, db } from "@tome/db";
import {
  ExchangeClient, InfoClient, assertAgentMaySend, baseUrlFor, floorShares, isOpenMarket, limitOrderWire, loadOutcomeBook, loadOutcomeHoldings,
  loadOutcomeMarkets, loadOutcomePrices, loadSettledOutcome, orderAction, outcomeAssetId, outcomeCoin, outcomeIocPrice, outcomeShares,
  outcomeSideMid, parseOutcomeMarket, recoverL1Signer, roundOutcomePrice, searchOutcomeMarkets, settlePriceFor,
  type Action as HlAction, type Network, type OutcomeBook, type OutcomeMarket, type OutcomePrices, type OutcomeSide, type Signature,
} from "@tome/hl";
import { checkMainnetGate } from "../mainnet.ts";
import { hlLiveAccount, practiceAccount, practiceSlipBps, type ExecResult } from "../execute.ts";
import { guardOpenOrKill } from "../guard.ts";
import { NEEDS_DEVICE, accountWithKey, markKeyUsed, signRefusal } from "../live-account.ts";
import { SubmitError } from "../sign.ts";
import { exitPrices, pnlUsd, usdOf } from "../sizing.ts";
import { chargeOpen, closePracticePosition, inTx, practiceFeeUsd } from "../practice-cash.ts";
import type { PluginPrepared, PluginSubmit, ResolveInput, VenuePlugin } from "../venues.ts";

export const OUTCOME_EXITS_NOTICE = "Stops and targets on prediction markets only fire while a device holding this key is open.";
export const OUTCOME_VENUE_NAME = "Hyperliquid prediction market";

const shortAddr = (s: string) => (s.length > 12 ? `${s.slice(0, 6)}..${s.slice(-4)}` : s);
const num = (n: number, sig = 7) => String(+n.toPrecision(sig));
const text = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));
const money = (n: number) => `${n < 0 ? "-" : "+"}$${Math.abs(n).toFixed(2)}`;

const outcomeSlipBps = async () => Number(await config<number>("hl.outcome_max_slippage_bps"));
const szDecimals = async () => Number(await config<number>("hl.outcome_sz_decimals"));
const minUsd = async () => Number(await config<number>("hl.outcome_min_usd"));

/** The network to read: "testnet" when none is given, "mainnet" when asked (reading mainnet moves nothing). */
export function outcomeNet(network: unknown): Network {
  if (network === undefined || network === null || network === "" || network === "testnet") return "testnet";
  if (network === "mainnet") return "mainnet";
  throw new Error(`Hyperliquid prediction markets are on the testnet or mainnet, not ${String(network)}`);
}

/**
 * The network of an order, a prepared payload or a close: the testnet, or mainnet only while hl.mainnet_enabled is on
 * (as sign.ts hlNet). Anything else is refused.
 */
async function tradeNet(network: unknown): Promise<Network> {
  const net = outcomeNet(network);
  if (net === "mainnet" && (await config<boolean>("hl.mainnet_enabled").catch(() => false)) !== true) {
    throw new Error("Hyperliquid mainnet is switched off. tome trades on the testnet there for now.");
  }
  return net;
}

/** The info reads and the relay of a signed action, by network (tests replace them). */
export const outcomeVenue = {
  info: (net: Network): InfoClient => InfoClient.forNetwork(net),
  relay: (net: Network, action: HlAction, nonce: number, signature: Signature): Promise<any> => ExchangeClient.relayL1(baseUrlFor(net), action, nonce, signature, null),
};
const info = (net: Network) => outcomeVenue.info(net);

/** USDC the account can spend in its spot balance (total less what open orders hold). */
export async function spotUsdc(net: Network, user: string): Promise<number> {
  const s = await info(net).spotClearinghouseState(user);
  const b = (s?.balances ?? []).find((x: any) => x?.coin === "USDC");
  if (!b) return 0;
  const free = Number(b.total) - Number(b.hold ?? 0);
  return Number.isFinite(free) ? free : 0;
}

function parse(market: string): { outcome: number; side: OutcomeSide } {
  const m = parseOutcomeMarket(market);
  if (!m) throw new Error(`${market} is not an outcome market (outcome:<id>:yes or outcome:<id>:no)`);
  return m;
}

// ------------------------------------------------------------------------------ market list (cached)

const cache = new Map<Network, { url: string; at: number; markets: OutcomeMarket[] }>();
/** The outcome list of a network, read again after hl.outcome_meta_cache_secs. */
export async function outcomeMarkets(fresh = false, net: Network = "testnet"): Promise<OutcomeMarket[]> {
  const i = info(net);
  const ttl = Number(await config<number>("hl.outcome_meta_cache_secs").catch(() => 60)) * 1000;
  const c = cache.get(net);
  if (!fresh && c && c.url === i.baseUrl && Date.now() - c.at < ttl) return c.markets;
  const markets = await loadOutcomeMarkets(i);
  cache.set(net, { url: i.baseUrl, at: Date.now(), markets });
  return markets;
}
/** Forget the cached outcome lists (tests change the fake exchange's markets). */
export const resetOutcomeCache = () => { cache.clear(); };

async function marketById(id: number, net: Network): Promise<OutcomeMarket> {
  const m = (await outcomeMarkets(false, net)).find((x) => x.id === id) ?? (await outcomeMarkets(true, net)).find((x) => x.id === id);
  if (!m) throw new Error(`no outcome market ${id} on the Hyperliquid ${net}`);
  return m;
}

async function sideMid(outcome: number, side: OutcomeSide, net: Network): Promise<number> {
  const px = await outcomeSideMid(info(net), outcome, side);
  if (px === null || !(px > 0 && px < 1)) throw new Error(`no ${net} price for outcome ${outcome} ${side}`);
  return px;
}

const sideName = (m: OutcomeMarket, side: OutcomeSide) => m.sides[side === "yes" ? 0 : 1].name;
const label = (m: OutcomeMarket, side: OutcomeSide) => `${sideName(m, side)} on "${m.question}"`;

// -------------------------------------------------------------------------- finding markets (chat, API)

export interface OutcomeCard {
  id: number; question: string; kind: OutcomeMarket["kind"]; expiry: string | null; startsAt: string | null; network: Network;
  sides: { side: OutcomeSide; name: string; market: string; coin: string; assetId: number; mid: number | null; mark: number | null; prevDayPx: number | null }[];
  /** USDC traded in the last day across both sides, null when Hyperliquid does not report it */
  dayVolumeUsd: number | null;
  questionName: string | null; template: string | null; fields: Record<string, string>; text: string | null;
}

function card(m: OutcomeMarket, prices: OutcomePrices, net: Network): OutcomeCard {
  const sides = m.sides.map((s) => {
    const p = prices.get(s.coin);
    return { side: s.side, name: s.name, market: s.market, coin: s.coin, assetId: s.assetId, mid: p?.mid ?? null, mark: p?.mark ?? null, prevDayPx: p?.prevDayPx ?? null };
  });
  const vols = m.sides.map((s) => prices.get(s.coin)?.dayNtlVlm).filter((v): v is number => v !== null && v !== undefined);
  return {
    id: m.id, question: m.question, kind: m.kind, expiry: m.expiry, startsAt: m.startsAt, network: net, sides,
    dayVolumeUsd: vols.length ? vols.reduce((a, b) => a + b, 0) : null, questionName: m.questionName, template: m.template, fields: m.fields, text: m.text,
  };
}

/**
 * Current outcome markets matching a query (every word must appear) on `network` (testnet when not given;
 * reading mainnet is fine). Markets past their end, settled ones and ones with no price are left out; on the
 * testnet also ones with no end date and no trading in the last day (testnet keeps many stale ones). Soonest
 * to end first; markets without an end date last. sort "volume" puts the most traded today first instead (most
 * markets on the mainnet are minutes-long price questions nobody has traded). `limit` defaults to 20.
 */
export async function findOutcomes(query: string, o: { network?: string; limit?: number; now?: number; sort?: "expiry" | "volume" } = {}): Promise<OutcomeCard[]> {
  const net = outcomeNet(o.network);
  const [markets, prices] = await Promise.all([outcomeMarkets(false, net), loadOutcomePrices(info(net))]);
  const now = o.now ?? Date.now();
  const cards = searchOutcomeMarkets(markets, query, { now })
    .map((m) => card(m, prices, net))
    .filter((c) => c.sides.some((s) => s.mid !== null) && (net === "mainnet" || c.expiry !== null || (c.dayVolumeUsd ?? 0) > 0));
  if (o.sort === "volume") cards.sort((a, b) => (b.dayVolumeUsd ?? 0) - (a.dayVolumeUsd ?? 0));
  else cards.sort((a, b) => (a.expiry === null ? 1 : 0) - (b.expiry === null ? 1 : 0) || (a.expiry && b.expiry ? Date.parse(a.expiry) - Date.parse(b.expiry) : 0) || (b.dayVolumeUsd ?? 0) - (a.dayVolumeUsd ?? 0));
  return cards.slice(0, Math.max(1, Math.min(o.limit ?? 20, 100)));
}

export interface OutcomeDetail extends OutcomeCard { open: boolean; settled: { settleFraction: number } | null; books: { yes: OutcomeBook; no: OutcomeBook } }

/** One outcome market with both books and its settlement, on `network` (testnet when not given). */
export async function outcomeDetail(id: number, o: { network?: string } = {}): Promise<OutcomeDetail> {
  const net = outcomeNet(o.network);
  const m = await marketById(id, net);
  const i = info(net);
  const [prices, yes, no, settled] = await Promise.all([loadOutcomePrices(i), loadOutcomeBook(i, id, "yes"), loadOutcomeBook(i, id, "no"), loadSettledOutcome(i, id)]);
  return { ...card(m, prices, net), open: isOpenMarket(m) && !settled, settled: settled ? { settleFraction: settled.settleFraction } : null, books: { yes, no } };
}

// range -> candle size and look-back, as GET /api/market/candles
const HISTORY: Record<string, [string, number]> = { "1D": ["5m", 86400e3], "1W": ["1h", 7 * 86400e3], "1M": ["4h", 30 * 86400e3], ALL: ["1d", 1500 * 86400e3] };
export const OUTCOME_RANGES = Object.keys(HISTORY);
/** Traded price of the first side (Yes) over time, 0 to 1, from Hyperliquid's own candles. Empty when nothing traded. */
export async function outcomeHistory(id: number, o: { network?: string; range?: string } = {}): Promise<{ range: string; points: [number, number][] }> {
  const net = outcomeNet(o.network), range = o.range ?? "1W", r = HISTORY[range];
  if (!r) throw new Error(`range must be one of ${OUTCOME_RANGES.join(", ")}`);
  const m = await marketById(id, net);
  const end = Date.now();
  const rows: any[] = await info(net).post({ type: "candleSnapshot", req: { coin: m.sides[0].coin, interval: r[0], startTime: end - r[1], endTime: end } });
  const points = (Array.isArray(rows) ? rows : []).map((k) => [Number(k.t), Number(k.c)] as [number, number]).filter(([t, c]) => Number.isFinite(t) && Number.isFinite(c));
  return { range, points };
}

// ---------------------------------------------------------------------------------------- resolve

async function resolveOpen(x: ResolveInput) {
  const a = x.action;
  if (a.kind === "sell" || a.kind === "close") throw new Error("selling prediction market shares closes the position: close it instead (close_position)");
  if (a.kind !== "buy" && a.kind !== "open") throw new Error("a prediction market trade request is a buy");
  if (a.side === "short") throw new Error("prediction markets have no shorts: buy the other side instead");
  if (a.leverage && a.leverage !== 1) throw new Error("prediction markets are fully paid in USDC: no leverage");
  // practice reads the network's prices and moves nothing; a live order needs the network's switch (mainnet)
  const net = x.mode === "live" ? await tradeNet(a.network) : outcomeNet(a.network);
  const { outcome, side } = parse(a.market);
  const m = await marketById(outcome, net);
  if (!isOpenMarket(m)) throw new Error(`"${m.question}" has ended${m.expiry ? ` (${m.expiry.slice(0, 16).replace("T", " ")} UTC)` : ""}`);
  if (await loadSettledOutcome(info(net), outcome)) throw new Error(`"${m.question}" is already settled`);
  const usd = usdOf(a, x.limits);
  const least = await minUsd();
  if (usd < least) throw new Error(`a prediction market buy is at least $${least} (config hl.outcome_min_usd)`);
  const px = await sideMid(outcome, side, net);
  await guardOpenOrKill({ strategyId: x.strategyId, userId: x.userId, mode: x.mode, limits: x.limits, usd, leverage: 1 });
  let accountId: string, accountLabel: string, keyAddress: string | null = null, slip: number, account: string | null = null;
  if (x.mode === "practice") {
    accountId = await practiceAccount(x.userId);
    accountLabel = "Practice account";
    slip = await practiceSlipBps();
  } else {
    const { acct } = await hlLiveAccount(x.userId, net);
    if (net === "mainnet") await checkMainnetGate("hyperliquid", x.userId, usd);
    accountId = acct.id;
    account = String(acct.address);
    keyAddress = String(acct.key_address).toLowerCase();
    accountLabel = acct.key_label ? `${acct.key_label} (Hyperliquid ${shortAddr(String(acct.address))})` : `Hyperliquid ${shortAddr(String(acct.address))}`;
    slip = await outcomeSlipBps();
  }
  const dec = await szDecimals();
  const worst = outcomeIocPrice(px, true, slip);
  const shares = outcomeShares(usd, worst, dec);
  if (!(shares > 0)) throw new Error(`$${usd} buys no whole share at ${num(worst)}`);
  if (net === "mainnet" && account !== null) {
    // outcome shares are bought with the account's SPOT USDC; tome never moves funds, so the user does
    const need = shares * worst;
    let have: number;
    try { have = await spotUsdc(net, account); } catch { throw new Error("tome could not read this account's spot USDC balance on Hyperliquid mainnet, so the buy was not asked. Try again in a moment."); }
    if (have < need) throw new Error(`This buy needs $${need.toFixed(2)} USDC in the account's spot balance on Hyperliquid mainnet and it holds $${have.toFixed(2)}. Move USDC from perps to spot on Hyperliquid first, then ask again.`);
  }
  const ex = exitPrices(px, "long", 1, a.stopPct, a.targetPct);
  const coin = outcomeCoin(outcome, side);
  return {
    order: {
      venue: "hyperliquid", network: net, mode: x.mode, market: a.market, resolved_market: coin, side: "long", outcome_id: outcome, outcome_side: side,
      side_name: sideName(m, side), question: m.question, expiry: m.expiry, label: label(m, side),
      size_usd: usd, leverage: 1, notional_usd: usd, size: shares, account_id: accountId, account_label: accountLabel, key_address: keyAddress,
      max_slippage_bps: slip, asset_index: outcomeAssetId(outcome, side), sz_decimals: dec, action: a, limits: x.limits,
    },
    quote: { px, at: new Date().toISOString(), source: `Hyperliquid ${net} outcome mid`, est_fee_usd: null, fee_note: "Hyperliquid charges prediction market fees only on closing or settlement", est_slippage_bps: x.mode === "practice" ? slip : null, route: null, worst_px: worst, shares },
    exits: { stop_pct: a.stopPct ?? null, target_pct: a.targetPct ?? null, stop_px: ex.stop, target_px: ex.target, on_venue: false },
  };
}

// ---------------------------------------------------------------------------------------- practice

async function executePractice(x: { userId: string; strategyId?: string; action: any; limits: any; order?: Record<string, any> }): Promise<ExecResult> {
  const a = x.action;
  const net = outcomeNet(x.order?.network ?? a.network);
  const { outcome, side } = parse(a.market);
  const m = await marketById(outcome, net);
  const usd = usdOf(a, x.limits);
  await guardOpenOrKill({ strategyId: x.strategyId, userId: x.userId, mode: "practice", limits: x.limits, usd, leverage: 1 });
  const mid = await sideMid(outcome, side, net);
  const px = roundOutcomePrice(mid * (1 + (await practiceSlipBps()) / 10_000));
  const shares = outcomeShares(usd, px, await szDecimals());
  if (!(shares > 0)) return { ok: false, status: "rejected", detail: `$${usd} buys no whole share at ${num(px)}` };
  const { stop, target } = exitPrices(px, "long", 1, a.stopPct, a.targetPct);
  const accountId = await practiceAccount(x.userId);
  // the cost is what the whole shares cost at the fill price; Hyperliquid charges no fee on opening an outcome
  const cost = shares * px;
  const { order, pos } = await inTx(async (c) => {
    const order = (await c.query<{ id: string }>(
      `insert into orders (strategy_id, account_id, mode, venue, market, side, size_usd, leverage, request, status, fill_px, fill_sz)
       values ($1,$2,'practice','hyperliquid',$3,'long',$4,1,$5,'practice',$6,$7) returning id`,
      [x.strategyId ?? null, accountId, a.market, cost, JSON.stringify({ action: a, priceSource: `Hyperliquid ${net} outcome mid`, question: m.question }), px, shares],
    )).rows[0]!;
    const pos = (await c.query<{ id: string }>(
      `insert into positions (strategy_id, account_id, mode, venue, market, side, entry_px, size, stop_px, target_px, margin_usd, cost_usd, network)
       values ($1,$2,'practice','hyperliquid',$3,'long',$4,$5,$6,$7,$8,$8,$9) returning id`,
      [x.strategyId ?? null, accountId, a.market, px, shares, stop, target, cost, net],
    )).rows[0]!;
    await chargeOpen(c, { userId: x.userId, costUsd: cost, feeUsd: 0, positionId: pos.id, orderId: order.id });
    return { order, pos };
  });
  return { ok: true, status: "practice", detail: `practice buy ${shares} ${label(m, side)} at ${num(px)} ($${cost.toFixed(2)})`, orderId: order.id, positionId: pos.id };
}

/**
 * Close one position at a price (a fill, a practice price or a settlement). A practice position pays its value
 * back into practice USDC, less the outcome close fee (Hyperliquid charges outcome fees on closing and settling).
 */
async function closeAt(p: any, px: number, reason: string): Promise<string> {
  const pnl = pnlUsd("long", Number(p.entry_px), px, Number(p.size));
  if (p.mode === "practice") {
    await closePracticePosition(p, px, pnl, { kind: reason === "settled" ? "settle" : "close", feeUsd: await practiceFeeUsd("hl_outcome_close", px * Number(p.size)) });
  } else {
    await q("update positions set closed_at = now(), exit_px = $2, pnl_usd = $3 where id = $1 and closed_at is null", [p.id, px, pnl]);
  }
  return `closed ${p.market} (${reason}) at ${num(px)}, ${money(pnl)}`;
}

async function closePosition(p: any, reason: string): Promise<string> {
  const { outcome, side } = parse(p.market);
  if (p.mode !== "practice") return `close ${p.market} not possible: ${NEEDS_DEVICE}`;
  const net = outcomeNet(p.network);
  const settled = await loadSettledOutcome(info(net), outcome);
  if (settled) return closeAt(p, settlePriceFor(side, settled.settleFraction), "settled");
  const mid = await sideMid(outcome, side, net);
  return closeAt(p, roundOutcomePrice(mid * (1 - (await practiceSlipBps()) / 10_000)), reason);
}

// -------------------------------------------------------------------------------------------- live

async function signer(accountId: string): Promise<any> {
  // read fresh: a key switched off or removed since the request was made must not be asked to sign
  const acct = await accountWithKey(accountId);
  const no = signRefusal(acct);
  if (no) throw new Error(no);
  return acct;
}

type OutcomeSign = { venue: "hyperliquid"; network: Network; keyAddress: string; action: HlAction; nonce: number; vaultAddress: null; expiresAt: string };

async function prepareOpen(row: any, fresh: number, expiresAt: string): Promise<PluginPrepared> {
  const o = row.order as Record<string, any>, a = o.action;
  const net = await tradeNet(o.network);
  if (net === "mainnet") await checkMainnetGate("hyperliquid", row.user_id, Number(o.size_usd)); // the switch and caps again, at prepare
  const acct = await signer(o.account_id);
  const { outcome, side } = parse(a.market);
  const slip = await outcomeSlipBps();
  const dec = Number(o.sz_decimals ?? (await szDecimals()));
  const usd = Number(o.size_usd);
  const worst = outcomeIocPrice(fresh, true, slip);
  const shares = outcomeShares(usd, worst, dec);
  if (!(shares > 0)) throw new Error(`$${usd} buys no whole share at ${num(worst)}`);
  const asset = outcomeAssetId(outcome, side);
  const action = orderAction([limitOrderWire({ asset, isBuy: true, px: worst, sz: shares, tif: "Ioc" })]);
  assertAgentMaySend(action);
  const sign: OutcomeSign = { venue: "hyperliquid", network: net, keyAddress: String(acct.key_address).toLowerCase(), action, nonce: Date.now(), vaultAddress: null, expiresAt };
  const ex = exitPrices(fresh, "long", 1, a.stopPct, a.targetPct);
  const what = o.label ?? a.market;
  const summary = [
    `Hyperliquid ${net} prediction market: buy ${num(shares)} shares of ${what} for at most $${num(shares * worst)}.`,
    `Worst price: ${num(worst)} per share. The order fills at once at that price or better, or not at all.`,
    `Each share pays $1 if ${o.side_name ?? side} wins and $0 if not; it is fully paid in USDC, no leverage.`,
    ex.stop === null ? "Stop: none." : `Stop: sell if the price falls to ${num(ex.stop, 5)}.`,
    ex.target === null ? "Target: none." : `Target: sell if the price rises to ${num(ex.target, 5)}.`,
    ...(ex.stop !== null || ex.target !== null ? [OUTCOME_EXITS_NOTICE] : []),
    `Signed by ${shortAddr(sign.keyAddress)} for account ${shortAddr(String(acct.address))}. Nothing here can withdraw or send funds.`,
  ];
  return { sign, summary, ctx: { kind: "outcome_open", network: net, accountId: acct.id, account: acct.address, market: a.market, outcome, side, usd, shares, px: fresh, worst, asset, szDecimals: dec } };
}

function verify(p: PluginPrepared, body: PluginSubmit): void {
  const s = p.sign as unknown as OutcomeSign;
  if ((body?.pre?.length ?? 0) > 0 || (body?.post?.length ?? 0) > 0) throw new SubmitError("This order takes one signature only.");
  let who: string;
  try { who = recoverL1Signer(s.action, s.vaultAddress, s.nonce, null, s.network === "mainnet", body?.signature as Signature); }
  catch { throw new SubmitError("Send the signature for the order as { r, s, v }."); }
  if (who !== s.keyAddress) throw new SubmitError(`Refused: the order was not signed by ${shortAddr(s.keyAddress)}, the key registered for this account.`);
}


async function seen(accountId: string, ref: unknown, positionId: string | null = null): Promise<void> {
  if (ref === undefined || ref === null) return;
  await q("insert into venue_fills_seen (account_id, kind, ref, position_id) values ($1,'oid',$2,$3) on conflict do nothing", [accountId, String(ref), positionId]);
}

async function submitOpen(row: any, p: PluginPrepared, body: PluginSubmit, onSend: () => void): Promise<ExecResult> {
  const s = p.sign as unknown as OutcomeSign, c = p.ctx, o = row.order as Record<string, any>;
  const net = await tradeNet(s.network);
  const acct = await signer(c.accountId);
  if (String(acct.key_address).toLowerCase() !== s.keyAddress) throw new Error("the key on this account changed since the order was prepared");
  onSend();
  const res = await outcomeVenue.relay(net, s.action, s.nonce, body.signature as Signature);
  await markKeyUsed(acct);
  const st = res?.response?.data?.statuses?.[0];
  const filled = st?.filled;
  const order = await one<{ id: string }>(
    `insert into orders (strategy_id, account_id, mode, venue, market, side, size_usd, leverage, request, response, status, fill_px, fill_sz)
     values ($1,$2,'live','hyperliquid',$3,'long',$4,1,$5,$6,$7,$8,$9) returning id`,
    [row.strategy_id ?? null, acct.id, c.market, c.usd, JSON.stringify({ action: JSON.stringify(s.action), nonce: s.nonce, signer: s.keyAddress, action_id: o.action?.id ?? null, question: o.question ?? null }), JSON.stringify(res ?? null), filled ? "filled" : "rejected", filled?.avgPx ?? null, filled?.totalSz ?? null],
  );
  if (!filled) return { ok: false, status: "rejected", detail: `Hyperliquid did not fill the order: ${text(st ?? res?.response ?? res)}`, orderId: order!.id };
  const entry = Number(filled.avgPx), got = Number(filled.totalSz);
  const { stop, target } = exitPrices(entry, "long", 1, o.action?.stopPct, o.action?.targetPct);
  const pos = await one<{ id: string }>(
    `insert into positions (strategy_id, account_id, mode, venue, market, side, entry_px, size, stop_px, target_px, margin_usd, exits_on_venue, network)
     values ($1,$2,'live','hyperliquid',$3,'long',$4,$5,$6,$7,$8,false,$9) returning id`,
    [row.strategy_id ?? null, acct.id, c.market, entry, got, stop, target, entry * got, net],
  );
  await seen(acct.id, filled.oid, pos!.id);
  const exits = stop !== null || target !== null ? `; ${OUTCOME_EXITS_NOTICE}` : "";
  return { ok: true, status: "filled", detail: `bought ${got} shares of ${o.label ?? c.market} at ${entry} on ${net}${exits}`, orderId: order!.id, positionId: pos!.id };
}

async function openRows(row: any): Promise<any[]> {
  return q<any>(
    "select p.*, coalesce(p.network, a.network) as network from positions p join accounts a on a.id = p.account_id where p.id = any($1::uuid[]) and a.user_id = $2 and p.closed_at is null order by p.opened_at",
    [row.order.position_ids, row.user_id],
  );
}

async function prepareClose(row: any, open: any[], expiresAt: string): Promise<PluginPrepared | { done: string[] }> {
  const p0 = open[0], reason = String(row.order.reason ?? "closed early");
  const net = outcomeNet(p0.network);  // a close always goes: the switch stops new risk, it never traps an open position
  if (open.some((p) => outcomeNet(p.network) !== net)) throw new Error("these positions are on different networks: close them one at a time");
  const acct = await signer(p0.account_id);
  const { outcome, side } = parse(p0.market);
  const i = info(net);
  // settled already: Hyperliquid paid the shares out, so there is nothing to sell
  const settled = await loadSettledOutcome(i, outcome);
  if (settled) return { done: await Promise.all(open.map((p) => closeAt(p, settlePriceFor(side, settled.settleFraction), "settled"))) };
  const dec = await szDecimals();
  const want = floorShares(open.reduce((s, p) => s + Number(p.size), 0), dec);
  let held: number | null = null;
  try { held = (await loadOutcomeHoldings(i, String(acct.address))).find((h) => h.market === p0.market)?.shares ?? 0; } catch { held = null; }
  const shares = held === null ? want : floorShares(Math.min(held, want), dec);
  if (!(shares > 0)) {
    // the user moved or sold the shares themselves; nothing left to sell and no exit price to record
    await q("update positions set closed_at = now() where id = any($1::uuid[]) and closed_at is null", [open.map((p) => p.id)]);
    return { done: [`closed ${p0.market} (${reason}): the shares are no longer in the account, so no sale was made`] };
  }
  const mid = await sideMid(outcome, side, net);
  const worst = outcomeIocPrice(mid, false, await outcomeSlipBps());
  const asset = outcomeAssetId(outcome, side);
  const action = orderAction([limitOrderWire({ asset, isBuy: false, px: worst, sz: shares, tif: "Ioc" })]);
  assertAgentMaySend(action);
  const sign: OutcomeSign = { venue: "hyperliquid", network: net, keyAddress: String(acct.key_address).toLowerCase(), action, nonce: Date.now(), vaultAddress: null, expiresAt };
  const m = await marketById(outcome, net).catch(() => null);
  const summary = [
    `Hyperliquid ${net} prediction market: sell ${num(shares)} shares of ${m ? label(m, side) : p0.market}.`,
    `Worst price: ${num(worst)} per share. The order fills at once at that price or better, or not at all.`,
    ...(held !== null && held < want ? ["The account holds fewer shares than the position; this sells what is there."] : []),
    `Signed by ${shortAddr(sign.keyAddress)} for account ${shortAddr(String(acct.address))}. Nothing here can withdraw or send funds.`,
  ];
  return { sign, summary, ctx: { kind: "outcome_close", network: net, accountId: acct.id, market: p0.market, outcome, side, shares, want, worst, asset, positionIds: open.map((p) => p.id) } };
}

/**
 * Record what a sell filled against positions, oldest first. A partial fill of one position closes that part
 * as its own row (with its P&L) and leaves the rest open, like applyHlClose, with the network kept.
 */
async function applyClose(p: any, px: number, take: number, reason: string): Promise<string> {
  const size = Number(p.size);
  if (size - take <= size * 1e-9) return closeAt(p, px, reason);
  const pnl = pnlUsd("long", Number(p.entry_px), px, take);
  const share = take / size;
  const margin = p.margin_usd === null || p.margin_usd === undefined ? null : Number(p.margin_usd);
  const c = await db().connect();
  try {
    await c.query("begin");
    await c.query(
      `insert into positions (strategy_id, account_id, mode, venue, market, side, entry_px, size, stop_px, target_px, opened_at, closed_at, exit_px, pnl_usd, margin_usd, exits_on_venue, network)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now(),$12,$13,$14,false,$15)`,
      [p.strategy_id, p.account_id, p.mode, p.venue, p.market, p.side, p.entry_px, take, p.stop_px, p.target_px, p.opened_at, px, pnl, margin === null ? null : margin * share, outcomeNet(p.network)],
    );
    await c.query("update positions set size = $2, margin_usd = $3 where id = $1", [p.id, size - take, margin === null ? null : margin * (1 - share)]);
    await c.query("commit");
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
  }
  return `closed part of ${p.market} (${reason}): ${take} of ${size} at ${num(px)}, ${money(pnl)}; ${+(size - take).toPrecision(12)} still open`;
}

async function submitClose(row: any, p: PluginPrepared, body: PluginSubmit, onSend: () => void): Promise<{ ok: boolean; notes: string[] }> {
  const s = p.sign as unknown as OutcomeSign, c = p.ctx, reason = String(row.order.reason ?? "closed early");
  const net = outcomeNet(s.network);  // a close always goes: the switch stops new risk, it never traps an open position
  const acct = await signer(c.accountId);
  if (String(acct.key_address).toLowerCase() !== s.keyAddress) throw new Error("the key on this account changed since the close was prepared");
  onSend();
  const res = await outcomeVenue.relay(net, s.action, s.nonce, body.signature as Signature);
  await markKeyUsed(acct);
  const filled = res?.response?.data?.statuses?.[0]?.filled;
  if (!filled) return { ok: false, notes: [`close ${c.market} rejected: ${text(res?.response?.data?.statuses?.[0] ?? res?.response ?? res)}`] };
  await seen(acct.id, filled.oid);
  const px = Number(filled.avgPx);
  let left = Number(filled.totalSz);
  const notes: string[] = [];
  await q(
    `insert into orders (strategy_id, account_id, mode, venue, market, side, size_usd, leverage, request, response, status, fill_px, fill_sz)
     values ($1,$2,'live','hyperliquid',$3,'sell',$4,1,$5,$6,'filled',$7,$8)`,
    [row.strategy_id ?? null, acct.id, c.market, px * left, JSON.stringify({ close: c.positionIds, reason, action: JSON.stringify(s.action), nonce: s.nonce, signer: s.keyAddress }), JSON.stringify(res), px, left],
  );
  for (const pos of await openRows(row)) {
    if (!(left > 0)) break;
    const take = Math.min(left, Number(pos.size));
    notes.push(await applyClose(pos, px, take, reason));
    left -= take;
  }
  return { ok: true, notes };
}

// --------------------------------------------------------------------------------------- settlement

export interface SettledPosition { positionId: string; userId: string; strategyId: string | null; market: string; exitPx: number; pnlUsd: number; detail: string }

/**
 * Close every open outcome position (practice and live), each checked on its own network, whose outcome Hyperliquid has settled: at
 * settleFraction for Yes, 1 - settleFraction for No, with the P&L. Hyperliquid converts the shares to USDC
 * itself, so there is nothing to sign. A close request still waiting for those positions is cancelled.
 */
export async function settleOutcomePositions(o: { notify?: (userId: string, e: Record<string, unknown>) => void } = {}): Promise<SettledPosition[]> {
  const open = await q<any>(
    `select p.*, coalesce(p.network, a.network) as network, a.user_id from positions p join accounts a on a.id = p.account_id
      where p.closed_at is null and p.venue = 'hyperliquid' and p.market like 'outcome:%' order by p.opened_at`,
  );
  // the same outcome id on two networks is two different markets
  const byOutcome = new Map<string, { net: Network; outcome: number; rows: any[] }>();
  for (const p of open) {
    const m = parseOutcomeMarket(p.market);
    let net: Network;
    try { net = outcomeNet(p.network); } catch { continue; }
    if (!m) continue;
    const k = `${net}:${m.outcome}`;
    const g = byOutcome.get(k) ?? { net, outcome: m.outcome, rows: [] };
    g.rows.push(p);
    byOutcome.set(k, g);
  }
  const out: SettledPosition[] = [];
  for (const { net, outcome, rows } of byOutcome.values()) {
    let settled: Awaited<ReturnType<typeof loadSettledOutcome>>;
    try { settled = await loadSettledOutcome(info(net), outcome); } catch { continue; }
    if (!settled) continue;
    for (const p of rows) {
      const side = parseOutcomeMarket(p.market)!.side;
      const px = settlePriceFor(side, settled.settleFraction);
      const detail = await closeAt(p, px, "settled");
      const pnl = pnlUsd("long", Number(p.entry_px), px, Number(p.size));
      await q(
        `update trade_requests set status = 'rejected', decided_at = now(), result = $2
          where kind = 'close' and (status = 'pending' or (status = 'approved' and submitted_at is null)) and "order"->'position_ids' ? $1`,
        [p.id, JSON.stringify({ ok: false, reason: "the market settled, so the position closed on its own" })],
      );
      out.push({ positionId: p.id, userId: p.user_id, strategyId: p.strategy_id, market: p.market, exitPx: px, pnlUsd: pnl, detail });
      o.notify?.(p.user_id, { type: "exit", strategyId: p.strategy_id, positionId: p.id, reason: "settled", detail });
    }
  }
  return out;
}

/** Run settleOutcomePositions every hl.outcome_settle_every_secs. Returns a stop function. */
export function startOutcomeSettleLoop(o: { notify?: (userId: string, e: Record<string, unknown>) => void } = {}): () => void {
  let stopped = false, timer: ReturnType<typeof setTimeout> | null = null;
  const tick = async () => {
    if (stopped) return;
    try { await settleOutcomePositions(o); } catch (e) { console.error(`[outcomes] settle: ${(e as Error).message}`); }
    const secs = Number(await config<number>("hl.outcome_settle_every_secs").catch(() => 60));
    if (!stopped) timer = setTimeout(tick, Math.max(5, secs) * 1000);
  };
  timer = setTimeout(tick, 1000);
  return () => { stopped = true; if (timer) clearTimeout(timer); };
}

// ------------------------------------------------------------------------------------------ plugin

export const hlOutcomes: VenuePlugin = {
  name: "hl-outcomes",
  venue: "hyperliquid",
  match: (t) => t.venue === "hyperliquid" && typeof t.market === "string" && t.market.startsWith("outcome:"),
  resolveOpen,
  closeMeta: async (p0) => {
    const net = outcomeNet(p0.network);
    return {
      venueName: OUTCOME_VENUE_NAME, network: net,
      maxSlippageBps: p0.mode === "practice" ? await practiceSlipBps() : await outcomeSlipBps(),
      quoteSource: `Hyperliquid ${net} outcome mid`,
    };
  },
  livePrice: async (o) => { const { outcome, side } = parse(String(o.market)); return sideMid(outcome, side, outcomeNet(o.network)); },
  mark: async (p) => {
    const net = outcomeNet(p.network);
    const { outcome, side } = parse(p.market);
    const mid = await outcomeSideMid(info(net), outcome, side);
    if (mid !== null && mid > 0 && mid < 1) return mid;
    // a settled market has no book: its shares are worth the settlement
    const settled = await loadSettledOutcome(info(net), outcome);
    if (settled) return settlePriceFor(side, settled.settleFraction);
    throw new Error(`no ${net} price for outcome ${outcome} ${side}`);
  },
  executePractice,
  closePosition,
  prepareOpen,
  prepareClose,
  verify,
  submitOpen,
  submitClose,
};
