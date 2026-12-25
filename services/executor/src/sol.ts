// Solana spot on devnet.
// - Practice: simulated fills against the real devnet pool quote (this file).
// - Live: a registered Solana key swaps straight from its own wallet through the pool. The server builds
//   the unsigned swap, the user's device signs it, the server relays it (sign.ts; docs/VAULT.md V2).
// The older mandate vault path, where tome held a trading key the on-chain program limited, is no longer
// reachable: tome holds no key. The program and packages/sol are untouched, and a vault's owner can still
// withdraw with their own wallet (services/api/src/sol.ts).
//
// Prices: a position's entry and exit are stored in USD per token, like every other position, so P&L
// adds up across venues. They are computed from the SOL actually moved on chain times the SOL price
// (Hyperliquid's SOL mark); the SOL amounts and that SOL price are kept on the order row.
import { pluginFor } from "./venues.ts";
import { PublicKey } from "@solana/web3.js";
import { one, q, config } from "@tome/db";
import { market } from "@tome/signals";
import { MandateClient, cpOut, minOut, type PoolQuote } from "@tome/sol";
import type { ExecInput, ExecResult } from "./execute.ts";
import { exitPrices, lamportsForUsd, pnlUsd, tokenUsdFromFill, usdOf } from "./sizing.ts";
import { guardOpenOrKill } from "./guard.ts";
import { NEEDS_DEVICE, keyState, liveAccount, noKeyMessage } from "./live-account.ts";
import { chargeOpen, closePracticePosition, inTx, practiceFeeUsd } from "./practice-cash.ts";

let client: MandateClient | null = null;
export const solClient = () => (client ??= new MandateClient());

/**
 * This file is the Solana DEVNET path (testamm pool, mandate vault). Since Live = mainnet (owner 2026-12-25) new
 * Solana trades go to mainnet through Jupiter (venues/jupiter.ts, config sol.network); this path is taken only when
 * a trade names "devnet", which keeps older devnet positions closable and marked. Its RPC must not be a mainnet one.
 */
export async function assertDevnet(): Promise<"devnet"> {
  if (/mainnet/i.test(process.env.TOME_SOL_RPC ?? "")) throw new Error("the Solana devnet path refuses a mainnet RPC (TOME_SOL_RPC)");
  return "devnet";
}

export async function solUsd(): Promise<number> {
  const c = await market.perp("SOL");
  return c.mid ?? c.mark;
}

/**
 * The account live Solana trades go through: a registered signer that is switched on. Never the practice
 * row. Throws the refusal the user reads when there is nothing to trade with.
 */
export async function solLiveAccount(userId: string): Promise<any> {
  const acct = await liveAccount(userId, "solana", "devnet");
  if (!acct || keyState(acct) !== "on") throw new Error(noKeyMessage("solana"));
  return acct;
}

/** The user's confirmed vault from before V2, or null. Only the owner's own withdraw and limit transactions use it now. */
export async function solAccount(userId: string) {
  return one<any>(
    "select * from accounts where user_id = $1 and venue = 'solana' and network = 'devnet' and mandate is not null and mandate_opened_at is not null order by mandate_opened_at desc limit 1",
    [userId],
  );
}

export const solAmount = (lamports: bigint) => (Number(lamports) / 1e9).toFixed(4);
const sol = solAmount;

export async function poolFor(mint: PublicKey): Promise<PoolQuote> {
  const p = await solClient().pool(mint);
  if (!p) throw new Error(`no pool for ${mint.toBase58()} on devnet, so it cannot be traded yet`);
  return p;
}

/** What selling `raw` tokens returns right now, in USD per token (the pool's quote at that size). */
export async function sellQuoteUsd(mint: PublicKey, raw: bigint): Promise<{ usd: number; lamports: bigint; pool: PoolQuote; solUsd: number }> {
  const [pool, su] = await Promise.all([poolFor(mint), solUsd()]);
  const lamports = cpOut(pool.reserveBase, pool.reserveQuote, raw);
  const tokens = Number(raw) / 10 ** pool.decimals;
  return { usd: tokens > 0 ? (Number(lamports) / 1e9 / tokens) * su : 0, lamports, pool, solUsd: su };
}

export const rawOf = (tokens: number, decimals: number) => BigInt(Math.floor(tokens * 10 ** decimals));

/** The price the engine checks a Solana position's stop and target against: USD per token if sold now. */
export async function solMark(p: { market: string; size: string | number }): Promise<number> {
  const mint = new PublicKey(p.market);
  const pool = await poolFor(mint);
  return (await sellQuoteUsd(mint, rawOf(Number(p.size), pool.decimals))).usd;
}

export async function solPracticeAccount(userId: string): Promise<string> {
  const row = await one<{ id: string }>(
    `insert into accounts (user_id, venue, network, address) values ($1,'solana','devnet','practice')
     on conflict (user_id, venue, network, address) do update set address = excluded.address returning id`,
    [userId],
  );
  return row!.id;
}

