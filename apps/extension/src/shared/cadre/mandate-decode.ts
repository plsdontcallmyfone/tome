// Plain-words approval for the Solana mandate program (~/pearl-sol token/programs/mandate,
// docs/TRADING.md): user-owned trading accounts where an agent can only swap within limits.
// Matched by program id (devnet and localnet ids) and Anchor discriminator; byte layouts follow
// the program's Limits / Terms structs. Anything unknown falls through to the generic view.
import { SOL_DECIMALS, formatUnits, short } from './constants';
import { b58 } from './core/bytes';
import { disc } from './solana/programs';

/** Mandate program ids: Cadre devnet, localnet (keys/localnet/mandate-keypair.json). */
export const MANDATE_PROGRAMS: Record<string, string> = {
  BG5WkxZyYwWXTY2YSAJGhwL7JcxChRXx8UqHEAMAC5yc: 'devnet',
  A2piwF1KFbYzMJo99QWSpjYM9fJUbCb7qvEdsA7YRGco: 'localnet',
};

interface Row {
  label: string;
  value: string;
  full?: string;
}
export interface MandateIx {
  title: string;
  headline: string;
  rows: Row[];
  warnings: string[];
}

const dv = (d: Uint8Array) => new DataView(d.buffer, d.byteOffset, d.byteLength);
const u64 = (d: Uint8Array, o: number) => dv(d).getBigUint64(o, true);
const i64 = (d: Uint8Array, o: number) => dv(d).getBigInt64(o, true);
const u16 = (d: Uint8Array, o: number) => dv(d).getUint16(o, true);
const u32 = (d: Uint8Array, o: number) => dv(d).getUint32(o, true);
const sol = (v: bigint) => `${formatUnits(v, SOL_DECIMALS, 9)} native coin`;
const is = (d: Uint8Array, name: string) => {
  const p = disc(name);
  return d.length >= 8 && p.every((x, i) => d[i] === x);
};

/** Limits (174 bytes) at `o` in words. */
export function limitsInWords(d: Uint8Array, o: number): { rows: Row[]; paused: boolean } {
  const venues = d[o];
  const anyMint = d[o + 1] === 1;
  const n = d[o + 2];
  const mints: string[] = [];
  for (let i = 0; i < Math.min(n, 4); i++)
    mints.push(b58(d.subarray(o + 3 + 32 * i, o + 35 + 32 * i)));
  const p = o + 131;
  const maxIn = u64(d, p);
  const cap = u64(d, p + 8);
  const win = u32(d, p + 16);
  const trades = u16(d, p + 20);
  const slip = u16(d, p + 22);
  const minPool = u64(d, p + 24);
  const share = u16(d, p + 32);
  const expiry = i64(d, p + 34);
  const paused = d[p + 42] === 1;
  const hours = win / 3600;
  const rows: Row[] = [
    {
      label: 'Agent may trade',
      value: venues & 2 ? 'only swaps on the AMM pool, inside this account' : 'no venue',
    },
    {
      label: 'Tokens',
      value: anyMint
        ? 'any token with a native-coin AMM pool'
        : mints.map(m => short(m, 6)).join(', '),
      full: mints.join(', '),
    },
    { label: 'Largest trade', value: sol(maxIn) },
    { label: 'Per window', value: `${sol(cap)} and ${trades} trades every ${hours} h` },
    { label: 'Slippage', value: `at most ${slip / 100}% from the program's own quote` },
    {
      label: 'Pool depth',
      value: `pools with at least ${sol(minPool)}, one trade at most ${share / 100}% of the pool`,
    },
    {
      label: 'Expires',
      value:
        expiry === 0n ? 'never (revoke any time)' : new Date(Number(expiry) * 1000).toISOString(),
    },
  ];
  if (paused) rows.push({ label: 'State', value: 'paused: the agent cannot trade' });
  return { rows, paused };
}

