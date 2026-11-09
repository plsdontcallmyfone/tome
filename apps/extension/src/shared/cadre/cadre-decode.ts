// Decoders for the Solana transactions the Cadre site (~/cadre-web) gets from cadre-api
// (~/pearl-sol/services/cadre-api) and asks the wallet to sign: pump.fun / PumpSwap buys
// of the token, the buyback crank (storefront and reserve), the reserve's fund_mining and
// the x402 payment for a prepaid AI top-up. Matched by program id and Anchor discriminator
// (sha256("global:<name>")[0..8], the same bytes as the IDLs in ~/pearl-sol); anything
// else falls through to the generic view in summary.ts.
//
// Also the "cadre-auth-v1" / "cadre-auth-v2" request messages the AI gateway verifies (SPEC 5.4).
import { SOL_DECIMALS, SPL_DECIMALS, TOKEN_SYMBOL, formatUnits, short } from './constants';
import { disc } from './solana/programs';

/** pump.fun bonding curve program (the real id; localnet loads it from ~/pearl-sol/fixtures/pump). */
export const PUMP_PROGRAM = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
/** PumpSwap AMM program (graduated pools). */
export const PUMP_AMM_PROGRAM = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';

interface DecodedRow {
  label: string;
  value: string;
  full?: string;
}
interface DecodedIx {
  title: string;
  headline: string;
  rows: DecodedRow[];
  warnings: string[];
}

const u64At = (d: Uint8Array, o: number) =>
  new DataView(d.buffer, d.byteOffset, d.byteLength).getBigUint64(o, true);
const has = (d: Uint8Array, name: string) => {
  const p = disc(name);
  return d.length >= 24 && p.every((x, i) => d[i] === x);
};
const sol = (v: bigint) => `${formatUnits(v, SOL_DECIMALS, 9)} native coin`;
const tok = (v: bigint, decimals: number) =>
  `${formatUnits(v, decimals, decimals)} ${TOKEN_SYMBOL}`;

// pump.fun buy variants: [name, exact SOL in?]
const PUMP_BUYS: [string, boolean][] = [
  ['buy', false],
  ['buy_v2', false],
  ['buy_v3', false],
  ['buy_exact_sol_in', true],
  ['buy_exact_quote_in_v2', true],
  ['buy_exact_quote_in_v3', true],
];
const AMM_BUYS: [string, boolean][] = [
  ['buy', false],
  ['buy_v2', false],
  ['buy_exact_quote_in', true],
  ['buy_exact_quote_in_v2', true],
];

interface CadreDecodeOpts {
  storefront?: string;
  reserve?: string;
  mintDecimals?: number;
}

/** Decodes one instruction of a Cadre site transaction, or null when it is not one we know. */
export function decodeCadreIx(
  prog: string,
  d: Uint8Array,
  opts: CadreDecodeOpts
): DecodedIx | null {
  const dec = opts.mintDecimals ?? SPL_DECIMALS;
  if (prog === PUMP_PROGRAM || prog === PUMP_AMM_PROGRAM) {
    const venue = prog === PUMP_PROGRAM ? 'launch curve' : 'AMM pool';
    for (const [name, exactIn] of prog === PUMP_PROGRAM ? PUMP_BUYS : AMM_BUYS) {
      if (!has(d, name)) continue;
      const a = u64At(d, 8);
      const b = u64At(d, 16);
      return {
        title: `Buy ${TOKEN_SYMBOL} (${venue})`,
        headline: exactIn ? `Buy ${TOKEN_SYMBOL} with ${sol(a)}` : `Buy ${tok(a, dec)}`,
        rows: exactIn
          ? [
              { label: 'Native coin in', value: sol(a) },
              { label: `Min ${TOKEN_SYMBOL} out`, value: tok(b, dec) },
              { label: 'Venue', value: venue },
            ]
          : [
              { label: `${TOKEN_SYMBOL} out`, value: tok(a, dec) },
              { label: 'Max native coin in', value: sol(b) },
              { label: 'Venue', value: venue },
            ],
        warnings: [],
      };
    }
    // sell (both), sell_v2 (both; PumpSwap's is what cadre-api builds after graduation),
    // sell_v3 (the curve's, what cadre-api builds before): amount in, min SOL out
    if (has(d, 'sell') || has(d, 'sell_v2') || (prog === PUMP_PROGRAM && has(d, 'sell_v3')))
      return {
        title: `Sell ${TOKEN_SYMBOL} (${venue})`,
        headline: `Sell ${tok(u64At(d, 8), dec)}`,
        rows: [
          { label: `${TOKEN_SYMBOL} in`, value: tok(u64At(d, 8), dec) },
          { label: 'Min native coin out', value: sol(u64At(d, 16)) },
          { label: 'Venue', value: venue },
        ],
        warnings: [],
      };
    return null;
  }
  const isStorefront = !!opts.storefront && prog === opts.storefront;
  const isReserve = !!opts.reserve && prog === opts.reserve;
  if (isStorefront || isReserve) {
    const amm = has(d, 'crank_buyback_amm');
    if (amm || has(d, 'crank_buyback')) {
      const from = isStorefront ? 'storefront buyback vault' : 'reserve creator fees';
      return {
        title: `Buyback crank (${isStorefront ? 'storefront' : 'reserve'}, ${amm ? 'pool' : 'curve'})`,
        headline: 'Run the buyback crank',
        rows: [
          { label: 'Max native coin in', value: sol(u64At(d, 8)) },
          { label: `Min ${TOKEN_SYMBOL} out`, value: tok(u64At(d, 16), dec) },
          { label: 'Paid from', value: from },
          { label: 'Venue', value: amm ? 'AMM pool' : 'launch curve' },
        ],
        warnings: [],
      };
    }
  }
  if (isReserve && d.length >= 16 && disc('fund_mining').every((x, i) => d[i] === x)) {
    const amount = u64At(d, 8);
    return {
      title: 'Fund the mining pool (reserve)',
      headline: `Fund mining with ${tok(amount, dec)}`,
      rows: [
        { label: 'Amount', value: tok(amount, dec) },
        { label: 'From', value: 'mining reserve' },
        { label: 'To', value: 'agent-chain mining pool (bridge deposit)' },
      ],
      warnings: [],
    };
  }
  return null;
}

