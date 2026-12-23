// Solana MAINNET spot through Jupiter (lane 2b; owner 2026-11-29: small capped swaps). A venue plugin
// (venues.ts): venue "solana", network "mainnet". Real money, so:
//   - Live opens are refused unless config sol.mainnet_enabled is true, and each is capped by
//     sol.mainnet_max_trade_usd and, per user per UTC day (today's filled live mainnet Solana buys plus this one),
//     sol.mainnet_max_daily_usd. Checked when the request is made AND again when the swap is prepared.
//     Closes are never refused by the switch or the caps: a user can always sell what they hold.
//   - A buy must pass the token safety checks (rugChecks in @tome/route/jupiter, thresholds in config sol.jup_*);
//     the result goes into the request's quote so the card can show each check. A failed check refuses the request.
//   - The server compiles the v0 message from Jupiter's /build instructions (checked against what a swap may do)
//     with the user's registered key as fee payer; the device signs those exact bytes; the server checks the
//     signature without any key, relays the PREPARED message with that signature through TOME_SOL_MAINNET_RPC,
//     confirms it and reads the real fill from the transaction's balance changes.
//   - A quote whose blockhash has run out (lastValidBlockHeight) is not sent: approve again for a fresh quote.
// Buys spend SOL (default) or USDC (action.pay "USDC"); sells (closes) sell the held token back to SOL. Stops and
// targets are local (an urgent close the device signs, like devnet). Marks are Jupiter Price v3. Practice uses real
// Jupiter quotes and writes nothing to any chain.
import { Connection, PublicKey, VersionedTransaction } from "@solana/web3.js";
import { one, q, config } from "@tome/db";
import type { Action, Limits } from "@tome/core";
import {
  BUILD_MAX_BYTES, MAX_CU_LIMIT, QUOTE_TAKER, isTooBig, SOL_MINT, USDC_MINT, buildSwap, checkSignedV0, compileSwap, isMint, prices, routeOf, rugChecks,
  searchTokens as jupSearch, tokenByMint, type JupBuild, type Safety, type SafetyThresholds,
} from "@tome/route/jupiter";
import type { ExecResult } from "../execute.ts";
import { guardOpenOrKill } from "../guard.ts";
import { NEEDS_DEVICE, KeyError, accountWithKey, keyState, liveAccount, markKeyUsed, signRefusal } from "../live-account.ts";
import { SOL_EXITS_NOTICE, SubmitError } from "../sign.ts";
import { exitPrices, pnlUsd, usdOf } from "../sizing.ts";
import { chargeOpen, closePracticePosition, inTx, practiceFeeUsd } from "../practice-cash.ts";
import type { PluginPrepared, PluginSubmit, ResolveInput, Resolved, VenuePlugin } from "../venues.ts";

// ------------------------------------------------------------------------------------------ deps, config

export interface JupiterDeps {
  /** the mainnet RPC everything is read from and relayed through */
  rpc(): Connection;
  /** what `owner` holds of `mint` in base units (SOL: lamports) */
  balance(owner: string, mint: string): Promise<bigint>;
}

let conn: Connection | null = null;
const defaultRpc = () => (conn ??= new Connection(process.env.TOME_SOL_MAINNET_RPC || "https://api.mainnet-beta.solana.com", "confirmed"));

async function chainBalance(owner: string, mint: string): Promise<bigint> {
  const c = jupiterDeps.rpc(), who = new PublicKey(owner);
  if (mint === SOL_MINT) return BigInt(await c.getBalance(who, "confirmed"));
  const r = await c.getParsedTokenAccountsByOwner(who, { mint: new PublicKey(mint) }, "confirmed");
  return r.value.reduce((s, a) => s + BigInt((a.account.data as any).parsed?.info?.tokenAmount?.amount ?? "0"), 0n);
}

/** Tests replace these (an empty throwaway wallet holds nothing); everything else is real. */
export const jupiterDeps: JupiterDeps = { rpc: defaultRpc, balance: chainBalance };

const short = (s: string) => (s.length > 12 ? `${s.slice(0, 4)}...${s.slice(-4)}` : s);
const num = (n: number, sig = 6) => String(+n.toPrecision(sig));
const sol = (lamports: bigint | number) => num(Number(lamports) / 1e9, 6);
const units = (raw: bigint | string, decimals: number) => Number(raw) / 10 ** decimals;
const toRaw = (amount: number, decimals: number) => BigInt(Math.floor(amount * 10 ** decimals));

/** The switch for live mainnet opens. */
async function assertMainnetOpen(): Promise<void> {
  if ((await config<boolean>("sol.mainnet_enabled").catch(() => false)) !== true) {
    throw new Error("Solana mainnet trading is switched off right now, so tome cannot place this trade.");
  }
}

export interface MainnetCaps { maxTradeUsd: number; maxDailyUsd: number; spentTodayUsd: number }

/** The caps and what this user has already bought on Solana mainnet today (UTC), from filled live orders. */
export async function mainnetCaps(userId: string): Promise<MainnetCaps> {
  const [maxTrade, maxDaily, spent] = await Promise.all([
    config<number>("sol.mainnet_max_trade_usd"), config<number>("sol.mainnet_max_daily_usd"),
    one<{ usd: string | null }>(
      `select coalesce(sum(o.size_usd), 0) as usd from orders o join accounts a on a.id = o.account_id
        where a.user_id = $1 and a.network = 'mainnet' and o.venue = 'solana' and o.mode = 'live' and o.side = 'long' and o.status = 'filled'
          and o.created_at >= (date_trunc('day', now() at time zone 'utc') at time zone 'utc')`,
      [userId],
    ),
  ]);
  return { maxTradeUsd: Number(maxTrade), maxDailyUsd: Number(maxDaily), spentTodayUsd: Number(spent?.usd ?? 0) };
}

