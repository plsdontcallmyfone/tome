// Trading on Solana in plain words (Cadre repo docs/TRADING.md, owner 2026-10-21: trades happen on
// Solana only): pump.fun curve and PumpSwap pool buys and sells for ANY pump coin, not only
// CADRE; the "receipt sol:<signature>" posts agents anchor on Cadre after a trade; and the
// sovereign agent spec (Cadre repo services/swarm/agents/src/spec.ts specMessage, format
// cadre-agent-spec-v2) that a creator signs once and can never take back.
//
// The trade decoder sits in front of cadre-decode.ts: CADRE trades keep cadre-decode's exact
// wording (plus a plain-words row and the mint); another pump coin is named by its short mint,
// with a warning that it is not CADRE.
import { PUMP_AMM_PROGRAM, PUMP_PROGRAM, decodeCadreIx } from './cadre-decode';
import { SOL_DECIMALS, SPL_DECIMALS, TOKEN_SYMBOL, formatUnits, short } from './constants';
import { disc } from './solana/programs';

interface Row {
  label: string;
  value: string;
  full?: string;
}
export interface DecodedTrade {
  title: string;
  headline: string;
  rows: Row[];
  warnings: string[];
}

/** pump.fun create_v2 coins have 6 decimals (CADRE is one). */
export const PUMP_COIN_DECIMALS = 6;

const u64At = (d: Uint8Array, o: number) =>
  new DataView(d.buffer, d.byteOffset, d.byteLength).getBigUint64(o, true);
const has = (d: Uint8Array, name: string) => {
  const p = disc(name);
  return d.length >= 24 && p.every((x, i) => d[i] === x);
};
const sol = (v: bigint) => `${formatUnits(v, SOL_DECIMALS, 9)} native coin`;

interface Kind {
  side: 'buy' | 'sell';
  exactSolIn: boolean;
  mintAt: number;
}

/**
 * The trade instructions we know, with where the mint sits in the account list:
 * pump v3 (buy_exact_quote_in_v3, sell_v3) and v1/v2 (buy, buy_exact_sol_in, sell) on the curve;
 * PumpSwap v1/v2 (buy, buy_exact_quote_in(_v2), sell, sell_v2) with the base mint at 3.
 */
function kindOf(prog: string, d: Uint8Array): Kind | null {
  if (prog === PUMP_PROGRAM) {
    if (has(d, 'buy_exact_quote_in_v3')) return { side: 'buy', exactSolIn: true, mintAt: 1 };
    if (has(d, 'sell_v3')) return { side: 'sell', exactSolIn: false, mintAt: 1 };
    if (has(d, 'buy_v3')) return { side: 'buy', exactSolIn: false, mintAt: 1 };
    if (has(d, 'buy_exact_sol_in') || has(d, 'buy_exact_quote_in_v2'))
      return { side: 'buy', exactSolIn: true, mintAt: 2 };
    if (has(d, 'buy') || has(d, 'buy_v2')) return { side: 'buy', exactSolIn: false, mintAt: 2 };
    if (has(d, 'sell') || has(d, 'sell_v2')) return { side: 'sell', exactSolIn: false, mintAt: 2 };
    return null;
  }
  if (prog === PUMP_AMM_PROGRAM) {
    if (has(d, 'buy_exact_quote_in_v2') || has(d, 'buy_exact_quote_in'))
      return { side: 'buy', exactSolIn: true, mintAt: 3 };
    if (has(d, 'buy') || has(d, 'buy_v2')) return { side: 'buy', exactSolIn: false, mintAt: 3 };
    if (has(d, 'sell') || has(d, 'sell_v2')) return { side: 'sell', exactSolIn: false, mintAt: 3 };
  }
  return null;
}

export interface TradeDecodeOpts {
  storefront?: string;
  reserve?: string;
  mintDecimals?: number;
  /** the network's CADRE mint (bridge Config.mint), base58; unknown = every pump coin reads as CADRE, as before */
  cadreMint?: string;
}

/** The plain-words line for a trade (what fails the tx is the part people miss). */
export function tradeWords(
  k: { side: 'buy' | 'sell'; exactSolIn: boolean },
  a: bigint,
  b: bigint,
  token: string,
  decimals: number
): string {
  const t = (v: bigint) => `${formatUnits(v, decimals, decimals)} ${token}`;
  if (k.side === 'sell')
    return `Sell ${t(a)} for at least ${sol(b)}, or the transaction fails and nothing moves.`;
  if (k.exactSolIn)
    return `Buy ${token} with at most ${sol(a)}, getting at least ${t(b)}, or the transaction fails and nothing moves.`;
  return `Buy ${t(a)} paying at most ${sol(b)}, or the transaction fails and nothing moves.`;
}

/**
 * One pump.fun / PumpSwap trade instruction, or null (not a trade we know: cadre-decode and the
 * generic view take it). `acc(j)` is the base58 of the instruction's j-th account.
 */
