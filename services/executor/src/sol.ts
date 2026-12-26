// Solana spot on devnet (older keys only; new Solana trades go to mainnet through Jupiter).
// A registered Solana key swaps straight from its own wallet through the pool. The server builds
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
import { one } from "@tome/db";
import { market } from "@tome/signals";
import { MandateClient, cpOut, type PoolQuote } from "@tome/sol";
import { keyState, liveAccount, noKeyMessage } from "./live-account.ts";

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
 * The account live Solana trades go through: a registered signer that is switched on. Throws the refusal the user reads when there is nothing to trade with.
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

/** The current price for any open position, by venue (the engine's stop and target watcher uses it). */
export async function markFor(p: { venue: string; market: string; size: string | number; network?: string | null }): Promise<number> {
  const plugin = pluginFor({ venue: p.venue, network: p.network ?? null, market: p.market });
  if (plugin) return plugin.mark(p);
  if (p.venue === "solana") return solMark(p);
  return (await market.perp(p.market)).mark;
}
