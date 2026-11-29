// Prepare, sign, send (docs/VAULT.md V2). The server holds no key, so a live order has three steps:
//
//   1. prepare*  builds the exact thing to sign: for Hyperliquid the L1 action object and its nonce, for
//                Solana an unsigned transaction. Nothing is signed or sent here.
//   2. the user's device signs it with the key in its vault (packages/vault) when the user approves.
//   3. verifySubmission checks, without any key, that the registered signer signed exactly what was
//      prepared; submit* then relays it to the venue and records what filled.
//
// What is relayed is always the payload stored at step 1, never anything the client sent back: the client
// only contributes signatures (Hyperliquid) or a signed copy that must equal the prepared transaction byte
// for byte (Solana). Every Hyperliquid action built here passes assertAgentMaySend (order, cancel,
// updateLeverage only); no transfer or withdraw action is built anywhere. Testnets only, refused in code.
import { PublicKey } from "@solana/web3.js";
import { one, q, config } from "@tome/db";
import {
  ExchangeClient, InfoClient, assertAgentMaySend, baseUrlFor, cancelAction, limitOrderWire, loadPerpMarket, orderAction, recoverL1Signer,
  roundPerpPrice, roundSize, triggerOrderWire, updateLeverageAction, type Action as HlAction, type Network, type Signature,
} from "@tome/hl";
import { market } from "@tome/signals";
import { SIDE_BUY, SIDE_SELL, checkSignedTx, cpOut, minOut } from "@tome/sol";
import { applyHlClose, hlBuilder, maxSlipBps, type ExecResult } from "./execute.ts";
import { accountWithKey, markKeyUsed, signRefusal } from "./live-account.ts";
import { exitPrices, iocPrice, lamportsForUsd, perpOrderSize, pnlUsd, tokenUsdFromFill } from "./sizing.ts";
import { assertDevnet, poolFor, rawOf, solAmount, solClient, solUsd } from "./sol.ts";
import { pluginFor, pluginNamed, type PluginPrepared, type PluginSign, type VenuePlugin } from "./venues.ts";
import { checkMainnetGate } from "./mainnet.ts";

export const SOL_EXITS_NOTICE = "Stops and targets on Solana only fire while a device holding this key is open.";

export interface HlSignItem { action: HlAction; nonce: number }
export interface HlSign {
  venue: "hyperliquid"; network: Network;
  /** the registered signer that must sign (an API wallet, or the account's own key) */
  keyAddress: string;
  /** the exact L1 action to sign: hash it as packages/hl signL1Action does, vaultAddress null, expiresAfter null, for `network` */
  action: HlAction; nonce: number; vaultAddress: null; expiresAt: string;
  /** signed and sent before the main action (a leverage update) */
  pre?: HlSignItem[];
  /** signed with it, sent only after the main action filled completely (cancels of stop and target orders left resting) */
  post?: HlSignItem[];
}
export interface SolSign {
  venue: "solana"; network: "devnet"; keyAddress: string;
  /** unsigned legacy transaction, recent blockhash, fee payer = keyAddress; sign it and send it back whole */
  txBase64: string; expiresAt: string;
}
/** HlSign and SolSign are the built-in venues; PluginSign is any venue plugin's payload (venues.ts). */
export type SignPayload = HlSign | SolSign | PluginSign;
export interface Prepared { sign: SignPayload; summary: string[]; ctx: Record<string, any> }
/** What the device posts back. Hyperliquid: one {r,s,v} per action. Solana: the signed transaction. */
export interface SubmitBody { signature?: Signature; pre?: Signature[]; post?: Signature[]; signedTxBase64?: string; /** EVM: the signed transactions, pre ones first */ signedTxs?: string[] }

/** A submission that is refused without changing the request: the right device can still sign it. */
export class SubmitError extends Error {}

const shortAddr = (s: string) => (s.length > 12 ? `${s.slice(0, 6)}..${s.slice(-4)}` : s);
const num = (n: number, sig = 7) => String(+n.toPrecision(sig));
const text = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));

/**
 * The Hyperliquid network of an order or a prepared payload: the testnet, or mainnet only while hl.mainnet_enabled is
 * on (owner 2026-11-29, capped). Anything else is refused. The relay to mainnet also needs HL_ALLOW_MAINNET=1.
 */
/** The network for a CLOSE: testnet or mainnet whatever the switch says, so an open position can always be closed. */
function hlCloseNet(network: unknown): Network {
  if (network === "testnet" || network === "mainnet") return network;
  throw new Error("tome trades on the Hyperliquid testnet only for now");
}

