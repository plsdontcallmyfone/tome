// Live by default (owner 2026-12-25). GET /api/trade-mode tells the web app and the extension which money a page
// opens on and what the user's real wallets hold, so the portfolio and the header can show real figures:
//   { mode, reason, venues: { hyperliquid, solana, evm }, balances: LiveBalance[], totalUsd }
// The rule itself lives in @tome/executor default-mode.ts. Balances are read from the venues (read only, nothing
// is sent): Hyperliquid perps account value and spot USDC, Solana SOL and USDC, EVM ETH and USDC on each network
// a key is on for. SOL and ETH are priced at the Hyperliquid mid. A read that fails says so (error) and has no
// figure; the total exists only when every read and price did, so the header never shows a partial sum as a balance.
import type http from "node:http";
import { q } from "@tome/db";
import { InfoClient } from "@tome/hl";
import { market } from "@tome/signals";
import { SOL_NATIVE_MINT, SOL_USDC_MINT, defaultModes, evmBalances, jupiterDeps, venueName, type ModeChoice, type ModeVenue, type TradeMode } from "@tome/executor";

export interface BalanceLine { label: string; amount: number; unit: "USD" | "USDC" | "SOL" | "ETH"; usd: number | null }
export interface LiveBalance { venue: ModeVenue; network: string; name: string; address: string; lines: BalanceLine[]; usd: number | null; error: string | null }
export interface TradeModeView { mode: TradeMode; reason: string | null; venues: Record<ModeVenue, ModeChoice>; balances: LiveBalance[]; totalUsd: number | null; at: string }

const READ_TIMEOUT_MS = 6000;
const within = <T>(p: Promise<T>) => Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error("timed out")), READ_TIMEOUT_MS))]);
const fin = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : null);

/** The Hyperliquid mid of a coin, or null when it cannot be read. */
async function mid(coin: string): Promise<number | null> {
  try { const c = await within(market.perp(coin)); return fin(c.mid ?? c.mark); } catch { return null; }
}

/** Mainnet accounts whose signer is switched on: the wallets a live trade could use. */
async function liveWallets(userId: string): Promise<{ venue: ModeVenue; network: string; address: string }[]> {
  const rows = await q<{ venue: ModeVenue; network: string; address: string }>(
    `select distinct a.venue, a.network, a.address from accounts a join trade_keys k on k.id = a.trade_key_id
      where a.user_id = $1 and a.address <> 'practice' and k.enabled and k.removed_at is null
        and a.network in ('mainnet', 'arbitrum', 'base', 'ethereum') and a.venue in ('hyperliquid', 'solana', 'evm')
      order by a.venue, a.network, a.address`,
    [userId],
  );
  return rows;
}

async function readOne(w: { venue: ModeVenue; network: string; address: string }, px: { SOL: () => Promise<number | null>; ETH: () => Promise<number | null> }): Promise<LiveBalance> {
  const base = { venue: w.venue, network: w.network, name: venueName(w.venue, w.network), address: w.address };
  try {
    let lines: BalanceLine[];
    if (w.venue === "hyperliquid") {
      const info = InfoClient.forNetwork("mainnet");
      const [perp, spot] = await within(Promise.all([info.clearinghouseState(w.address), info.spotClearinghouseState(w.address)]));
      const value = fin(perp?.marginSummary?.accountValue);
      const usdc = fin((spot?.balances ?? []).find((b: any) => b.coin === "USDC")?.total ?? 0);
      if (value === null || usdc === null) throw new Error("unreadable answer");
      lines = [{ label: "Perps account", amount: value, unit: "USD", usd: value }, { label: "Spot USDC", amount: usdc, unit: "USDC", usd: usdc }];
    } else if (w.venue === "solana") {
      const [lamports, usdcRaw] = await within(Promise.all([jupiterDeps.balance(w.address, SOL_NATIVE_MINT), jupiterDeps.balance(w.address, SOL_USDC_MINT)]));
      const sol = Number(lamports) / 1e9, usdc = Number(usdcRaw) / 1e6, p = await px.SOL();
      lines = [{ label: "SOL", amount: sol, unit: "SOL", usd: p === null ? null : sol * p }, { label: "USDC", amount: usdc, unit: "USDC", usd: usdc }];
    } else {
      const b = await within(evmBalances(w.network, w.address));
      const p = await px.ETH();
      lines = [{ label: "ETH", amount: b.eth, unit: "ETH", usd: p === null ? null : b.eth * p }, { label: "USDC", amount: b.usdc, unit: "USDC", usd: b.usdc }];
    }
    const usd = lines.every((l) => l.usd !== null) ? lines.reduce((s, l) => s + l.usd!, 0) : null;
    return { ...base, lines, usd, error: usd === null ? "No price for part of this wallet right now." : null };
  } catch {
    return { ...base, lines: [], usd: null, error: `${base.name} could not be read right now.` };
  }
}

/** What the user's live wallets hold, one entry per wallet. */
export async function liveBalances(userId: string): Promise<LiveBalance[]> {
  const wallets = await liveWallets(userId);
  if (wallets.length === 0) return [];
  // one price read per coin for the whole answer
  const once = (coin: string) => { let p: Promise<number | null> | null = null; return () => (p ??= mid(coin)); };
  const px = { SOL: once("SOL"), ETH: once("ETH") };
  return Promise.all(wallets.map((w) => readOne(w, px)));
}

// a page and its header ask together: one read per user every few seconds is enough
const CACHE_MS = 8000;
const cache = new Map<string, { at: number; v: Promise<TradeModeView> }>();

export async function tradeMode(userId: string, fresh = false): Promise<TradeModeView> {
  const hit = cache.get(userId);
  if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.v;
  const v = (async () => {
    const [d, balances] = await Promise.all([defaultModes(userId), liveBalances(userId)]);
    const totalUsd = balances.length > 0 && balances.every((b) => b.usd !== null) ? balances.reduce((s, b) => s + b.usd!, 0) : null;
    return { ...d, balances, totalUsd, at: new Date().toISOString() };
  })();
  cache.set(userId, { at: Date.now(), v });
  v.catch(() => cache.delete(userId));
  return v;
}

type Json = (res: http.ServerResponse, code: number, body: unknown) => void;
type Handler = (req: http.IncomingMessage, res: http.ServerResponse, c: { userId: string }, m: RegExpMatchArray) => Promise<void>;

export function tradeModeRoutes(json: Json): [string, RegExp, Handler][] {
  return [
    ["GET", /^\/api\/trade-mode$/, async (req, res, c) => {
      const fresh = new URL(req.url ?? "/", "http://x").searchParams.get("fresh") === "1";
      json(res, 200, await tradeMode(c.userId, fresh));
    }],
  ];
}