export async function executeSol(x: ExecInput): Promise<ExecResult> {
  const a = x.action;
  await assertDevnet();
  if (a.kind === "sell" || a.kind === "close") return closeSolForStrategy(x, a.market, a.label);
  if (a.side === "short") return { ok: false, status: "rejected", detail: "Solana is spot only: tome can buy and sell tokens there, not short them" };
  let mint: PublicKey;
  try { mint = new PublicKey(a.market); } catch { return { ok: false, status: "rejected", detail: `${a.market} is not a Solana token address` }; }

  const usd = usdOf(a, x.limits);
  // strategy budget, daily loss and expiry, then the user's account limits (guard.ts); spot has no leverage
  const estFee = x.mode === "practice" ? await practiceFeeUsd("sol_devnet", usd) : 0;
  await guardOpenOrKill({ strategyId: x.strategyId, userId: x.userId, mode: x.mode as "practice" | "live", limits: x.limits, usd, leverage: 1, feeUsd: estFee });
  const [su, pool] = await Promise.all([solUsd(), poolFor(mint)]);
  const lamports = lamportsForUsd(usd, su);
  const quote = cpOut(pool.reserveQuote, pool.reserveBase, lamports);
  if (quote <= 0n) throw new Error("the pool quotes nothing for this size");

  if (x.mode === "practice") {
    const slip = await config<number>("sol.practice_slippage_bps");
    const got = minOut(quote, slip);
    const f = tokenUsdFromFill(lamports, got, pool.decimals, su);
    const { stop, target } = exitPrices(f.usd, "long", 1, a.stopPct, a.targetPct);
    const accountId = await solPracticeAccount(x.userId);
    x.onSend?.();
    const { order, pos } = await inTx(async (c) => {
      const order = (await c.query<{ id: string }>(
        `insert into orders (strategy_id, account_id, mode, venue, market, side, size_usd, leverage, request, status, fill_px, fill_sz)
         values ($1,$2,'practice','solana',$3,'long',$4,1,$5,'practice',$6,$7) returning id`,
        [x.strategyId ?? null, accountId, a.market, usd, JSON.stringify({ action: a, lamportsIn: lamports.toString(), solUsd: su, solUsdSource: `Hyperliquid SOL mark (${market.network})`, priceSource: "devnet pool quote", solPerToken: f.solPerToken, feeUsd: estFee }), f.usd, f.tokens],
      )).rows[0]!;
      const pos = (await c.query<{ id: string }>(
        `insert into positions (strategy_id, account_id, mode, venue, network, market, side, entry_px, size, stop_px, target_px, margin_usd, cost_usd)
         values ($1,$2,'practice','solana','devnet',$3,'long',$4,$5,$6,$7,$8,$8) returning id`,
        [x.strategyId ?? null, accountId, a.market, f.usd, f.tokens, stop, target, usd],
      )).rows[0]!;
      await chargeOpen(c, { userId: x.userId, costUsd: usd, feeUsd: estFee, positionId: pos.id, orderId: order.id });
      return { order, pos };
    });
    return { ok: true, status: "practice", detail: `practice buy ${f.tokens} tokens for ${sol(lamports)} SOL ($${usd}) at $${f.usd.toPrecision(6)} each`, orderId: order.id, positionId: pos.id };
  }

  // live: the server cannot sign. request.ts prepares the swap and the device signs it.
  return { ok: false, status: "rejected", detail: `a live swap is signed on your device: ${NEEDS_DEVICE}` };
}

/** A sell or close action: sell what the strategy holds of that token. */
async function closeSolForStrategy(x: { strategyId?: string; userId: string }, mintStr: string, reason: string): Promise<ExecResult> {
  if (!x.strategyId) return { ok: false, status: "rejected", detail: "nothing to close: this trade does not belong to a strategy" };
  const open = await q<any>(
    "select p.* from positions p where p.strategy_id = $1 and p.closed_at is null and p.venue = 'solana' and p.market = $2",
    [x.strategyId, mintStr],
  );
  const notes: string[] = [];
  for (const p of open) notes.push(await closeSolPosition(p, reason));
  return { ok: true, status: open.some((p) => p.mode === "live") ? "filled" : "practice", detail: notes.join("; ") || "nothing open in that token" };
}

export async function closeSolPosition(p: any, reason: string): Promise<string> {
  await assertDevnet();
  const mint = new PublicKey(p.market);
  const size = Number(p.size), entry = Number(p.entry_px);
  const short = `${p.market.slice(0, 4)}...${p.market.slice(-4)}`;
  if (p.mode === "practice") {
    const pool = await poolFor(mint);
    const slip = await config<number>("sol.practice_slippage_bps");
    const qd = await sellQuoteUsd(mint, rawOf(size, pool.decimals));
    const px = qd.usd * (1 - slip / 10_000);
    const pnl = pnlUsd("long", entry, px, size);
    await closePracticePosition(p, px, pnl, { feeUsd: await practiceFeeUsd("sol_devnet", px * size) });
    return `closed ${short} (${reason}) at $${px.toPrecision(6)}, ${pnl >= 0 ? "+" : ""}$${pnl.toFixed(2)}`;
  }
  // live: only the user's device can sign the sale
  return `close ${short} not possible: ${NEEDS_DEVICE}`;
}

/** The current price for any open position, by venue (the engine's stop and target watcher uses it). */
export async function markFor(p: { venue: string; market: string; size: string | number; network?: string | null }): Promise<number> {
  const plugin = pluginFor({ venue: p.venue, network: p.network ?? null, market: p.market });
  if (plugin) return plugin.mark(p);
  if (p.venue === "solana") return solMark(p);
  return (await market.perp(p.market)).mark;
}