async function hlNet(network: unknown): Promise<Network> {
  const net = (network ?? (await config<Network>("hl.network"))) as Network;
  if (net === "testnet") return "testnet";
  if (net === "mainnet" && (await config<boolean>("hl.mainnet_enabled").catch(() => false)) === true) return "mainnet";
  throw new Error(net === "mainnet" ? "Hyperliquid mainnet is switched off. tome trades on the testnet there for now." : "tome trades on the Hyperliquid testnet only for now");
}

async function signerFor(accountId: string): Promise<any> {
  // read fresh: a key switched off or removed since the request was made must not be asked to sign
  const acct = await accountWithKey(accountId);
  const no = signRefusal(acct);
  if (no) throw new Error(no);
  return acct;
}

/** Venue calls the tests replace: the public info reads and the relay of a signed action. */
export interface HlVenue {
  info(net: Network): InfoClient;
  relay(net: Network, action: HlAction, nonce: number, signature: Signature): Promise<any>;
}
export const hlVenue: HlVenue = {
  info: (net) => InfoClient.forNetwork(net),
  relay: (net, action, nonce, signature) => ExchangeClient.relayL1(baseUrlFor(net), action, nonce, signature, null),
};

// ------------------------------------------------------------------------------- Hyperliquid: open

/** True when the account's leverage for this coin is not already cross at `lev` (or could not be read). */
async function leverageNeedsUpdate(info: InfoClient, account: string, coin: string, lev: number): Promise<boolean> {
  try {
    const r = await info.post({ type: "activeAssetData", user: account, coin }, 1);
    return !(r?.leverage?.type === "cross" && Number(r.leverage.value) === lev);
  } catch {
    return true;
  }
}

async function prepareHlOpen(row: any, fresh: number, expiresAt: string, venue: HlVenue): Promise<Prepared> {
  const o = row.order as Record<string, any>, a = o.action;
  const net = await hlNet(o.network);
  if (net === "mainnet") await checkMainnetGate("hyperliquid", row.user_id, Number(o.size_usd)); // the switch and caps again, at prepare
  const acct = await signerFor(o.account_id);
  const info = venue.info(net);
  const m = o.asset_index !== null && o.asset_index !== undefined && o.sz_decimals !== null && o.sz_decimals !== undefined
    ? { assetIndex: Number(o.asset_index), szDecimals: Number(o.sz_decimals) } : await loadPerpMarket(info, a.market);
  const isBuy = a.side === "long";
  const lev = Number(o.leverage), usd = Number(o.size_usd);
  const slip = await maxSlipBps();
  const sz = perpOrderSize(usd, lev, fresh, m.szDecimals);
  const worst = iocPrice(fresh, isBuy, m.szDecimals, slip);
  const wires = [limitOrderWire({ asset: m.assetIndex, isBuy, px: worst, sz, tif: "Ioc" })];
  // stop and target rest on the exchange as children of the entry, so they fire with the computer off
  const onVenue = (await config<boolean>("hl.tpsl_on_exchange")) === true;
  const ex = exitPrices(fresh, a.side, lev, a.stopPct, a.targetPct);
  const stopPx = ex.stop === null ? null : roundPerpPrice(ex.stop, m.szDecimals);
  const targetPx = ex.target === null ? null : roundPerpPrice(ex.target, m.szDecimals);
  if (onVenue && stopPx !== null) wires.push(triggerOrderWire({ asset: m.assetIndex, isBuy: !isBuy, px: iocPrice(stopPx, !isBuy, m.szDecimals, slip), sz, triggerPx: stopPx, tpsl: "sl", isMarket: true, reduceOnly: true }));
  if (onVenue && targetPx !== null) wires.push(triggerOrderWire({ asset: m.assetIndex, isBuy: !isBuy, px: iocPrice(targetPx, !isBuy, m.szDecimals, slip), sz, triggerPx: targetPx, tpsl: "tp", isMarket: true, reduceOnly: true }));
  const exitsOnVenue = wires.length > 1;
  const action = orderAction(wires, exitsOnVenue ? "normalTpsl" : "na", await hlBuilder(acct));
  assertAgentMaySend(action);

  const base = Date.now();
  const pre: HlSignItem[] = [];
  const levInt = Math.round(lev);
  if (await leverageNeedsUpdate(info, acct.address, a.market, levInt)) {
    const lv = updateLeverageAction(m.assetIndex, true, levInt);
    assertAgentMaySend(lv);
    pre.push({ action: lv, nonce: base });
  }
  const sign: HlSign = { venue: "hyperliquid", network: net, keyAddress: String(acct.key_address).toLowerCase(), action, nonce: base + pre.length, vaultAddress: null, expiresAt, ...(pre.length ? { pre } : {}) };
  const closeWord = isBuy ? "sell" : "buy";
  const summary = [
    `Hyperliquid ${net}: ${a.side} ${num(sz)} ${a.market} at ${levInt}x with $${num(usd)} margin (about $${num(usd * lev)} of ${a.market}).`,
    `Worst price: ${num(worst)}. The order fills at once at that price or better, or not at all.`,
    stopPx === null ? "Stop: none." : exitsOnVenue
      ? `Stop: ${closeWord} at market if the price ${isBuy ? "falls" : "rises"} to ${num(stopPx)}. It rests on Hyperliquid and fires with this device off.`
      : `Stop: ${num(stopPx)}. It is not placed on Hyperliquid, so it only fires while a device holding this key is open.`,
    targetPx === null ? "Target: none." : exitsOnVenue
      ? `Target: ${closeWord} at market if the price ${isBuy ? "rises" : "falls"} to ${num(targetPx)}. It rests on Hyperliquid and fires with this device off.`
      : `Target: ${num(targetPx)}. It is not placed on Hyperliquid, so it only fires while a device holding this key is open.`,
    ...(pre.length ? [`First sets ${a.market} leverage to ${levInt}x (cross) on this account.`] : []),
    `Signed by ${shortAddr(sign.keyAddress)} for account ${shortAddr(String(acct.address))}. Nothing here can withdraw or send funds.`,
  ];
  return { sign, summary, ctx: { kind: "hl_open", accountId: acct.id, account: acct.address, market: a.market, side: a.side, usd, lev, sz, px: fresh, worst, stopPx, targetPx, exitsOnVenue, assetIndex: m.assetIndex, szDecimals: m.szDecimals } };
}