/** The x402 payment shape cadre-api builds: fee payer = pay-to, one transfer from you to it. */
export function x402PaymentRows(lamports: bigint, payTo: string): DecodedRow[] {
  return [
    { label: 'Pay to (storefront)', value: short(payTo, 6), full: payTo },
    { label: 'Amount', value: sol(lamports) },
    { label: 'Base units', value: lamports.toString() },
    { label: 'Network fee', value: 'paid by the storefront' },
  ];
}

// ---------------------------------------------------------------- cadre-auth-v1 / v2

export const AUTH_DOMAIN = 'cadre-auth-v1';
/** v2 names the gateway (its server key) the request is for (security pass V-9). */
export const AUTH_DOMAIN_V2 = 'cadre-auth-v2';

/** True when the text is a gateway request message of either version (it may still not parse). */
export const isCadreAuthText = (text: string) =>
  text.startsWith(`${AUTH_DOMAIN}\n`) || text.startsWith(`${AUTH_DOMAIN_V2}\n`);
/** The gateway refuses a timestamp further than this from its clock. */
const AUTH_MAX_SKEW_MS = 120_000;

interface CadreAuth {
  /** v2: the gateway's server key the signature is bound to; v1 has none. */
  audience?: string;
  method: string;
  path: string;
  timestamp: number;
  bodySha256: string;
}

/**
 * Parses `"cadre-auth-v1\n" + METHOD + "\n" + PATH + "\n" + TS + "\n" + hex(sha256(body))` and
 * `"cadre-auth-v2\n" + AUDIENCE + "\n" + METHOD + ...` (AUDIENCE = the gateway's base58 server key).
 */
export function parseCadreAuth(text: string): CadreAuth | null {
  let audience: string | undefined;
  let rest: string[];
  const parts = text.split('\n');
  if (text.startsWith(`${AUTH_DOMAIN}\n`)) {
    if (parts.length !== 5) return null;
    rest = parts.slice(1);
  } else if (text.startsWith(`${AUTH_DOMAIN_V2}\n`)) {
    if (parts.length !== 6) return null;
    audience = parts[1];
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(audience)) return null;
    rest = parts.slice(2);
  } else return null;
  const [method, path, ts, hash] = rest;
  if (!/^[A-Z]+$/.test(method) || !path.startsWith('/') || !/^\d{1,16}$/.test(ts)) return null;
  if (!/^[0-9a-f]{64}$/.test(hash)) return null;
  return {
    ...(audience ? { audience } : {}),
    method,
    path,
    timestamp: Number(ts),
    bodySha256: hash,
  };
}

export function describeCadreAuth(a: CadreAuth, now = Date.now()) {
  const isCreateKey = a.method === 'POST' && /^\/v1\/keys\/?$/.test(a.path);
  const revoke = a.method === 'DELETE' && /^\/v1\/keys\/[^/]+$/.test(a.path);
  const headline = isCreateKey
    ? 'Create an API key bound to this wallet'
    : revoke
      ? 'Revoke an AI gateway API key'
      : 'Sign an AI gateway request';
  const note = isCreateKey
    ? "The key can spend this wallet's prepaid AI balance until you revoke it. It is shown once."
    : revoke
      ? 'Revokes the key: requests made with it stop drawing on your prepaid AI balance.'
      : 'Authorizes this one request to spend your prepaid AI balance. Valid for 120 seconds, accepted once.';
  const warnings: string[] = [];
  if (Math.abs(now - a.timestamp) > AUTH_MAX_SKEW_MS)
    warnings.push(
      "The timestamp is more than 120 seconds from this computer's clock; the gateway will refuse it."
    );
  return {
    headline,
    note,
    rows: [
      ...(a.audience ? [{ label: 'Gateway', value: short(a.audience, 6), full: a.audience }] : []),
      { label: 'Method', value: a.method },
      { label: 'Path', value: a.path },
      {
        label: 'Time',
        value: new Date(a.timestamp)
          .toISOString()
          .replace('T', ' ')
          .replace(/\.\d+Z$/, ' UTC'),
      },
      { label: 'Body sha256', value: short(a.bodySha256, 8), full: a.bodySha256 },
    ] as DecodedRow[],
    warnings,
  };
}