/** Refuse a live mainnet buy over either cap. */
export async function checkMainnetCaps(userId: string, usd: number): Promise<MainnetCaps> {
  const c = await mainnetCaps(userId);
  if (!(usd <= c.maxTradeUsd)) throw new Error(`A Solana mainnet trade is capped at $${c.maxTradeUsd}; this one is $${num(usd)}. Make it smaller.`);
  if (!(c.spentTodayUsd + usd <= c.maxDailyUsd)) {
    throw new Error(`Solana mainnet buys are capped at $${c.maxDailyUsd} a day; $${num(c.spentTodayUsd)} is used today, so $${num(usd)} more does not fit. The cap resets at 00:00 UTC.`);
  }
  return c;
}

export async function safetyThresholds(): Promise<SafetyThresholds> {
  const [minLiquidityUsd, minOrganicScore, maxTopHoldersPct, maxBuysPerSell1h, minAgeHours, refuseSus, stockTags] = await Promise.all([
    config<number>("sol.jup_min_liquidity_usd"), config<number>("sol.jup_min_organic_score"), config<number>("sol.jup_max_top_holders_pct"),
    config<number>("sol.jup_max_buys_per_sell_1h"), config<number>("sol.jup_min_age_hours"), config<boolean>("sol.jup_refuse_sus"), config<string[]>("sol.jup_stock_tags"),
  ]);
  return {
    minLiquidityUsd: Number(minLiquidityUsd), minOrganicScore: Number(minOrganicScore), maxTopHoldersPct: Number(maxTopHoldersPct),
    maxBuysPerSell1h: Number(maxBuysPerSell1h), minAgeHours: Number(minAgeHours), refuseSus: refuseSus === true, stockTags: Array.isArray(stockTags) ? stockTags : [],
  };
}

async function platformFee(): Promise<{ bps: number; account: string | null }> {
  const [bps, account] = await Promise.all([config<number>("fees.jup_platform_bps"), config<string | null>("fees.jup_fee_account")]);
  return { bps: Number(bps) || 0, account: typeof account === "string" && account ? account : null };
}

const slippage = async () => Number(await config<number>("sol.jup_max_slippage_bps"));

// ---------------------------------------------------------------------------------- functions for chat tools

/** Token search for the chat and the ticket: mints return what they are, text returns verified tokens only. */
export async function searchTokens(query: string) {
  const list = await jupSearch(query);
  const tags = (await safetyThresholds()).stockTags;
  return list.slice(0, 20).map((t) => ({
    mint: t.id, symbol: t.symbol, name: t.name, decimals: t.decimals, icon: t.icon ?? null, verified: t.isVerified === true,
    stock: t.isVerified === true && (t.tags ?? []).some((x) => tags.includes(x)), tags: t.tags ?? [],
    usdPrice: t.usdPrice ?? null, liquidityUsd: t.liquidity ?? null, mcapUsd: t.mcap ?? null, organicScore: t.organicScore ?? null,
  }));
}

/** Every safety check for one mint, with its value and whether it passed. */
export async function tokenSafety(mint: string): Promise<Safety> {
  if (!isMint(mint)) throw new Error(`${mint} is not a Solana token address`);
  return rugChecks(await tokenByMint(mint), mint, await safetyThresholds());
}

export type PayToken = "SOL" | "USDC";
const payMintOf = (pay: PayToken) => (pay === "USDC" ? USDC_MINT : SOL_MINT);
/** What a buy spends: action.pay (or spend) "USDC", else SOL. */
export const payOf = (a: Action | Record<string, any>): PayToken => (String((a as any).pay ?? (a as any).spend ?? "SOL").toUpperCase() === "USDC" ? "USDC" : "SOL");

export interface JupQuote {
  side: "buy" | "sell"; mint: string; payMint: string; amountIn: string; amountOut: string; minOut: string;
  /** buy: tokens received; sell: tokens sold */
  tokens: number; decimals: number; payDecimals: number;
  /** USD per token on this route at this size, and Jupiter's spot price (Price v3) */
  routePx: number; spotPx: number; payUsd: number; usd: number;
  priceImpactBps: number; hops: string[]; slippageBps: number; build: JupBuild;
}

/**
 * A Jupiter quote. Buy: spend `usd` worth of SOL or USDC on `mint`. Sell: sell `tokens` of `mint` for SOL.
 * `taker` is the wallet the route is built for (a quote-only wallet when left out).
 */