async function seen(accountId: string, kind: "tid" | "oid", ref: unknown, positionId: string | null = null): Promise<void> {
  if (ref === undefined || ref === null) return;
  await q("insert into venue_fills_seen (account_id, kind, ref, position_id) values ($1,$2,$3,$4) on conflict do nothing", [accountId, kind, String(ref), positionId]);
}

async function submitHlOpen(row: any, p: Prepared, body: SubmitBody, onSend: () => void, venue: HlVenue): Promise<ExecResult> {
  const s = p.sign as HlSign, c = p.ctx, o = row.order as Record<string, any>;
  const net = await hlNet(s.network);
  const acct = await signerFor(c.accountId);
  if (String(acct.key_address).toLowerCase() !== s.keyAddress) throw new Error("the key on this account changed since the order was prepared");
  for (let i = 0; i < (s.pre?.length ?? 0); i++) {
    const r = await venue.relay(net, s.pre![i]!.action, s.pre![i]!.nonce, body.pre![i]!);
    if (r?.status !== "ok") return { ok: false, status: "rejected", detail: `Hyperliquid refused the leverage change: ${text(r?.response ?? r)}` };
  }
  // fills are matched to this position from this moment on (reconcile.ts); two seconds of slack for clock skew
  const openedAt = new Date(Date.now() - 2000);
  onSend();
  const res = await venue.relay(net, s.action, s.nonce, body.signature!);
  await markKeyUsed(acct);
  const statuses: any[] = res?.response?.data?.statuses ?? [];
  const filled = statuses[0]?.filled;
  const order = await one<{ id: string }>(
    `insert into orders (strategy_id, account_id, mode, venue, market, side, size_usd, leverage, request, response, status, fill_px, fill_sz)
     values ($1,$2,'live','hyperliquid',$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
    [row.strategy_id ?? null, acct.id, c.market, c.side, c.usd, c.lev, JSON.stringify({ action: JSON.stringify(s.action), nonce: s.nonce, signer: s.keyAddress, pre: s.pre?.length ?? 0, action_id: o.action?.id ?? null }), JSON.stringify(res ?? null), filled ? "filled" : "rejected", filled?.avgPx ?? null, filled?.totalSz ?? null],
  );
  if (!filled) return { ok: false, status: "rejected", detail: `Hyperliquid did not fill the order: ${text(statuses[0] ?? res?.response ?? res)}`, orderId: order!.id };
  await seen(acct.id, "oid", filled.oid);
  const entry = Number(filled.avgPx), got = Number(filled.totalSz);
  // the children are on the exchange only if it took every one of them
  const children = statuses.slice(1);
  const wires = ((s.action as any).orders as unknown[]).length;
  const childError = children.find((st) => st && typeof st === "object" && "error" in st) as { error?: unknown } | undefined;
  const onVenue = Boolean(c.exitsOnVenue) && statuses.length === wires && !childError;
  const local = exitPrices(entry, c.side, c.lev, o.action?.stopPct, o.action?.targetPct);
  const pos = await one<{ id: string }>(
    `insert into positions (strategy_id, account_id, mode, venue, market, side, entry_px, size, stop_px, target_px, margin_usd, opened_at, exits_on_venue)
     values ($1,$2,'live','hyperliquid',$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
    // a partial fill commits margin in proportion to what filled; on-exchange exits sit at the prices that were signed
    [row.strategy_id ?? null, acct.id, c.market, c.side, entry, got, onVenue ? c.stopPx : local.stop, onVenue ? c.targetPx : local.target, (c.usd * got) / c.sz, openedAt, onVenue],
  );
  const exits = onVenue ? "; stop and target rest on Hyperliquid"
    : c.exitsOnVenue ? `; Hyperliquid did not take the stop and target (${text(childError?.error ?? "no answer for them")}), so they only fire while a device holding this key is open`
    : "";
  return { ok: true, status: "filled", detail: `${c.side} ${filled.totalSz} ${c.market} at ${entry} on ${net}${exits}`, orderId: order!.id, positionId: pos!.id };
}

// ------------------------------------------------------------------------------ Hyperliquid: close

const near = (a: number, b: number) => Math.abs(a - b) <= Math.abs(b) * 1e-9;

async function openRows(row: any): Promise<any[]> {
  return q<any>(
    "select p.*, coalesce(p.network, a.network) as network from positions p join accounts a on a.id = p.account_id where p.id = any($1::uuid[]) and a.user_id = $2 and p.closed_at is null order by p.opened_at",
    [row.order.position_ids, row.user_id],
  );
}

async function prepareHlClose(row: any, open: any[], expiresAt: string, venue: HlVenue): Promise<Prepared> {
  const p0 = open[0];
  const net = hlCloseNet(p0.network);
  const acct = await signerFor(p0.account_id);
  const info = venue.info(net);
  const m = await loadPerpMarket(info, p0.market);
  const px = Number((await info.allMids())[p0.market]);
  if (!Number.isFinite(px)) throw new Error(`no ${net} price for ${p0.market}`);
  const isLong = p0.side === "long";
  const total = roundSize(open.reduce((s, p) => s + Number(p.size), 0), m.szDecimals);
  const worst = iocPrice(px, !isLong, m.szDecimals, await maxSlipBps());
  const action = orderAction([limitOrderWire({ asset: m.assetIndex, isBuy: !isLong, px: worst, sz: total, tif: "Ioc", reduceOnly: true })]);
  assertAgentMaySend(action);
  const base = Date.now();
  // the stop and target these positions left resting on the exchange are cancelled once the close has filled
  const post: HlSignItem[] = [];
  if (open.some((p) => p.exits_on_venue)) {
    try {
      const exits = open.flatMap((p) => [p.stop_px, p.target_px]).filter((v) => v !== null).map(Number);
      const resting = (await info.frontendOpenOrders(acct.address)).filter((r) => r.coin === p0.market && r.isTrigger && r.reduceOnly && exits.some((e) => near(Number(r.triggerPx), e)));
      if (resting.length) {
        const cancel = cancelAction(resting.map((r) => ({ a: m.assetIndex, o: r.oid })));
        assertAgentMaySend(cancel);
        post.push({ action: cancel, nonce: base + 1 });
      }
    } catch { /* the close still goes; a reduce-only trigger with no position behind it cannot open one */ }
  }
  const sign: HlSign = { venue: "hyperliquid", network: net, keyAddress: String(acct.key_address).toLowerCase(), action, nonce: base, vaultAddress: null, expiresAt, ...(post.length ? { post } : {}) };
  const summary = [
    `Hyperliquid ${net}: close ${num(total)} ${p0.market} ${p0.side} (${isLong ? "sell" : "buy"}, reduce only).`,
    `Worst price: ${num(worst)}. The order fills at once at that price or better, or not at all.`,
    ...(post.length ? [`Then cancels the ${(post[0]!.action as any).cancels.length === 1 ? "stop or target order" : "stop and target orders"} left resting on Hyperliquid for it.`] : []),
    `Signed by ${shortAddr(sign.keyAddress)} for account ${shortAddr(String(acct.address))}. Nothing here can withdraw or send funds.`,
  ];
  return { sign, summary, ctx: { kind: "hl_close", accountId: acct.id, market: p0.market, total, positionIds: open.map((p) => p.id) } };
}

export interface CloseOutcome { ok: boolean; notes: string[] }

async function submitHlClose(row: any, p: Prepared, body: SubmitBody, onSend: () => void, venue: HlVenue): Promise<CloseOutcome> {
  const s = p.sign as HlSign, c = p.ctx, reason = String(row.order.reason ?? "closed early");
  const net = hlCloseNet(s.network);
  const acct = await signerFor(c.accountId);
  if (String(acct.key_address).toLowerCase() !== s.keyAddress) throw new Error("the key on this account changed since the close was prepared");
  onSend();
  const res = await venue.relay(net, s.action, s.nonce, body.signature!);
  await markKeyUsed(acct);
  const filled = res?.response?.data?.statuses?.[0]?.filled;
  if (!filled) return { ok: false, notes: [`close ${c.market} rejected: ${text(res?.response?.data?.statuses?.[0] ?? res?.response ?? res)}`] };
  await seen(acct.id, "oid", filled.oid);
  // what filled is spread over the positions oldest first; a partial fill leaves the rest open
  let left = Number(filled.totalSz);
  const notes: string[] = [];
  for (const pos of await openRows(row)) {
    if (!(left > 0)) break;
    const take = Math.min(left, Number(pos.size));
    notes.push(await applyHlClose(pos, { avgPx: Number(filled.avgPx), totalSz: take }, reason));
    left -= take;
  }
  const allClosed = (await openRows(row)).length === 0;
  if (allClosed && s.post?.length && body.post?.length === s.post.length) {
    for (let i = 0; i < s.post.length; i++) {
      const r = await venue.relay(net, s.post[i]!.action, s.post[i]!.nonce, body.post[i]!).catch((e) => ({ status: "err", response: (e as Error).message }));
      if (r?.status !== "ok") notes.push(`the resting stop and target for ${c.market} could not be cancelled (${text(r?.response ?? r)}); cancel them on Hyperliquid`);
    }
  }
  return { ok: true, notes };
}

// ----------------------------------------------------------------------------------- Solana: open

async function prepareSolOpen(row: any, expiresAt: string): Promise<Prepared> {
  await assertDevnet();
  const o = row.order as Record<string, any>, a = o.action;
  const acct = await signerFor(o.account_id);
  const c = solClient();
  const user = new PublicKey(acct.key_address), mint = new PublicKey(a.market);
  const usd = Number(o.size_usd);
  const [su, pool, balance, reserve, slippage] = await Promise.all([
    solUsd(), poolFor(mint), c.conn.getBalance(user), config<number>("sol.direct_fee_reserve_lamports"), config<number>("sol.max_slippage_bps"),
  ]);
  const lamports = lamportsForUsd(usd, su);
  const quote = cpOut(pool.reserveQuote, pool.reserveBase, lamports);
  if (quote <= 0n) throw new Error("the pool quotes nothing for this size");
  // the wallet pays the swap, the network fee and the rent of its token account
  if (BigInt(balance) < lamports + BigInt(reserve)) {
    throw new Error(`this Solana key holds ${solAmount(BigInt(balance))} SOL; the trade needs ${solAmount(lamports)} SOL plus ${solAmount(BigInt(reserve))} SOL kept for fees`);
  }
  const least = minOut(quote, Number(slippage));
  const built = await c.unsignedTx(user, await c.directSwapTestammIxs({ user, mint, side: SIDE_BUY, amountIn: lamports, minOut: least }));
  const f = tokenUsdFromFill(lamports, quote, pool.decimals, su);
  const ex = exitPrices(f.usd, "long", 1, a.stopPct, a.targetPct);
  const sign: SolSign = { venue: "solana", network: "devnet", keyAddress: acct.key_address, txBase64: built.tx, expiresAt };
  const summary = [
    `Solana devnet: buy about ${num(f.tokens)} tokens of ${shortAddr(a.market)} with ${solAmount(lamports)} SOL ($${num(usd)}).`,
    `Worst price: at least ${num(Number(least) / 10 ** pool.decimals)} tokens, or the swap does not happen (${Number(slippage) / 100}% slippage allowed).`,
    ex.stop === null ? "Stop: none." : `Stop: sell if the price falls to about $${num(ex.stop, 6)} per token.`,
    ex.target === null ? "Target: none." : `Target: sell if the price rises to about $${num(ex.target, 6)} per token.`,
    SOL_EXITS_NOTICE,
    `Signed and paid by ${shortAddr(acct.key_address)}. SOL goes in and tokens come out to the same wallet; nothing is sent anywhere else.`,
  ];
  return { sign, summary, ctx: { kind: "sol_open", accountId: acct.id, wallet: acct.key_address, tradeKey: acct.trade_key_id, market: a.market, usd, lamports: lamports.toString(), quote: quote.toString(), minOut: least.toString(), slippage: Number(slippage), solUsd: su, decimals: pool.decimals } };
}

async function submitSolOpen(row: any, p: Prepared, body: SubmitBody, onSend: () => void): Promise<ExecResult> {
  await assertDevnet();
  const s = p.sign as SolSign, x = p.ctx, a = row.order.action;
  const acct = await signerFor(x.accountId);
  if (acct.key_address !== s.keyAddress) throw new Error("the key on this account changed since the swap was prepared");
  const c = solClient();
  const user = new PublicKey(s.keyAddress), mint = new PublicKey(x.market);
  const lamports = BigInt(x.lamports);
  const request = { action: a, wallet: x.wallet, tradeKey: x.tradeKey, lamportsIn: x.lamports, quoteOut: x.quote, minOut: x.minOut, slippageBps: x.slippage, solUsd: x.solUsd, solUsdSource: `Hyperliquid SOL mark (${market.network})` };
  const before = await c.walletTokens(user, mint);
  await markKeyUsed(acct);
  let signature: string;
  onSend();
  try {
    signature = await c.submitExact(body.signedTxBase64!, s.txBase64, s.keyAddress);
  } catch (e) {
    const order = await one<{ id: string }>(
      `insert into orders (strategy_id, account_id, mode, venue, market, side, size_usd, leverage, request, response, status)
       values ($1,$2,'live','solana',$3,'long',$4,1,$5,$6,'rejected') returning id`,
      [row.strategy_id ?? null, acct.id, x.market, x.usd, JSON.stringify(request), JSON.stringify({ error: (e as Error).message })],
    );
    return { ok: false, status: "rejected", detail: (e as Error).message, orderId: order!.id };
  }
  // the pool takes exactly the amount sent in; what came out is read from the wallet's token account
  const got = (await c.walletTokens(user, mint)) - before;
  const f = tokenUsdFromFill(lamports, got, x.decimals, x.solUsd);
  const order = await one<{ id: string }>(
    `insert into orders (strategy_id, account_id, mode, venue, market, side, size_usd, leverage, request, response, status, fill_px, fill_sz)
     values ($1,$2,'live','solana',$3,'long',$4,1,$5,$6,'filled',$7,$8) returning id`,
    [row.strategy_id ?? null, acct.id, x.market, x.usd, JSON.stringify(request), JSON.stringify({ signature, spentLamports: x.lamports, gotRaw: got.toString(), decimals: x.decimals, solPerToken: f.solPerToken }), f.usd, f.tokens],
  );
  const { stop, target } = exitPrices(f.usd, "long", 1, a.stopPct, a.targetPct);
  const pos = await one<{ id: string }>(
    `insert into positions (strategy_id, account_id, mode, venue, market, side, entry_px, size, stop_px, target_px, margin_usd)
     values ($1,$2,'live','solana',$3,'long',$4,$5,$6,$7,$8) returning id`,
    [row.strategy_id ?? null, acct.id, x.market, f.usd, f.tokens, stop, target, f.usd * f.tokens],
  );
  return { ok: true, status: "filled", detail: `bought ${f.tokens} tokens for ${solAmount(lamports)} SOL at $${f.usd.toPrecision(6)} each on devnet (${signature})`, orderId: order!.id, positionId: pos!.id };
}

// ---------------------------------------------------------------------------------- Solana: close

/** Null when there is nothing left to sell: the positions were closed here, with the notes to show. */
async function prepareSolClose(row: any, open: any[], expiresAt: string): Promise<Prepared | { done: string[] }> {
  await assertDevnet();
  const p0 = open[0], reason = String(row.order.reason ?? "closed early");
  const acct = await signerFor(p0.account_id);
  const c = solClient();
  const user = new PublicKey(acct.key_address), mint = new PublicKey(p0.market);
  const short = shortAddr(p0.market);
  const [held, pool, su, slippage] = await Promise.all([c.walletTokens(user, mint), poolFor(mint), solUsd(), config<number>("sol.max_slippage_bps")]);
  const want = open.reduce((s, p) => s + rawOf(Number(p.size), pool.decimals), 0n);
  const raw = held < want ? held : want;
  if (raw === 0n) {
    // the user moved the tokens themselves; there is nothing left to sell and no exit price to record
    await q("update positions set closed_at = now() where id = any($1::uuid[]) and closed_at is null", [open.map((p) => p.id)]);
    return { done: [`closed ${short} (${reason}): the tokens are no longer in the wallet, so no sale was made`] };
  }
  const quote = cpOut(pool.reserveBase, pool.reserveQuote, raw);
  const least = minOut(quote, Number(slippage));
  const built = await c.unsignedTx(user, await c.directSwapTestammIxs({ user, mint, side: SIDE_SELL, amountIn: raw, minOut: least }));
  const sign: SolSign = { venue: "solana", network: "devnet", keyAddress: acct.key_address, txBase64: built.tx, expiresAt };
  const summary = [
    `Solana devnet: sell ${num(Number(raw) / 10 ** pool.decimals)} tokens of ${short} for about ${solAmount(quote)} SOL.`,
    `Worst price: at least ${solAmount(least)} SOL, or the swap does not happen (${Number(slippage) / 100}% slippage allowed).`,
    ...(raw < want ? ["The wallet holds fewer tokens than the position; this sells what is there."] : []),
    `Signed and paid by ${shortAddr(acct.key_address)}. Tokens go in and SOL comes out to the same wallet; nothing is sent anywhere else.`,
  ];
  return { sign, summary, ctx: { kind: "sol_close", accountId: acct.id, wallet: acct.key_address, market: p0.market, raw: raw.toString(), want: want.toString(), quote: quote.toString(), slippage: Number(slippage), solUsd: su, decimals: pool.decimals, positionIds: open.map((p) => p.id) } };
}

async function submitSolClose(row: any, p: Prepared, body: SubmitBody, onSend: () => void): Promise<CloseOutcome> {
  await assertDevnet();
  const s = p.sign as SolSign, x = p.ctx, reason = String(row.order.reason ?? "closed early");
  const acct = await signerFor(x.accountId);
  if (acct.key_address !== s.keyAddress) throw new Error("the key on this account changed since the sale was prepared");
  const c = solClient();
  const mint = new PublicKey(x.market), short = shortAddr(x.market);
  await markKeyUsed(acct);
  let signature: string;
  onSend();
  try {
    signature = await c.submitExact(body.signedTxBase64!, s.txBase64, s.keyAddress);
  } catch (e) {
    return { ok: false, notes: [`close ${short} rejected: ${(e as Error).message}`] };
  }
  // what the pool paid out, from the transaction; if the node cannot return it, the quote taken at prepare time
  const raw = BigInt(x.raw), want = BigInt(x.want), quote = BigInt(x.quote);
  const delta = await c.poolQuoteDelta(signature, mint);
  const received = delta !== null && delta < 0n ? -delta : quote;
  const f = tokenUsdFromFill(received, raw, x.decimals, x.solUsd);
  const open = await openRows(row);
  await q(
    `insert into orders (strategy_id, account_id, mode, venue, market, side, size_usd, leverage, request, response, status, fill_px, fill_sz)
     values ($1,$2,'live','solana',$3,'sell',$4,1,$5,$6,'filled',$7,$8)`,
    [row.strategy_id ?? null, acct.id, x.market, f.usd * f.tokens, JSON.stringify({ close: x.positionIds, reason, wallet: x.wallet, rawIn: x.raw, quoteLamports: x.quote, slippageBps: x.slippage, solUsd: x.solUsd, solUsdSource: `Hyperliquid SOL mark (${market.network})` }),
      JSON.stringify({ signature, receivedLamports: received.toString(), receivedSource: delta !== null && delta < 0n ? "transaction" : "pool quote before the sale", solPerToken: f.solPerToken }), f.usd, f.tokens],
  );
  // every position gets the same price; when the wallet held less than the positions, each is cut in proportion
  const share = want > 0n ? Number(raw) / Number(want) : 1;
  const notes: string[] = [];
  for (const pos of open) {
    const size = Number(pos.size) * (raw < want ? share : 1);
    const pnl = pnlUsd("long", Number(pos.entry_px), f.usd, size);
    await q("update positions set closed_at = now(), exit_px = $2, pnl_usd = $3, size = $4 where id = $1", [pos.id, f.usd, pnl, size]);
    notes.push(`closed ${short} (${reason}) at $${f.usd.toPrecision(6)}, ${pnl >= 0 ? "+" : ""}$${pnl.toFixed(2)} (${signature})`);
  }
  return { ok: true, notes };
}

// ------------------------------------------------------------------------------- venue plugins

/** The plugin for a request's order, or null for the built-in venues. */
const pluginOfOrder = (o: Record<string, any>): VenuePlugin | null =>
  pluginNamed(o.plugin) ?? pluginFor({ venue: o.venue, network: o.network, market: o.action?.market ?? o.market });
/** A prepared payload remembers the plugin that made it, so verify and submit go back to the same one. */
const named = (p: PluginPrepared, plugin: VenuePlugin): Prepared => ({ ...p, ctx: { ...p.ctx, plugin: plugin.name } }) as Prepared;
const pluginOfPrepared = (p: Prepared): VenuePlugin | null => pluginNamed(p.ctx?.plugin);

// -------------------------------------------------------------------------------- the three steps

/** Step 1 for an open: the payload the device must sign. `fresh` is the price approve just read. */
export async function prepareOpen(row: any, fresh: number, expiresAt: string, venue: HlVenue = hlVenue): Promise<Prepared> {
  const plugin = pluginOfOrder(row.order);
  if (plugin) return named(await plugin.prepareOpen(row, fresh, expiresAt), plugin);
  return row.order.venue === "solana" ? prepareSolOpen(row, expiresAt) : prepareHlOpen(row, fresh, expiresAt, venue);
}

/** Step 1 for a close. `done` instead of a payload when nothing needs signing any more. */
export async function prepareClose(row: any, expiresAt: string, venue: HlVenue = hlVenue): Promise<Prepared | { done: string[] }> {
  const open = await openRows(row);
  if (open.length === 0) return { done: [] };
  const plugin = pluginFor({ venue: open[0].venue, network: open[0].network, market: open[0].market });
  if (plugin) {
    const r = await plugin.prepareClose(row, open, expiresAt);
    return "done" in r ? r : named(r, plugin);
  }
  return open[0].venue === "solana" ? prepareSolClose(row, open, expiresAt) : prepareHlClose(row, open, expiresAt, venue);
}

/**
 * Step 3, the check: did the registered key sign exactly what was prepared? No key is needed to tell.
 * Throws SubmitError otherwise; nothing has been sent and the request is unchanged.
 */
export function verifySubmission(p: Prepared, body: SubmitBody): void {
  const plugin = pluginOfPrepared(p);
  if (plugin) return plugin.verify(p as PluginPrepared, body);
  const s = p.sign as HlSign | SolSign;
  if (s.venue === "solana") {
    if (typeof body?.signedTxBase64 !== "string" || body.signedTxBase64.length < 100 || body.signedTxBase64.length > 8000) throw new SubmitError("Send the signed transaction as signedTxBase64.");
    try { checkSignedTx(body.signedTxBase64, s.txBase64, s.keyAddress); } catch (e) { throw new SubmitError(`Refused: ${(e as Error).message}.`); }
    return;
  }
  const check = (item: HlSignItem, sig: Signature | undefined, what: string) => {
    let who: string;
    try { who = recoverL1Signer(item.action, s.vaultAddress, item.nonce, null, s.network === "mainnet", sig as Signature); }
    catch { throw new SubmitError(`Send the signature for ${what} as { r, s, v }.`); }
    if (who !== s.keyAddress) throw new SubmitError(`Refused: ${what} was not signed by ${shortAddr(s.keyAddress)}, the key registered for this account.`);
  };
  check({ action: s.action, nonce: s.nonce }, body?.signature, "the order");
  const pre = s.pre ?? [], post = s.post ?? [];
  if ((body?.pre?.length ?? 0) !== pre.length) throw new SubmitError(`This order needs ${pre.length} more ${pre.length === 1 ? "signature" : "signatures"} in pre (the leverage change).`);
  pre.forEach((item, i) => check(item, body.pre![i], "the leverage change"));
  // the cancels that follow a close are optional: without them the close still goes
  if (body?.post?.length) {
    if (body.post.length !== post.length) throw new SubmitError(`This close takes ${post.length} ${post.length === 1 ? "signature" : "signatures"} in post.`);
    post.forEach((item, i) => check(item, body.post![i], "the cancel"));
  }
}

/** Step 3 for an open: relay what was prepared with the device's signature and record the fill. */
export async function submitOpen(row: any, p: Prepared, body: SubmitBody, onSend: () => void, venue: HlVenue = hlVenue): Promise<ExecResult> {
  const plugin = pluginOfPrepared(p);
  if (plugin) return plugin.submitOpen(row, p as PluginPrepared, body, onSend);
  return p.sign.venue === "solana" ? submitSolOpen(row, p, body, onSend) : submitHlOpen(row, p, body, onSend, venue);
}

/** Step 3 for a close. */
export async function submitClose(row: any, p: Prepared, body: SubmitBody, onSend: () => void, venue: HlVenue = hlVenue): Promise<CloseOutcome> {
  const plugin = pluginOfPrepared(p);
  if (plugin) return plugin.submitClose(row, p as PluginPrepared, body, onSend);
  return p.sign.venue === "solana" ? submitSolClose(row, p, body, onSend) : submitHlClose(row, p, body, onSend, venue);
}