/** Decodes one mandate instruction; `acc(j)` is the instruction's j-th account address. */
export function decodeMandateIx(
  prog: string,
  d: Uint8Array,
  acc: (j: number) => string,
  me?: string
): MandateIx | null {
  if (!MANDATE_PROGRAMS[prog] || d.length < 8) return null;
  const warnings: string[] = [];
  const rows: Row[] = [];
  const mineUser = (j: number) => !!me && acc(j) === me;
  if (is(d, 'open') && d.length >= 8 + 8 + 64 + 174 + 6 + 8) {
    const id = u64(d, 8);
    const agent = b58(d.subarray(16, 48));
    const feeTo = b58(d.subarray(48, 80));
    const l = limitsInWords(d, 80);
    const perf = u16(d, 254);
    const settle = u32(d, 256);
    const deposit = u64(d, 260);
    rows.push(
      { label: 'Trading account', value: `#${id}, owned by you`, full: acc(1) },
      { label: 'Deposit', value: sol(deposit) },
      { label: 'Agent', value: short(agent, 6), full: agent },
      ...l.rows,
      {
        label: 'Agent fee',
        value: `${perf / 100}% of realized profit above the high-water mark, settled at most every ${settle / 3600} h, paid to ${short(feeTo, 6)}; 10% of it buys CADRE back`,
      },
      {
        label: 'Your control',
        value: 'withdraw coins or tokens, pause, change limits or revoke the agent at any time',
      }
    );
    if (!mineUser(0)) warnings.push(`The account owner is ${short(acc(0))}, not you.`);
    return {
      title: 'Open a trading account for an agent',
      headline: `Let ${short(agent)} trade ${sol(deposit)} for you`,
      rows,
      warnings,
    };
  }
  if (is(d, 'deposit') && d.length >= 16) {
    rows.push(
      { label: 'Amount', value: sol(u64(d, 8)) },
      { label: 'Trading account', value: short(acc(1), 6), full: acc(1) }
    );
    return {
      title: 'Add native coin to your trading account',
      headline: `Deposit ${sol(u64(d, 8))} into your trading account`,
      rows,
      warnings,
    };
  }
  if (is(d, 'withdraw_sol') && d.length >= 16) {
    rows.push(
      { label: 'Amount', value: sol(u64(d, 8)) },
      { label: 'To', value: short(acc(0), 6), full: acc(0) }
    );
    if (!mineUser(0)) warnings.push(`Pays ${short(acc(0))}, not you.`);
    return {
      title: 'Withdraw native coin from your trading account',
      headline: `Withdraw ${sol(u64(d, 8))} to your wallet`,
      rows,
      warnings,
    };
  }
  if (is(d, 'withdraw_token') && d.length >= 16) {
    rows.push(
      { label: 'Token', value: short(acc(3), 6), full: acc(3) },
      { label: 'Base units', value: u64(d, 8).toString() },
      { label: 'To your token account', value: short(acc(5), 6), full: acc(5) }
    );
    return {
      title: 'Withdraw tokens from your trading account',
      headline: 'Withdraw tokens to your wallet',
      rows,
      warnings,
    };
  }
  if (is(d, 'set_limits') && d.length >= 8 + 174) {
    const l = limitsInWords(d, 8);
    rows.push({ label: 'Trading account', value: short(acc(1), 6), full: acc(1) }, ...l.rows);
    return {
      title: l.paused ? 'Pause your trading account' : 'Change trading limits',
      headline: l.paused ? 'Pause the agent' : 'Set new limits for the agent',
      rows,
      warnings,
    };
  }
  if (is(d, 'set_agent') && d.length >= 40) {
    const agent = b58(d.subarray(8, 40));
    rows.push(
      { label: 'New agent', value: short(agent, 6), full: agent },
      { label: 'Old agent', value: 'can no longer trade from this instruction on' }
    );
    return {
      title: 'Replace the agent',
      headline: `Hand your trading account to ${short(agent)}`,
      rows,
      warnings,
    };
  }
  if (is(d, 'revoke')) {
    rows.push(
      { label: 'Trading account', value: short(acc(1), 6), full: acc(1) },
      {
        label: 'Effect',
        value: 'the agent can no longer trade; your funds stay in the account until you withdraw',
      }
    );
    return { title: 'Revoke the agent', headline: 'Revoke the agent', rows, warnings };
  }
  if (is(d, 'settle')) {
    rows.push(
      { label: 'Trading account', value: short(acc(1), 6), full: acc(1) },
      {
        label: 'Effect',
        value:
          'charges the agent fee on realized profit above the high-water mark (nothing if there is none)',
      }
    );
    return { title: 'Settle agent fees', headline: 'Settle agent fees', rows, warnings };
  }
  if (is(d, 'swap') && d.length >= 25) {
    const side = d[8] === 0 ? 'Buy' : 'Sell';
    rows.push(
      { label: 'Side', value: side },
      { label: 'Amount in', value: d[8] === 0 ? sol(u64(d, 9)) : `${u64(d, 9)} token base units` },
      { label: 'Signer', value: 'the agent (only it can sign a swap)' }
    );
    warnings.push(
      "This is an agent trade on someone's trading account; a person normally never signs it."
    );
    return {
      title: `Agent ${side.toLowerCase()} on the AMM pool`,
      headline: `Agent ${side.toLowerCase()} from a trading account`,
      rows,
      warnings,
    };
  }
  if (is(d, 'add_mint')) {
    rows.push({ label: 'Token', value: short(acc(3), 6), full: acc(3) });
    return {
      title: "Create the trading account's token account",
      headline: 'Prepare a trading account for a token',
      rows,
      warnings,
    };
  }
  return null;
}