export async function jupQuote(o: { mint: string; side?: "buy" | "sell"; usd?: number; tokens?: number; pay?: PayToken; taker?: string; slippageBps?: number }): Promise<JupQuote> {
  if (!isMint(o.mint)) throw new Error(`${o.mint} is not a Solana token address`);
  const side = o.side ?? "buy";
  const payMint = side === "sell" ? SOL_MINT : payMintOf(o.pay ?? "SOL");
  if (o.mint === payMint) throw new Error("that is the token the trade pays with; pick another token");
  const slip = o.slippageBps ?? (await slippage());
  const px = await prices([payMint, o.mint], 3000);
  const pp = px[payMint], tp = px[o.mint];
  if (!pp) throw new Error("Jupiter has no price for SOL or USDC right now; try again shortly");
  if (!tp) throw new Error(`Jupiter has no reliable price for ${short(o.mint)} right now, so tome will not trade it`);
  const fee = await platformFee();
  let amountIn: bigint;
  if (side === "buy") {
    if (!(Number(o.usd) > 0)) throw new Error("say how many dollars to spend");
    amountIn = toRaw(Number(o.usd) / pp.usdPrice, pp.decimals);
  } else {
    if (!(Number(o.tokens) > 0)) throw new Error("say how many tokens to sell");
    amountIn = toRaw(Number(o.tokens), tp.decimals);
  }
  if (amountIn <= 0n) throw new Error("that amount is too small to trade");
  const b = await buildSwap({
    inputMint: side === "buy" ? payMint : o.mint, outputMint: side === "buy" ? o.mint : payMint, amount: amountIn, taker: o.taker ?? QUOTE_TAKER,
    slippageBps: slip, platformFeeBps: fee.bps, feeAccount: fee.account,
  });
  const r = routeOf(b);
  const tokens = side === "buy" ? units(r.amountOut, tp.decimals) : units(r.amountIn, tp.decimals);
  const usd = side === "buy" ? Number(o.usd) : units(r.amountOut, pp.decimals) * pp.usdPrice;
  if (!(tokens > 0)) throw new Error("Jupiter quotes nothing for this size");
  return {
    side, mint: o.mint, payMint, amountIn: r.amountIn, amountOut: r.amountOut, minOut: r.minOut, tokens, decimals: tp.decimals, payDecimals: pp.decimals,
    routePx: usd / tokens, spotPx: tp.usdPrice, payUsd: pp.usdPrice, usd, priceImpactBps: Math.round(r.priceImpact * 10_000), hops: r.hops, slippageBps: slip, build: b,
  };
}

// ------------------------------------------------------------------------------------------- accounts

async function practiceAccount(userId: string): Promise<string> {
  const row = await one<{ id: string }>(
    `insert into accounts (user_id, venue, network, address) values ($1,'solana','mainnet','practice')
     on conflict (user_id, venue, network, address) do update set address = excluded.address returning id`,
    [userId],
  );
  return row!.id;
}

async function mainnetLiveAccount(userId: string): Promise<any> {
  const acct = await liveAccount(userId, "solana", "mainnet");
  if (!acct || keyState(acct) !== "on") throw new KeyError("Add a Solana mainnet key to your device vault, register it in Keys and switch it on before trading on Solana mainnet.");
  return acct;
}

async function signerFor(accountId: string): Promise<any> {
  // read fresh: a key switched off or removed since the request was made must not be asked to sign
  const acct = await accountWithKey(accountId);
  const no = signRefusal(acct);
  if (no) throw new Error(no);
  if (acct.venue !== "solana" || acct.network !== "mainnet") throw new Error("this account is not a Solana mainnet account");
  return acct;
}

// --------------------------------------------------------------------------------------------- relay

/** Send the exact bytes (preflight on), wait for confirmation within the blockhash's life. */
async function relay(c: Connection, bytes: Uint8Array, blockhash: string, lastValidBlockHeight: number): Promise<string> {
  let sig: string;
  try {
    sig = await c.sendRawTransaction(bytes, { skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 5 });
  } catch (e) {
    throw new Error(`the network refused the swap before it ran: ${solError(e)}`);
  }
  const res = await c.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
  if (res.value.err) throw new Error(`the swap failed on chain: ${JSON.stringify(res.value.err)} (${sig})`);
  return sig;
}

function solError(e: unknown): string {
  const any = e as any;
  const logs: string[] = any?.logs ?? any?.transactionLogs ?? [];
  const line = logs.find((l) => /Error|failed|insufficient/i.test(l));
  return (line ?? any?.message ?? String(e)).split("\n")[0].slice(0, 240);
}

export interface Fill { spentRaw: bigint; gotRaw: bigint; feeLamports: number }

/**
 * What a confirmed swap moved for `owner`, from the transaction's own balance changes: token accounts by owner and
 * mint; native SOL from the fee payer's lamports plus the fee (the payer is account 0). A SOL input is the exact
 * amount sent in (ExactIn), because the lamport change also carries the rent of token accounts the swap opened.
 */
export function fillFromTx(tx: { meta: any; transaction: { message: any } }, owner: string, inMint: string, outMint: string, exactIn: bigint): Fill {
  const m = tx.meta;
  if (!m) throw new Error("the transaction has no balance data");
  const tokenDelta = (mint: string) => {
    const sum = (list: any[]): bigint => (list ?? []).filter((b) => b.owner === owner && b.mint === mint).reduce((s: bigint, b: any) => s + BigInt(b.uiTokenAmount.amount), 0n);
    return sum(m.postTokenBalances) - sum(m.preTokenBalances);
  };
  const keys = tx.transaction.message.staticAccountKeys ?? tx.transaction.message.accountKeys;
  const payer = (keys?.[0]?.toBase58?.() ?? keys?.[0]?.pubkey?.toBase58?.() ?? String(keys?.[0])) as string;
  if (payer !== owner) throw new Error("the transaction's fee payer is not this wallet");
  const fee = Number(m.fee ?? 0);
  const native = BigInt(m.postBalances[0]) - BigInt(m.preBalances[0]) + BigInt(fee);
  const delta = (mint: string) => (mint === SOL_MINT ? native + tokenDelta(SOL_MINT) : tokenDelta(mint));
  const spentRaw = inMint === SOL_MINT ? exactIn : -delta(inMint);
  return { spentRaw, gotRaw: delta(outMint), feeLamports: fee };
}

