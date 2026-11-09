// tome's Solana vault (the mandate program) in plain words, for the approval view. The user signs these
// themselves: opening a vault, moving money in or out, changing limits, removing or restoring the
// trading key. Layouts follow programs/mandate (Anchor: 8-byte instruction id, then borsh fields).
// An instruction this file does not know stays undecoded, and the approval says so.
import { SOL_DECIMALS, formatUnits, short } from './constants';
import { b58 } from './core/bytes';

/** The mandate program on devnet (programs/devnet.json). Mainnet is not deployed. */
export const MANDATE_PROGRAM = '7bpbmne9GuzU56r6Sw1LycGBJBkH2yQH8dzPmM4HBQzh';

interface Row {
  label: string;
  value: string;
  full?: string;
}
export interface MandateDecoded {
  title: string;
  rows: Row[];
  warnings: string[];
  notes: string[];
  headline?: string;
  /** SOL leaving the signer's wallet in this instruction */
  solOut?: bigint;
}

const IDS: Record<string, string> = {
  '228,220,155,71,199,189,60,45': 'open',
  '242,35,198,137,82,225,242,182': 'deposit',
  '145,131,74,136,65,137,42,38': 'withdraw_sol',
  '136,235,181,5,101,109,57,81': 'withdraw_token',
  '207,50,250,67,211,33,70,91': 'set_limits',
  '154,74,121,91,137,19,101,166': 'set_agent',
  '170,23,31,34,133,173,93,242': 'revoke',
  '171,222,111,37,60,166,208,108': 'add_mint',
};

const LIMITS_LEN = 162;
const sol = (lamports: bigint) => `${formatUnits(lamports, SOL_DECIMALS, 9)} SOL`;

function span(secs: number): string {
  if (secs % 86400 === 0) return secs === 86400 ? 'day' : `${secs / 86400} days`;
  if (secs % 3600 === 0) return secs === 3600 ? 'hour' : `${secs / 3600} hours`;
  if (secs % 60 === 0) return `${secs / 60} minutes`;
  return `${secs} seconds`;
}

function readLimits(d: Uint8Array, o: number) {
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const anyMint = d[o + 1] === 1;
  const n = Math.min(d[o + 2], 4);
  const mints: string[] = [];
  for (let i = 0; i < n; i++) mints.push(b58(d.subarray(o + 3 + i * 32, o + 35 + i * 32)));
  const p = o + 3 + 128;
  return {
    anyMint,
    mints,
    maxInPerTrade: v.getBigUint64(p, true),
    windowCap: v.getBigUint64(p + 8, true),
    windowSecs: v.getUint32(p + 16, true),
    maxTrades: v.getUint16(p + 20, true),
    expiryTs: Number(v.getBigInt64(p + 22, true)),
    paused: d[p + 30] === 1,
  };
}

