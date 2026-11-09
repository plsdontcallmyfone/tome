// USD prices for the balances: SOL/USD from public exchange price APIs, CADRE/USD as
// CADRE's pump.fun / PumpSwap price in SOL (the network's Cadre API sell quote) times SOL/USD.
// Either figure is null when its source is unreachable; the UI then shows token amounts.
import { SOL_DECIMALS, SPL_DECIMALS } from '@shared/cadre/constants';
import type { Prices } from '@shared/cadre/types';

import { sellQuote } from './cadre';

// SOL/USD sources, tried in order (keyless public endpoints; CoinGecko's free tier rate-limits)
const SOL_USD_SOURCES: [string, (j: any) => unknown][] = [
  ['https://api.coinbase.com/v2/prices/SOL-USD/spot', j => j?.data?.amount],
  ['https://api.kraken.com/0/public/Ticker?pair=SOLUSD', j => j?.result?.SOLUSD?.c?.[0]],
  [
    'https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd',
    j => j?.solana?.usd,
  ],
];
// quote 10,000 CADRE: big enough that lamport rounding is noise, small enough to barely move the curve
const QUOTE_TOKENS = 10_000;
const TTL_MS = 60_000;

let cache: { at: number; key: string; prices: Prices } | null = null;

async function solUsd(): Promise<number | null> {
  for (const [url, pick] of SOL_USD_SOURCES) {
    try {
      const r = await fetch(url, { headers: { accept: 'application/json' } });
      if (!r.ok) continue;
      const v = Number(pick(await r.json()));
      if (Number.isFinite(v) && v > 0) return v;
    } catch {
      // next source
    }
  }
  return null;
}

async function cadreSol(): Promise<number | null> {
  const q = await sellQuote(BigInt(QUOTE_TOKENS) * 10n ** BigInt(SPL_DECIMALS));
  if (q.cappedAtRealReserve) return null;
  return Number(q.solOutLamports) / 10 ** SOL_DECIMALS / QUOTE_TOKENS;
}

/** Cached for a minute per network (`key`). */
export async function prices(key: string): Promise<Prices> {
  if (cache && cache.key === key && Date.now() - cache.at < TTL_MS) return cache.prices;
  const [sol, cadre] = await Promise.all([
    solUsd().catch(() => null),
    cadreSol().catch(() => null),
  ]);
  const p = { solUsd: sol, cadreUsd: sol !== null && cadre !== null ? cadre * sol : null };
  if (sol !== null) cache = { at: Date.now(), key, prices: p };
  return p;
}