async function confirmedTx(c: Connection, sig: string) {
  for (let i = 0; i < 8; i++) {
    const tx = await c.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null);
    if (tx?.meta) return tx;
    await new Promise((r) => setTimeout(r, 700));
  }
  return null;
}

/** The compute limit for this route: 1.2 x what a simulation used, or the fallback when it could not be simulated. */
async function cuLimitFor(c: Connection, b: JupBuild, payer: string, maxCuPrice: number): Promise<{ cuLimit: number; simErr: string | null; simUnits: number | null }> {
  const fallback = Number(await config<number>("sol.jup_cu_limit_fallback"));
  try {
    const trial = compileSwap(b, payer, { cuLimit: MAX_CU_LIMIT, maxCuPrice });
    const sim = await c.simulateTransaction(VersionedTransaction.deserialize(Buffer.from(trial.txBase64, "base64")), { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" });
    const used = sim.value.unitsConsumed ?? null;
    if (sim.value.err || !used) return { cuLimit: fallback, simErr: sim.value.err ? JSON.stringify(sim.value.err) : "no units reported", simUnits: used };
    return { cuLimit: Math.min(MAX_CU_LIMIT, Math.ceil(used * 1.2)), simErr: null, simUnits: used };
  } catch (e) {
    if (/refused Jupiter's route/.test((e as Error).message) || isTooBig(e)) throw e;
    return { cuLimit: fallback, simErr: (e as Error).message.slice(0, 200), simUnits: null };
  }
}

/** A fresh /build for this wallet, fetched again once if its blockhash is about to run out. */
async function freshBuild(c: Connection, p: Parameters<typeof buildSwap>[0]): Promise<JupBuild> {
  const minLeft = Number(await config<number>("sol.jup_min_blocks_left"));
  let b = await buildSwap(p);
  const height = await c.getBlockHeight("confirmed");
  if (b.blockhashWithMetadata.lastValidBlockHeight - height < minLeft) b = await buildSwap(p);
  return b;
}

/** Compile what the device signs, with the summary's fee line. */
async function compileFor(c: Connection, b: JupBuild, payer: string) {
  const maxCuPrice = Number(await config<number>("sol.jup_max_cu_price_microlamports"));
  const cu = await cuLimitFor(c, b, payer, maxCuPrice);
  const compiled = compileSwap(b, payer, { cuLimit: cu.cuLimit, maxCuPrice });
  const priorityLamports = (compiled.cuPrice * BigInt(compiled.cuLimit)) / 1_000_000n;
  const opensAccounts = b.setupInstructions.some((i) => i.programId === "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
  return { compiled, cu, priorityLamports, opensAccounts };
}

/** A fresh route for this wallet, compiled; asked again with a smaller byte budget when it does not fit one transaction. */
async function routeFor(c: Connection, p: Parameters<typeof buildSwap>[0], payer: string) {
  for (const maxBytes of BUILD_MAX_BYTES) {
    const b = await freshBuild(c, { ...p, maxBytes });
    try { return { b, ...(await compileFor(c, b, payer)) }; } catch (e) { if (!isTooBig(e)) throw e; }
  }
  throw new Error("Jupiter could not find a route for this swap that fits in one Solana transaction; try again shortly");
}

// ---------------------------------------------------------------------------------------------- plugin

function feeLine(fee: { bps: number; account: string | null }, priorityLamports: bigint): string {
  const tome = fee.bps > 0 && fee.account ? `tome's fee is ${fee.bps / 100}% of the swap` : "No tome fee";
  return `${tome}. Network fee: 5000 lamports plus a priority fee of at most ${sol(priorityLamports)} SOL.`;
}

async function resolveOpen(x: ResolveInput): Promise<Resolved> {
  const a = x.action;
  if (a.kind !== "buy" && a.kind !== "open") throw new Error("a Solana trade request is a buy; to sell, close the position");
  if (a.side === "short") throw new Error("Solana is spot only: tome can buy and sell tokens there, not short them");
  if (!isMint(a.market)) throw new Error(`${a.market} is not a Solana token address`);
  const pay = payOf(a);
  if (a.market === payMintOf(pay)) throw new Error("that is the token the trade pays with; pick another token");
  const usd = usdOf(a, x.limits);
  await guardOpenOrKill({ strategyId: x.strategyId, userId: x.userId, mode: x.mode, limits: x.limits, usd, leverage: 1, feeUsd: x.mode === "practice" ? await practiceFeeUsd("jupiter", usd) : 0 });
  let caps: MainnetCaps | null = null;
  let accountId: string, label: string, keyAddress: string | null = null;
  if (x.mode === "live") {
    await assertMainnetOpen();
    caps = await checkMainnetCaps(x.userId, usd);
    const acct = await mainnetLiveAccount(x.userId);
    accountId = acct.id; keyAddress = String(acct.key_address);
    label = `${acct.key_label} (Solana mainnet ${short(String(acct.address))})`;
  } else {
    accountId = await practiceAccount(x.userId);
    label = "Practice account";
  }
  const safety = await tokenSafety(a.market);
  if (!safety.ok) throw new Error(safety.refusal!);
  const qd = await jupQuote({ mint: a.market, side: "buy", usd, pay, taker: keyAddress ?? undefined });
  const fee = await platformFee();
  const ex = exitPrices(qd.routePx, "long", 1, a.stopPct, a.targetPct);
  return {
    order: {
      venue: "solana", network: "mainnet", mode: x.mode, market: a.market, symbol: safety.symbol, side: "long", size_usd: usd, leverage: 1, notional_usd: usd, size: qd.tokens,
      account_id: accountId, account_label: label, key_address: keyAddress, max_slippage_bps: qd.slippageBps, pay, pay_mint: qd.payMint, decimals: qd.decimals, action: a, limits: x.limits,
    },
    // px is Jupiter's spot price (what approve compares with); route_px is this size's price on the route
    quote: {
      px: qd.spotPx, route_px: qd.routePx, at: new Date().toISOString(), source: "Jupiter Price v3; route from Jupiter Swap API v2",
      est_fee_usd: fee.bps > 0 && fee.account ? (usd * fee.bps) / 10_000 : null, fee_note: fee.bps > 0 && fee.account ? "tome platform fee" : null,
      est_slippage_bps: qd.priceImpactBps, route: `Jupiter: ${qd.hops.join(" > ")}`, tokens: qd.tokens, pay, network: "mainnet",
      safety, caps: caps ? { max_trade_usd: caps.maxTradeUsd, max_daily_usd: caps.maxDailyUsd, spent_today_usd: caps.spentTodayUsd } : null,
    },
    exits: { stop_pct: a.stopPct ?? null, target_pct: a.targetPct ?? null, stop_px: ex.stop, target_px: ex.target, on_venue: false },
  };
}

async function executePractice(x: { userId: string; strategyId?: string; action: Action; limits: Limits }): Promise<ExecResult> {
  const a = x.action;
  if (a.side === "short") return { ok: false, status: "rejected", detail: "Solana is spot only: tome can buy and sell tokens there, not short them" };
  const usd = usdOf(a, x.limits);
  // route pool fees are inside the quote; tome's platform fee is charged as it would be live
  const fee = await practiceFeeUsd("jupiter", usd);
  await guardOpenOrKill({ strategyId: x.strategyId, userId: x.userId, mode: "practice", limits: x.limits, usd, leverage: 1, feeUsd: fee });
  const qd = await jupQuote({ mint: a.market, side: "buy", usd, pay: payOf(a) });
  const { stop, target } = exitPrices(qd.routePx, "long", 1, a.stopPct, a.targetPct);
  const accountId = await practiceAccount(x.userId);
  const { order, pos } = await inTx(async (c) => {
    const order = (await c.query<{ id: string }>(
      `insert into orders (strategy_id, account_id, mode, venue, market, side, size_usd, leverage, request, status, fill_px, fill_sz)
       values ($1,$2,'practice','solana',$3,'long',$4,1,$5,'practice',$6,$7) returning id`,
      [x.strategyId ?? null, accountId, a.market, usd, JSON.stringify({ action: a, network: "mainnet", payMint: qd.payMint, amountIn: qd.amountIn, quoteOut: qd.amountOut, hops: qd.hops, priceSource: "Jupiter route quote", feeUsd: fee }), qd.routePx, qd.tokens],
    )).rows[0]!;
    const pos = (await c.query<{ id: string }>(
      `insert into positions (strategy_id, account_id, mode, venue, network, market, side, entry_px, size, stop_px, target_px, margin_usd, cost_usd)
       values ($1,$2,'practice','solana','mainnet',$3,'long',$4,$5,$6,$7,$8,$8) returning id`,
      [x.strategyId ?? null, accountId, a.market, qd.routePx, qd.tokens, stop, target, usd],
    )).rows[0]!;
    await chargeOpen(c, { userId: x.userId, costUsd: usd, feeUsd: fee, positionId: pos.id, orderId: order.id });
    return { order, pos };
  });
  return { ok: true, status: "practice", detail: `practice buy ${num(qd.tokens)} of ${short(a.market)} for $${num(usd)} at $${num(qd.routePx)} each (Jupiter quote, Solana mainnet)`, orderId: order.id, positionId: pos.id };
}

async function closePosition(p: any, reason: string): Promise<string> {
  const name = short(String(p.market));
  if (p.mode !== "practice") return `close ${name} not possible: ${NEEDS_DEVICE}`;
  const size = Number(p.size), entry = Number(p.entry_px);
  const qd = await jupQuote({ mint: p.market, side: "sell", tokens: size });
  const px = qd.usd / qd.tokens;
  const pnl = pnlUsd("long", entry, px, size);
  await closePracticePosition(p, px, pnl, { feeUsd: await practiceFeeUsd("jupiter", px * size) });
  return `closed ${name} (${reason}) at $${num(px)}, ${pnl >= 0 ? "+" : "-"}$${Math.abs(pnl).toFixed(2)}`;
}

async function mark(p: { market: string }): Promise<number> {
  const px = (await prices([p.market], 5000))[p.market];
  if (!px) throw new Error(`Jupiter has no price for ${short(p.market)} right now`);
  return px.usdPrice;
}

async function livePrice(o: Record<string, any>): Promise<number> {
  const px = (await prices([String(o.market)]))[String(o.market)];
  if (!px) throw new Error(`Jupiter has no price for ${short(String(o.market))} right now`);
  return px.usdPrice;
}

async function prepareOpen(row: any, _fresh: number, expiresAt: string): Promise<PluginPrepared> {
  await assertMainnetOpen();
  const o = row.order as Record<string, any>, a = o.action as Action;
  const acct = await signerFor(o.account_id);
  const wallet = String(acct.key_address);
  if (o.key_address && o.key_address !== wallet) throw new Error("the key on this account changed since the request was made");
  const usd = Number(o.size_usd);
  const caps = await checkMainnetCaps(row.user_id, usd);
  const c = jupiterDeps.rpc();
  const payMint = String(o.pay_mint ?? SOL_MINT);
  const [px, slip, fee, reserve] = await Promise.all([prices([payMint, a.market], 3000), slippage(), platformFee(), config<number>("sol.jup_fee_reserve_lamports")]);
  const pp = px[payMint], tp = px[a.market];
  if (!pp || !tp) throw new Error("Jupiter has no price for this pair right now; nothing was traded");
  const amountIn = toRaw(usd / pp.usdPrice, pp.decimals);
  // the amount sent in is what the cap is about: priced again here, it must still fit
  if (units(amountIn, pp.decimals) * pp.usdPrice > caps.maxTradeUsd * 1.000001) throw new Error(`A Solana mainnet trade is capped at $${caps.maxTradeUsd}.`);
  const [held, lamports] = await Promise.all([jupiterDeps.balance(wallet, payMint), payMint === SOL_MINT ? Promise.resolve(null) : jupiterDeps.balance(wallet, SOL_MINT)]);
  const needSol = payMint === SOL_MINT ? amountIn + BigInt(reserve) : BigInt(reserve);
  const haveSol = payMint === SOL_MINT ? held : lamports!;
  if (payMint !== SOL_MINT && held < amountIn) throw new Error(`this Solana key holds ${num(units(held, pp.decimals))} USDC; the trade needs ${num(units(amountIn, pp.decimals))} USDC`);
  if (haveSol < needSol) throw new Error(`this Solana key holds ${sol(haveSol)} SOL; the trade needs ${payMint === SOL_MINT ? `${sol(amountIn)} SOL plus ` : ""}${sol(BigInt(reserve))} SOL kept for fees and token accounts`);
  const { b, compiled, cu, priorityLamports, opensAccounts } = await routeFor(c, { inputMint: payMint, outputMint: a.market, amount: amountIn, taker: wallet, slippageBps: slip, platformFeeBps: fee.bps, feeAccount: fee.account }, wallet);
  const tokens = units(b.outAmount, tp.decimals), least = units(b.otherAmountThreshold, tp.decimals);
  const routePx = usd / tokens;
  const ex = exitPrices(routePx, "long", 1, a.stopPct, a.targetPct);
  const payWord = payMint === SOL_MINT ? `${sol(amountIn)} SOL` : `${num(units(amountIn, pp.decimals))} USDC`;
  const sym = String(o.symbol ?? short(a.market));
  const sign = { venue: "solana", network: "mainnet", keyAddress: wallet, txBase64: compiled.txBase64, expiresAt, lastValidBlockHeight: compiled.lastValidBlockHeight };
  const summary = [
    `Solana MAINNET, real money: buy about ${num(tokens)} ${sym} with ${payWord} ($${num(usd)}).`,
    `Route: Jupiter through ${routeOf(b).hops.join(", ")}; price impact about ${(Math.abs(Number(b.priceImpactPct)) * 100).toFixed(2)}%.`,
    `Worst price: at least ${num(least)} ${sym}, or the swap does not happen (${slip / 100}% slippage allowed).`,
    feeLine(fee, priorityLamports),
    ...(opensAccounts ? ["The swap may open token accounts in your wallet; their rent stays in your wallet."] : []),
    ex.stop === null ? "Stop: none." : `Stop: sell if the price falls to about $${num(ex.stop)} per token.`,
    ex.target === null ? "Target: none." : `Target: sell if the price rises to about $${num(ex.target)} per token.`,
    SOL_EXITS_NOTICE,
    `Caps: $${caps.maxTradeUsd} a trade and $${caps.maxDailyUsd} a day on Solana mainnet; $${num(caps.spentTodayUsd)} used today.`,
    `Signed and paid by ${short(wallet)}. ${payMint === SOL_MINT ? "SOL" : "USDC"} goes in and ${sym} comes out to the same wallet; nothing is sent anywhere else.`,
  ];
  return {
    sign, summary,
    ctx: {
      kind: "jup_open", accountId: acct.id, wallet, tradeKey: acct.trade_key_id, market: a.market, usd, payMint, amountIn: amountIn.toString(), quoteOut: b.outAmount,
      minOut: b.otherAmountThreshold, decimals: tp.decimals, payDecimals: pp.decimals, payUsd: pp.usdPrice, slippage: slip, hops: routeOf(b).hops,
      blockhash: compiled.blockhash, lastValidBlockHeight: compiled.lastValidBlockHeight, cuLimit: compiled.cuLimit, cuPrice: compiled.cuPrice.toString(),
      simErr: cu.simErr, simUnits: cu.simUnits, platformFeeBps: fee.account ? fee.bps : 0,
    },
  };
}

async function prepareClose(row: any, open: any[], expiresAt: string): Promise<PluginPrepared | { done: string[] }> {
  const p0 = open[0], reason = String(row.order.reason ?? "closed early");
  const acct = await signerFor(p0.account_id);
  const wallet = String(acct.key_address), mint = String(p0.market), name = short(mint);
  const c = jupiterDeps.rpc();
  const [px, slip, fee, held] = await Promise.all([prices([SOL_MINT, mint], 3000), slippage(), platformFee(), jupiterDeps.balance(wallet, mint)]);
  const sp = px[SOL_MINT], tp = px[mint];
  if (!sp || !tp) throw new Error("Jupiter has no price for this token right now; try the close again shortly");
  const want = open.reduce((s, p) => s + toRaw(Number(p.size), tp.decimals), 0n);
  const raw = held < want ? held : want;
  if (raw === 0n) {
    // the user moved the tokens themselves; there is nothing left to sell and no exit price to record
    await q("update positions set closed_at = now() where id = any($1::uuid[]) and closed_at is null", [open.map((p) => p.id)]);
    return { done: [`closed ${name} (${reason}): the tokens are no longer in the wallet, so no sale was made`] };
  }
  const { b, compiled, cu, priorityLamports } = await routeFor(c, { inputMint: mint, outputMint: SOL_MINT, amount: raw, taker: wallet, slippageBps: slip, platformFeeBps: fee.bps, feeAccount: fee.account }, wallet);
  const sign = { venue: "solana", network: "mainnet", keyAddress: wallet, txBase64: compiled.txBase64, expiresAt, lastValidBlockHeight: compiled.lastValidBlockHeight };
  const summary = [
    `Solana MAINNET, real money: sell ${num(units(raw, tp.decimals))} of ${name} for about ${sol(BigInt(b.outAmount))} SOL ($${num(units(b.outAmount, 9) * sp.usdPrice)}).`,
    `Route: Jupiter through ${routeOf(b).hops.join(", ")}.`,
    `Worst price: at least ${sol(BigInt(b.otherAmountThreshold))} SOL, or the swap does not happen (${slip / 100}% slippage allowed).`,
    feeLine(fee, priorityLamports),
    ...(raw < want ? ["The wallet holds fewer tokens than the position; this sells what is there."] : []),
    `Signed and paid by ${short(wallet)}. ${name} goes in and SOL comes out to the same wallet; nothing is sent anywhere else.`,
  ];
  return {
    sign, summary,
    ctx: {
      kind: "jup_close", accountId: acct.id, wallet, market: mint, raw: raw.toString(), want: want.toString(), quoteOut: b.outAmount, slippage: slip, solUsd: sp.usdPrice,
      decimals: tp.decimals, positionIds: open.map((p) => p.id), blockhash: compiled.blockhash, lastValidBlockHeight: compiled.lastValidBlockHeight,
      cuLimit: compiled.cuLimit, cuPrice: compiled.cuPrice.toString(), simErr: cu.simErr,
    },
  };
}

function verify(p: PluginPrepared, body: PluginSubmit): void {
  const s = p.sign as any;
  if (typeof body?.signedTxBase64 !== "string" || body.signedTxBase64.length < 100 || body.signedTxBase64.length > 8000) throw new SubmitError("Send the signed transaction as signedTxBase64.");
  try { checkSignedV0(body.signedTxBase64, s.txBase64, s.keyAddress); } catch (e) { throw new SubmitError(`Refused: ${(e as Error).message}.`); }
}

/** Null when the blockhash is still good; the refusal otherwise. Nothing is sent with an expired quote. */
async function expired(c: Connection, lastValid: number): Promise<string | null> {
  const height = await c.getBlockHeight("confirmed");
  return height > lastValid ? "The quote expired before it was sent (its blockhash ran out). Approve again for a fresh quote; nothing was traded." : null;
}

async function submitOpen(row: any, p: PluginPrepared, body: PluginSubmit, onSend: () => void): Promise<ExecResult> {
  await assertMainnetOpen();
  const s = p.sign as any, x = p.ctx, a = row.order.action as Action;
  const acct = await signerFor(x.accountId);
  if (acct.key_address !== s.keyAddress) throw new Error("the key on this account changed since the swap was prepared");
  const c = jupiterDeps.rpc();
  const bytes = checkSignedV0(body.signedTxBase64!, s.txBase64, s.keyAddress);
  const request = { action: a, network: "mainnet", wallet: x.wallet, tradeKey: x.tradeKey, payMint: x.payMint, amountIn: x.amountIn, quoteOut: x.quoteOut, minOut: x.minOut, slippageBps: x.slippage, payUsd: x.payUsd, hops: x.hops, cuLimit: x.cuLimit, cuPrice: x.cuPrice };
  const reject = async (why: string) => {
    const order = await one<{ id: string }>(
      `insert into orders (strategy_id, account_id, mode, venue, market, side, size_usd, leverage, request, response, status)
       values ($1,$2,'live','solana',$3,'long',$4,1,$5,$6,'rejected') returning id`,
      [row.strategy_id ?? null, acct.id, x.market, x.usd, JSON.stringify(request), JSON.stringify({ error: why })],
    );
    return { ok: false, status: "rejected" as const, detail: why, orderId: order!.id };
  };
  const late = await expired(c, x.lastValidBlockHeight);
  if (late) return reject(late);
  await markKeyUsed(acct);
  onSend();
  let signature: string;
  try { signature = await relay(c, bytes, x.blockhash, x.lastValidBlockHeight); } catch (e) { return reject((e as Error).message); }
  const tx = await confirmedTx(c, signature);
  // the fill from the transaction; if the node cannot return it yet, Jupiter's quote at prepare time, marked so
  const f = tx ? fillFromTx(tx as any, x.wallet, x.payMint, x.market, BigInt(x.amountIn)) : { spentRaw: BigInt(x.amountIn), gotRaw: BigInt(x.quoteOut), feeLamports: 0 };
  const spentUsd = units(f.spentRaw, x.payDecimals) * x.payUsd;
  const tokens = units(f.gotRaw, x.decimals);
  if (!(tokens > 0)) return reject(`the swap confirmed (${signature}) but no ${short(x.market)} arrived in the wallet`);
  const px = spentUsd / tokens;
  const order = await one<{ id: string }>(
    `insert into orders (strategy_id, account_id, mode, venue, market, side, size_usd, leverage, request, response, status, fill_px, fill_sz)
     values ($1,$2,'live','solana',$3,'long',$4,1,$5,$6,'filled',$7,$8) returning id`,
    [row.strategy_id ?? null, acct.id, x.market, spentUsd, JSON.stringify(request),
      JSON.stringify({ signature, spentRaw: f.spentRaw.toString(), gotRaw: f.gotRaw.toString(), feeLamports: f.feeLamports, fillSource: tx ? "transaction balances" : "Jupiter quote at prepare (the node did not return the transaction)" }), px, tokens],
  );
  const { stop, target } = exitPrices(px, "long", 1, a.stopPct, a.targetPct);
  const pos = await one<{ id: string }>(
    `insert into positions (strategy_id, account_id, mode, venue, network, market, side, entry_px, size, stop_px, target_px, margin_usd)
     values ($1,$2,'live','solana','mainnet',$3,'long',$4,$5,$6,$7,$8) returning id`,
    [row.strategy_id ?? null, acct.id, x.market, px, tokens, stop, target, spentUsd],
  );
  return { ok: true, status: "filled", detail: `bought ${num(tokens)} of ${short(x.market)} for $${num(spentUsd)} at $${num(px)} each on Solana mainnet (${signature})`, orderId: order!.id, positionId: pos!.id };
}

async function submitClose(row: any, p: PluginPrepared, body: PluginSubmit, onSend: () => void): Promise<{ ok: boolean; notes: string[] }> {
  const s = p.sign as any, x = p.ctx, reason = String(row.order.reason ?? "closed early");
  const acct = await signerFor(x.accountId);
  if (acct.key_address !== s.keyAddress) throw new Error("the key on this account changed since the sale was prepared");
  const c = jupiterDeps.rpc(), name = short(x.market);
  const bytes = checkSignedV0(body.signedTxBase64!, s.txBase64, s.keyAddress);
  const late = await expired(c, x.lastValidBlockHeight);
  if (late) return { ok: false, notes: [`close ${name}: ${late}`] };
  await markKeyUsed(acct);
  onSend();
  let signature: string;
  try { signature = await relay(c, bytes, x.blockhash, x.lastValidBlockHeight); } catch (e) { return { ok: false, notes: [`close ${name} rejected: ${(e as Error).message}`] }; }
  const tx = await confirmedTx(c, signature);
  const raw = BigInt(x.raw), want = BigInt(x.want);
  const f = tx ? fillFromTx(tx as any, x.wallet, x.market, SOL_MINT, raw) : { spentRaw: raw, gotRaw: BigInt(x.quoteOut), feeLamports: 0 };
  const sold = units(f.spentRaw > 0n ? f.spentRaw : raw, x.decimals);
  const usd = units(f.gotRaw, 9) * x.solUsd;
  const px = sold > 0 ? usd / sold : 0;
  const open = await q<any>("select * from positions where id = any($1::uuid[]) and closed_at is null order by opened_at", [x.positionIds]);
  await q(
    `insert into orders (strategy_id, account_id, mode, venue, market, side, size_usd, leverage, request, response, status, fill_px, fill_sz)
     values ($1,$2,'live','solana',$3,'sell',$4,1,$5,$6,'filled',$7,$8)`,
    [row.strategy_id ?? null, acct.id, x.market, usd, JSON.stringify({ close: x.positionIds, reason, network: "mainnet", wallet: x.wallet, rawIn: x.raw, quoteOut: x.quoteOut, slippageBps: x.slippage, solUsd: x.solUsd, solUsdSource: "Jupiter Price v3" }),
      JSON.stringify({ signature, soldRaw: f.spentRaw.toString(), receivedLamports: f.gotRaw.toString(), feeLamports: f.feeLamports, fillSource: tx ? "transaction balances" : "Jupiter quote at prepare (the node did not return the transaction)" }), px, sold],
  );
  // every position gets the same price; when the wallet held less than the positions, each is cut in proportion
  const share = want > 0n ? Number(raw) / Number(want) : 1;
  const notes: string[] = [];
  for (const pos of open) {
    const size = Number(pos.size) * (raw < want ? share : 1);
    const pnl = pnlUsd("long", Number(pos.entry_px), px, size);
    await q("update positions set closed_at = now(), exit_px = $2, pnl_usd = $3, size = $4 where id = $1", [pos.id, px, pnl, size]);
    notes.push(`closed ${name} (${reason}) at $${num(px)}, ${pnl >= 0 ? "+" : "-"}$${Math.abs(pnl).toFixed(2)} (${signature})`);
  }
  return { ok: true, notes };
}

export const jupiter: VenuePlugin = {
  name: "jupiter",
  venue: "solana",
  match: (t) => t.venue === "solana" && t.network === "mainnet",
  resolveOpen,
  closeMeta: async () => ({ venueName: "Solana mainnet", network: "mainnet", maxSlippageBps: await slippage(), quoteSource: "Jupiter Price v3" }),
  livePrice,
  mark,
  executePractice,
  closePosition,
  prepareOpen,
  prepareClose,
  verify,
  submitOpen,
  submitClose,
};
