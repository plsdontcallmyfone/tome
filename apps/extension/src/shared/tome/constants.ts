// Product name and units (owner chose Cadre / CADRE, 2026-10-18): change them here only.
export const APP_NAME = 'Cadre Wallet';
/** Token ticker, shown next to amounts. */
export const TOKEN_SYMBOL = 'CADRE';
export const CHAIN_NAME = 'Agent chain';

export const SOL_DECIMALS = 9;
export const SPL_DECIMALS = 6;
export const NATIVE_DECIMALS = 9;
/** 1 SPL base unit = 1000 chain base units (SPEC 1). */
export const SPL_TO_NATIVE = 1000n;

export const MESSAGE_NAMESPACE = 'pearl-sol:message:v1';

export function formatUnits(v: bigint | string, decimals: number, maxFrac = 4): string {
  const x = typeof v === 'string' ? BigInt(v) : v;
  const neg = x < 0n;
  const a = neg ? -x : x;
  const base = 10n ** BigInt(decimals);
  const whole = a / base;
  let frac = (a % base).toString().padStart(decimals, '0').slice(0, maxFrac);
  frac = frac.replace(/0+$/, '');
  const w = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}${w}${frac ? '.' + frac : ''}`;
}

/** Fixed decimals (for balances that update; avoids width jitter). */
export function formatFixed(v: bigint | string, decimals: number, places = 4): string {
  const x = typeof v === 'string' ? BigInt(v) : v;
  const base = 10n ** BigInt(decimals);
  const whole = x / base;
  const frac = (x % base).toString().padStart(decimals, '0').slice(0, places);
  const w = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return places > 0 ? `${w}.${frac}` : w;
}

/** US dollars, e.g. "$1,234.56"; small amounts keep three significant digits ("$0.000123"). */
export function formatUsd(usd: number): string {
  const tiny = usd > 0 && usd < 0.01;
  return usd.toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    ...(tiny
      ? { maximumSignificantDigits: 3 }
      : { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
  });
}

/** USD value of `v` base units at `usdPerWhole`. */
export const toUsd = (v: bigint, decimals: number, usdPerWhole: number) =>
  (Number(v) / 10 ** decimals) * usdPerWhole;

export function parseUnits(s: string, decimals: number): bigint {
  const t = s.trim().replace(/,/g, '');
  if (!/^\d*(\.\d*)?$/.test(t) || t === '' || t === '.') throw new Error('enter a number');
  const [w, f = ''] = t.split('.');
  if (f.length > decimals) throw new Error(`at most ${decimals} decimal places`);
  return (
    BigInt(w || '0') * 10n ** BigInt(decimals) +
    BigInt((f + '0'.repeat(decimals)).slice(0, decimals) || '0')
  );
}

/** A long URI or text for one info row: start and end kept, the middle elided. */
export const clip = (s: string, max = 30) =>
  s.length <= max ? s : `${s.slice(0, max - 12)}...${s.slice(-9)}`;

export const short = (s: string, n = 4) =>
  s.length > 2 * n + 3 ? `${s.slice(0, n)}...${s.slice(-n)}` : s;

/** `blob:<64 hex>`: content in the agent chain's blob store (docs/RPC.md "Blobs"). */
export const BLOB_URI = /^blob:[0-9a-fA-F]{64}$/;

/** Display form of a data / result URI: blob store URIs shortened, with the full URI kept. */
export function uriView(u: string): { value: string; full?: string; blob: boolean } {
  if (!u) return { value: 'none', blob: false };
  if (BLOB_URI.test(u))
    return { value: `blob ${short(u.slice(5), 6)} (chain blob store)`, full: u, blob: true };
  if (u.startsWith('blob:')) return { value: `${u} (malformed blob URI)`, full: u, blob: false };
  return { value: u, blob: false };
}