function limitRows(l: ReturnType<typeof readLimits>): Row[] {
  const rows: Row[] = [
    { label: 'Most per trade', value: sol(l.maxInPerTrade) },
    { label: `Most per ${span(l.windowSecs)}`, value: sol(l.windowCap) },
    { label: `Trades per ${span(l.windowSecs)}`, value: `up to ${l.maxTrades}` },
    {
      label: 'Tokens it may trade',
      value: l.anyMint ? 'any token' : l.mints.map(m => short(m, 4)).join(', '),
      full: l.anyMint ? undefined : l.mints.join(', '),
    },
  ];
  if (l.expiryTs > 0)
    rows.push({
      label: 'Permission ends',
      value: new Date(l.expiryTs * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC',
    });
  rows.push({ label: 'Trading', value: l.paused ? 'paused' : 'on' });
  return rows;
}

/**
 * Decodes one instruction of the mandate program. `acc(j)` is the address of the instruction's
 * j-th account. Returns null for any other program and for instructions the user never signs.
 */
export function decodeMandateIx(
  program: string,
  d: Uint8Array,
  acc: (j: number) => string
): MandateDecoded | null {
  if (program !== MANDATE_PROGRAM || d.length < 8) return null;
  const name = IDS[Array.from(d.subarray(0, 8)).join(',')];
  if (!name) return null;
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const u64 = (o: number) => v.getBigUint64(o, true);
  const vault = (j: number): Row => ({ label: 'Vault', value: short(acc(j), 6), full: acc(j) });
  const out: MandateDecoded = { title: '', rows: [], warnings: [], notes: [] };
  switch (name) {
    case 'open': {
      if (d.length < 8 + 8 + 64 + LIMITS_LEN + 8 + 8) return null;
      const agent = b58(d.subarray(16, 48));
      const feeTo = b58(d.subarray(48, 80));
      const l = readLimits(d, 80);
      const t = 80 + LIMITS_LEN;
      const perf = v.getUint16(t, true);
      const royalty = v.getUint16(t + 2, true);
      const deposit = u64(t + 8);
      out.title = 'Open your tome vault';
      out.headline = `Open a tome vault with ${sol(deposit)}`;
      out.solOut = deposit;
      out.rows = [
        { label: 'You deposit', value: sol(deposit) },
        vault(3),
        { label: 'Trading key', value: short(agent, 6), full: agent },
        ...limitRows(l),
        { label: 'Fee on new profit', value: `${perf / 100}% to ${short(feeTo, 4)}`, full: feeTo },
        { label: 'Idea royalty on new profit', value: `up to ${royalty / 100}%` },
      ];
      out.notes.push(
        'Only you can withdraw from this vault, at any time. The trading key can swap inside the limits below and cannot withdraw or send funds.'
      );
      if (l.anyMint) out.warnings.push('The trading key may buy ANY token, not a list you chose.');
      break;
    }
    case 'deposit':
      if (d.length < 16) return null;
      out.title = 'Deposit into your tome vault';
      out.headline = `Deposit ${sol(u64(8))} into your tome vault`;
      out.solOut = u64(8);
      out.rows = [{ label: 'Amount', value: sol(u64(8)) }, vault(2)];
      break;
    case 'withdraw_sol':
      if (d.length < 16) return null;
      out.title = 'Withdraw from your tome vault';
      out.headline = `Withdraw ${sol(u64(8))} from your tome vault`;
      out.rows = [
        { label: 'Amount', value: sol(u64(8)) },
        { label: 'To', value: `you (${short(acc(0), 4)})`, full: acc(0) },
      ];
      break;
    case 'withdraw_token':
      if (d.length < 16) return null;
      out.title = 'Withdraw a token from your tome vault';
      out.headline = 'Withdraw a token from your tome vault';
      out.rows = [
        { label: 'Token', value: short(acc(3), 6), full: acc(3) },
        { label: 'Base units', value: u64(8).toString() },
        { label: 'To', value: `you (${short(acc(0), 4)})`, full: acc(0) },
      ];
      break;
    case 'set_limits': {
      if (d.length < 8 + LIMITS_LEN) return null;
      const l = readLimits(d, 8);
      out.title = l.paused ? 'Pause your tome vault' : 'Set your tome vault limits';
      out.headline = out.title;
      out.rows = limitRows(l);
      out.notes.push(
        l.paused
          ? 'Nothing can trade the vault while it is paused. Your funds stay there and you can still withdraw.'
          : 'The trading key can swap inside these limits. It cannot withdraw or send funds.'
      );
      if (l.anyMint) out.warnings.push('The trading key may buy ANY token, not a list you chose.');
      break;
    }
    case 'set_agent': {
      if (d.length < 40) return null;
      const agent = b58(d.subarray(8, 40));
      out.title = 'Let a trading key trade your tome vault';
      out.headline = out.title;
      out.rows = [{ label: 'Trading key', value: short(agent, 6), full: agent }];
      out.notes.push(
        'The key can swap inside your vault limits. It cannot withdraw or send funds. Only sign if tome showed you this key.'
      );
      break;
    }
    case 'revoke':
      out.title = 'Remove the trading key from your tome vault';
      out.headline = out.title;
      out.notes.push(
        'Nothing can trade the vault until you add a key again. Your funds stay there and you can still withdraw.'
      );
      break;
    case 'add_mint':
      out.title = 'Create a token account for your tome vault';
      out.rows = [{ label: 'Token', value: short(acc(3), 6), full: acc(3) }];
      break;
  }
  return out;
}
