// What the user's live wallets hold, read from the venues (read only, nothing is sent). Every trade is live (owner
// 2026-12-26), so this is the user's money: the header pill, the portfolio, the account block the chat reads, the
// "cash after" on a trade card and the funds check all come from here.
//
// One entry per wallet whose signer is switched on, on a mainnet: Hyperliquid perps account value and spot USDC,
// Solana SOL and USDC, EVM ETH and USDC on each network a key is on for. SOL and ETH are priced at the Hyperliquid
// mid. `spendableUsd` is what a new trade there can use: Hyperliquid `withdrawable` (clearinghouseState), Solana
// USDC, EVM USDC on that chain. A read that fails says so (error) and has no figure; a total exists only when every
// read and price did, so nothing ever shows a partial sum as a balance.
import { q } from "@tome/db";
import { InfoClient } from "@tome/hl";
import { market } from "@tome/signals";
import { venueName, type ModeVenue } from "./default-mode.ts";
import { SOL_NATIVE_MINT, SOL_USDC_MINT } from "./plugins.ts";
import { jupiterDeps } from "./venues/jupiter.ts";
import { evmBalances } from "./venues/uniswap.ts";

export interface BalanceLine { label: string; amount: number; unit: "USD" | "USDC" | "SOL" | "ETH"; usd: number | null }
export interface LiveBalance {
  venue: ModeVenue; network: string; name: string; address: string; lines: BalanceLine[]; usd: number | null;
  /** what a new trade on this wallet can spend: Hyperliquid withdrawable, Solana USDC, EVM USDC; null when unread */
  spendableUsd: number | null;
  error: string | null;
}
export interface Spendable { venue: ModeVenue; network: string; name: string; usd: number | null }

const READ_TIMEOUT_MS = 6000;
const within = <T>(p: Promise<T>) => Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error("timed out")), READ_TIMEOUT_MS))]);
const fin = (v: unknown) => (v !== null && v !== undefined && Number.isFinite(Number(v)) ? Number(v) : null);

/** The Hyperliquid mid of a coin, or null when it cannot be read. */
async function mid(coin: string): Promise<number | null> {
  try { const c = await within(market.perp(coin)); return fin(c.mid ?? c.mark); } catch { return null; }
}

/** Mainnet accounts whose signer is switched on: the wallets a live trade could use. */
async function liveWallets(userId: string): Promise<{ venue: ModeVenue; network: string; address: string }[]> {
  return q<{ venue: ModeVenue; network: string; address: string }>(
    `select distinct a.venue, a.network, a.address from accounts a join trade_keys k on k.id = a.trade_key_id
      where a.user_id = $1 and k.enabled and k.removed_at is null
        and a.network in ('mainnet', 'arbitrum', 'base', 'ethereum') and a.venue in ('hyperliquid', 'solana', 'evm')
      order by a.venue, a.network, a.address`,
    [userId],
  );
}

async function readOne(w: { venue: ModeVenue; network: string; address: string }, px: { SOL: () => Promise<number | null>; ETH: () => Promise<number | null> }): Promise<LiveBalance> {
  const base = { venue: w.venue, network: w.network, name: venueName(w.venue, w.network), address: w.address };
  try {
    let lines: BalanceLine[];
    let spendableUsd: number | null;
    if (w.venue === "hyperliquid") {
      const info = InfoClient.forNetwork("mainnet");
      const [perp, spot] = await within(Promise.all([info.clearinghouseState(w.address), info.spotClearinghouseState(w.address)]));
      const value = fin(perp?.marginSummary?.accountValue);
      const usdc = fin((spot?.balances ?? []).find((b: any) => b.coin === "USDC")?.total ?? 0);
      if (value === null || usdc === null) throw new Error("unreadable answer");
      lines = [{ label: "Perps account", amount: value, unit: "USD", usd: value }, { label: "Spot USDC", amount: usdc, unit: "USDC", usd: usdc }];
      spendableUsd = fin(perp?.withdrawable);
    } else if (w.venue === "solana") {
      const [lamports, usdcRaw] = await within(Promise.all([jupiterDeps.balance(w.address, SOL_NATIVE_MINT), jupiterDeps.balance(w.address, SOL_USDC_MINT)]));
      const sol = Number(lamports) / 1e9, usdc = Number(usdcRaw) / 1e6, p = await px.SOL();
      lines = [{ label: "SOL", amount: sol, unit: "SOL", usd: p === null ? null : sol * p }, { label: "USDC", amount: usdc, unit: "USDC", usd: usdc }];
      spendableUsd = usdc;
    } else {
      const b = await within(evmBalances(w.network, w.address));
      const p = await px.ETH();
      lines = [{ label: "ETH", amount: b.eth, unit: "ETH", usd: p === null ? null : b.eth * p }, { label: "USDC", amount: b.usdc, unit: "USDC", usd: b.usdc }];
      spendableUsd = b.usdc;
    }
    const usd = lines.every((l) => l.usd !== null) ? lines.reduce((s, l) => s + l.usd!, 0) : null;
    return { ...base, lines, usd, spendableUsd, error: usd === null ? "No price for part of this wallet right now." : null };
  } catch {
    return { ...base, lines: [], usd: null, spendableUsd: null, error: `${base.name} could not be read right now.` };
  }
}

async function readAll(userId: string): Promise<LiveBalance[]> {
  const wallets = await liveWallets(userId);
  if (wallets.length === 0) return [];
  // one price read per coin for the whole answer
  const once = (coin: string) => { let p: Promise<number | null> | null = null; return () => (p ??= mid(coin)); };
  const px = { SOL: once("SOL"), ETH: once("ETH") };
  return Promise.all(wallets.map((w) => readOne(w, px)));
}

// a page, its header and the chat ask together: one read per user every few seconds is enough
const CACHE_MS = 8000;
const cache = new Map<string, { at: number; v: Promise<LiveBalance[]> }>();

/** What the user's live wallets hold, one entry per wallet. `fresh` skips the few-second cache. */
export async function liveBalances(userId: string, o: { fresh?: boolean } = {}): Promise<LiveBalance[]> {
  const hit = cache.get(userId);
  if (!o.fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.v;
  const v = readAll(userId);
  cache.set(userId, { at: Date.now(), v });
  v.catch(() => cache.delete(userId));
  return v;
}

/** The sum of every wallet, or null when any wallet could not be read or priced (and with no wallet at all). */
export const totalOf = (balances: LiveBalance[]): number | null =>
  balances.length > 0 && balances.every((b) => b.usd !== null) ? balances.reduce((s, b) => s + b.usd!, 0) : null;

/** What a new trade can spend per venue and network, from the balances. */
export function spendableOf(balances: LiveBalance[]): Spendable[] {
  const out = new Map<string, Spendable>();
  for (const b of balances) {
    const k = `${b.venue}:${b.network}`;
    const cur = out.get(k);
    if (!cur) out.set(k, { venue: b.venue, network: b.network, name: b.name, usd: b.spendableUsd });
    else cur.usd = cur.usd === null || b.spendableUsd === null ? null : cur.usd + b.spendableUsd;
  }
  return [...out.values()];
}

/** What the user can spend on one venue and network right now: { name, usd }, usd null when unknown or no wallet there. */
export async function spendableFor(userId: string, venue: string, network: string): Promise<{ name: string; usd: number | null }> {
  const name = venueName(venue, network);
  try {
    const hit = spendableOf(await liveBalances(userId)).find((s) => s.venue === venue && s.network === network);
    return { name, usd: hit?.usd ?? null };
  } catch { return { name, usd: null }; }
}