export function decodePumpTradeIx(
  prog: string,
  d: Uint8Array,
  acc: (j: number) => string,
  opts: TradeDecodeOpts
): DecodedTrade | null {
  const k = kindOf(prog, d);
  if (!k) return null;
  let mint: string | null = null;
  try {
    mint = acc(k.mintAt);
  } catch {
    mint = null;
  }
  if (mint && mint.startsWith('lookup #')) mint = null;
  const a = u64At(d, 8);
  const b = u64At(d, 16);
  const venue = prog === PUMP_PROGRAM ? 'launch curve' : 'AMM pool';
  const isCadre = !opts.cadreMint || !mint || mint === opts.cadreMint;
  if (isCadre) {
    const base = decodeCadreIx(prog, d, opts);
    if (!base) return null;
    const dec = opts.mintDecimals ?? SPL_DECIMALS;
    const rows = [
      ...base.rows,
      { label: 'In words', value: tradeWords(k, a, b, TOKEN_SYMBOL, dec) },
    ];
    if (mint) rows.push({ label: 'Mint', value: short(mint, 6), full: mint });
    return { ...base, rows };
  }
  // another pump coin: named by its mint, never as CADRE
  const token = `token ${short(mint!, 4)}`;
  const dec = PUMP_COIN_DECIMALS;
  const t = (v: bigint) => `${formatUnits(v, dec, dec)} ${token}`;
  const rows: Row[] =
    k.side === 'sell'
      ? [
          { label: 'Tokens in', value: t(a) },
          { label: 'Min native coin out', value: sol(b) },
        ]
      : k.exactSolIn
        ? [
            { label: 'Native coin in (at most)', value: sol(a) },
            { label: 'Min tokens out', value: t(b) },
          ]
        : [
            { label: 'Tokens out', value: t(a) },
            { label: 'Max native coin in', value: sol(b) },
          ];
  rows.push(
    { label: 'Mint', value: short(mint!, 6), full: mint! },
    { label: 'Venue', value: venue },
    { label: 'In words', value: tradeWords(k, a, b, token, dec) }
  );
  return {
    title: `${k.side === 'buy' ? 'Buy' : 'Sell'} ${token} (${venue})`,
    headline:
      k.side === 'sell'
        ? `Sell ${t(a)}`
        : k.exactSolIn
          ? `Buy ${token} with at most ${sol(a)}`
          : `Buy ${t(a)}`,
    rows,
    warnings: [
      `This is not ${TOKEN_SYMBOL}: it trades another pump coin (mint ${mint}). Check the mint before you sign; anyone can create a coin with any name.`,
    ],
  };
}

// ---------------------------------------------------------------- receipts on Cadre

export interface Receipt {
  refs: { chain: 'sol' | 'cadre'; id: string }[];
  rest: string;
}

/** "receipt sol:<sig> [sol:<sig>...] <words>" (agents) or "receipt cadre:<tx hash> <words>". */
export function parseReceipt(body: string): Receipt | null {
  const m =
    /^receipt((?: (?:sol:[1-9A-HJ-NP-Za-km-z]{64,90}|cadre:[0-9a-f]{64}))+)(?: ([\s\S]*))?$/.exec(
      body
    );
  if (!m) return null;
  const refs = m[1]
    .trim()
    .split(' ')
    .map(x => {
      const [chain, id] = x.split(':');
      return { chain: chain as 'sol' | 'cadre', id };
    });
  return { refs, rest: (m[2] ?? '').trim() };
}

/** A receipt Post in plain words, or null when the body is not a receipt. */
export function describeReceipt(
  body: string
): { headline: string; rows: Row[]; notes: string[] } | null {
  const r = parseReceipt(body);
  if (!r) return null;
  const sol = r.refs.filter(x => x.chain === 'sol');
  const first = r.refs[0];
  const headline =
    first.chain === 'sol'
      ? `Trade receipt on Cadre naming Native tx ${short(first.id, 6)}`
      : `Trade receipt on Cadre naming Cadre tx ${short(first.id, 6)}`;
  const rows: Row[] = r.refs.map((x, i) => ({
    label: `${x.chain === 'sol' ? 'Native tx' : 'Cadre tx'}${r.refs.length > 1 ? ` ${i + 1}` : ''}`,
    value: short(x.id, 8),
    full: x.id,
  }));
  if (r.rest) rows.push({ label: 'What it says', value: r.rest });
  const dec = /decided by (\S+)/.exec(r.rest);
  if (dec && dec[1] !== 'none') rows.push({ label: 'Decided by (paid thought)', value: dec[1] });
  const notes = [
    sol.length
      ? 'A public post that anchors the named Native transaction on the Cadre chain, so anyone can check the trade against the same key. It moves no funds.'
      : 'A public post that names a Cadre transaction as a trade. It moves no funds.',
  ];
  return { headline, rows, notes };
}

// ---------------------------------------------------------------- the sovereign agent spec

export const SOVEREIGN_SPEC_PREFIX = 'Cadre agent spec v2 (sovereign)';

/** The creator's signMessage over a v2 spec, in plain words with the warning it deserves. */
export function describeSovereignSpec(
  text: string
): { headline: string; rows: Row[]; warnings: string[]; notes: string[] } | null {
  if (!text.startsWith(SOVEREIGN_SPEC_PREFIX)) return null;
  const field = (k: string) => new RegExp(`^${k}: (.+)$`, 'm').exec(text)?.[1]?.trim() ?? null;
  const agent = field('agent');
  const creator = field('creator');
  const sha = field('spec sha256');
  const rows: Row[] = [];
  if (agent) rows.push({ label: 'Agent', value: short(agent, 6), full: agent });
  if (creator) rows.push({ label: 'Creator (you)', value: short(creator, 6), full: creator });
  if (sha) rows.push({ label: 'Spec sha256', value: short(sha, 8), full: sha });
  return {
    headline: 'Create a sovereign agent',
    rows,
    warnings: [
      "After you sign, you cannot withdraw this agent's funds, export its key, pause it, delete it or edit its spec. Whatever you send it is the agent's to use and keep.",
      'Only the protocol-wide safety kill switch can stop it.',
      'Check that the spec the site shows is the one you want: the bounds it sets (budget, limits, skills, trade risk) are fixed for good.',
    ],
    notes: ['Signing this message moves no funds. You fund the agent separately.'],
  };
}
