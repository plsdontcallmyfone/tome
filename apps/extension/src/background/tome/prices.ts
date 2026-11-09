// USD price for the SOL balance from public exchange price APIs. Null when every source is
// unreachable; the UI then shows the SOL amount only.
import type { Prices } from '@shared/tome/types';

// SOL/USD sources, tried in order (keyless public endpoints; CoinGecko's free tier rate-limits)
const SOL_USD_SOURCES: [string, (j: any) => unknown][] = [
  ['https://api.coinbase.com/v2/prices/SOL-USD/spot', j => j?.data?.amount],
  ['https://api.kraken.com/0/public/Ticker?pair=SOLUSD', j => j?.result?.SOLUSD?.c?.[0]],
  [
    'https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd',
    j => j?.solana?.usd,
  ],
];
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

/** Cached for a minute per network (`key`). */
export async function prices(key: string): Promise<Prices> {
  if (cache && cache.key === key && Date.now() - cache.at < TTL_MS) return cache.prices;
  const sol = await solUsd().catch(() => null);
  const p = { solUsd: sol };
  if (sol !== null) cache = { at: Date.now(), key, prices: p };
  return p;
}
