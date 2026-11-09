// Human-readable decode of what a user is about to sign. Shown in approval windows.
import { SOL_DECIMALS, formatUnits, short } from './constants';
import { b58, fromUtf8, hex } from './core/bytes';
import { decodeMandateIx } from './mandate-decode';
import {
  ATA_PROGRAM,
  COMPUTE_BUDGET,
  ParsedMessage,
  SYSTEM_PROGRAM,
  TOKEN_2022,
  TOKEN_PROGRAM,
  isWritableIndex,
} from './solana/tx';

export interface Row {
  label: string;
  value: string;
  full?: string;
}
interface Section {
  title: string;
  rows: Row[];
}
export interface Summary {
  headline: string;
  sections: Section[];
  warnings: string[];
  /** plain information shown above the sections (not a warning) */
  notes?: string[];
}

// ---------------------------------------------------------------- Solana

const KNOWN: Record<string, string> = {
  [b58(SYSTEM_PROGRAM)]: 'System',
  [b58(TOKEN_PROGRAM)]: 'Token',
  [b58(TOKEN_2022)]: 'Token-2022',
  [b58(ATA_PROGRAM)]: 'Associated token',
  [b58(COMPUTE_BUDGET)]: 'Compute budget',
};

const u64At = (d: Uint8Array, o: number) =>
  new DataView(d.buffer, d.byteOffset, d.byteLength).getBigUint64(o, true);
const u32At = (d: Uint8Array, o: number) =>
  new DataView(d.buffer, d.byteOffset, d.byteLength).getUint32(o, true);

export function summarizeSolanaTx(
  m: ParsedMessage,
  opts: {
    me?: string;
  }
): Summary {
  const warnings: string[] = [];
  const keys = m.staticKeys;
  const key = (i: number) => (i < keys.length ? b58(keys[i]) : `lookup #${i - keys.length}`);
  const payer = b58(keys[0]);
  if (opts.me && payer !== opts.me) warnings.push(`Fee payer is ${short(payer)}, not you.`);
  if (m.lookups.length)
    warnings.push(
      `Uses ${m.lookups.length} address lookup table(s); some accounts are not shown by address.`
    );
  const names: Record<string, string> = { ...KNOWN };
  const notes: string[] = [];
  const sections: Section[] = [];
  let headline = 'Solana transaction';
  let solOut = 0n;
  const unknown = new Set<string>();
  m.instructions.forEach((ix, n) => {
    const prog = key(ix.programIdIndex);
    const d = ix.data;
    const rows: Row[] = [];
    let title = `${names[prog] ?? short(prog)} instruction`;
    const acc = (j: number) => key(ix.accounts[j]);
    if (prog === b58(SYSTEM_PROGRAM) && d.length >= 12 && u32At(d, 0) === 2) {
      const lamports = u64At(d, 4);
      title = 'Send SOL';
      rows.push(
        { label: 'From', value: short(acc(0), 6) },
        { label: 'To', value: short(acc(1), 6), full: acc(1) },
        { label: 'Amount', value: `${formatUnits(lamports, SOL_DECIMALS, 9)} SOL` }
      );
      if (opts.me && acc(0) === opts.me) solOut += lamports;
    } else if (prog === b58(SYSTEM_PROGRAM) && d.length >= 4) {
      // the other System instructions; Assign is how a drainer takes over an account
      const op = u32At(d, 0);
      const mine = (j: number) => !!opts.me && acc(j) === opts.me;
      if ((op === 1 && d.length >= 36) || (op === 10 && d.length >= 4)) {
        const owner = op === 1 ? b58(d.subarray(4, 36)) : 'a program';
        title = 'Assign account to a program';
        rows.push(
          { label: 'Account', value: short(acc(0), 6), full: acc(0) },
          { label: 'New owner program', value: op === 1 ? short(owner, 6) : owner, full: owner }
        );
        warnings.push(
          mine(0)
            ? 'Hands control of YOUR account to another program: it can then take everything in it. Only sign this if you know exactly why.'
            : 'Hands control of an account to another program.'
        );
      } else if (op === 0 && d.length >= 52) {
        title = 'Create account';
        rows.push(
          { label: 'New account', value: short(acc(1), 6), full: acc(1) },
          {
            label: 'Funded with',
            value: `${formatUnits(u64At(d, 4), SOL_DECIMALS, 9)} SOL`,
          },
          { label: 'Owner program', value: short(b58(d.subarray(20, 52)), 6) }
        );
        if (mine(0)) solOut += u64At(d, 4);
      } else if (op === 11 && d.length >= 12) {
        title = 'Send SOL (from a seed account)';
        rows.push(
          { label: 'From', value: short(acc(0), 6), full: acc(0) },
          { label: 'To', value: short(acc(2), 6), full: acc(2) },
          { label: 'Amount', value: `${formatUnits(u64At(d, 4), SOL_DECIMALS, 9)} SOL` }
        );
      } else if (op === 5 || op === 7) {
        title = op === 5 ? 'Withdraw from a nonce account' : 'Change nonce account authority';
        warnings.push(
          op === 5
            ? 'Moves SOL out of a durable nonce account.'
            : 'Changes who controls a durable nonce account.'
        );
      } else {
        title = `System instruction ${op}`;
      }
    } else if (
      (prog === b58(TOKEN_PROGRAM) || prog === b58(TOKEN_2022)) &&
      d[0] === 12 &&
      d.length >= 10
    ) {
      title = 'Send token';
      rows.push(
        { label: 'Mint', value: short(acc(1), 6) },
        { label: 'To token account', value: short(acc(2), 6) },
        { label: 'Amount', value: `${formatUnits(u64At(d, 1), d[9], d[9])}` }
      );
    } else if ((prog === b58(TOKEN_PROGRAM) || prog === b58(TOKEN_2022)) && d[0] === 3) {
      title = 'Send token (unchecked)';
      rows.push(
        { label: 'To token account', value: short(acc(1), 6) },
        { label: 'Base units', value: u64At(d, 1).toString() }
      );
    } else if (
      (prog === b58(TOKEN_PROGRAM) || prog === b58(TOKEN_2022)) &&
      (d[0] === 4 || d[0] === 13)
    ) {
      title = 'Approve a delegate';
      rows.push(
        { label: 'Delegate', value: short(acc(d[0] === 4 ? 1 : 2), 6) },
        { label: 'Base units', value: u64At(d, 1).toString() }
      );
      warnings.push('Grants another account the right to move your tokens.');
    } else if ((prog === b58(TOKEN_PROGRAM) || prog === b58(TOKEN_2022)) && d[0] === 6) {
      title = 'Change token account authority';
      warnings.push('Changes who controls a token account.');
    } else if ((prog === b58(TOKEN_PROGRAM) || prog === b58(TOKEN_2022)) && d[0] === 9) {
      title = 'Close token account';
      rows.push(
        { label: 'Token account', value: short(acc(0), 6), full: acc(0) },
        { label: 'Rent goes to', value: short(acc(1), 6), full: acc(1) }
      );
      if (opts.me && acc(1) !== opts.me)
        warnings.push(`Closes a token account and sends its balance to ${short(acc(1))}, not you.`);
    } else if (
      (prog === b58(TOKEN_PROGRAM) || prog === b58(TOKEN_2022)) &&
      (d[0] === 8 || d[0] === 15) &&
      d.length >= 9
    ) {
      title = 'Burn tokens';
      rows.push(
        { label: 'Token account', value: short(acc(0), 6), full: acc(0) },
        { label: 'Base units', value: u64At(d, 1).toString() }
      );
      warnings.push('Burns tokens: they are destroyed, not sent anywhere.');
    } else if (prog === b58(ATA_PROGRAM)) {
      title = 'Create token account';
      rows.push(
        { label: 'Owner', value: short(acc(2), 6) },
        { label: 'Mint', value: short(acc(3), 6) }
      );
    } else if (prog === b58(COMPUTE_BUDGET)) {
      title = 'Compute budget';
      rows.push({
        label: 'Setting',
        value:
          d[0] === 2
            ? `limit ${u32At(d, 1).toLocaleString('en-US')} CU`
            : d[0] === 3
              ? `price ${u64At(d, 1)} micro-units/CU`
              : `op ${d[0]}`,
      });
    } else if (decodeMandateIx(prog, d, acc)) {
      // tome's own vault program: opening, funding, limits, the trading key (mandate-decode.ts)
      const md = decodeMandateIx(prog, d, acc)!;
      title = md.title;
      rows.push(...md.rows);
      warnings.push(...md.warnings);
      notes.push(...md.notes);
      if (md.headline) headline = md.headline;
      if (md.solOut && opts.me && acc(0) === opts.me) solOut += md.solOut;
    } else {
      if (!names[prog]) unknown.add(prog);
      const writable = ix.accounts.filter(a => isWritableIndex(m, a)).length;
      rows.push(
        { label: 'Program', value: short(prog, 6), full: prog },
        { label: 'Accounts', value: `${ix.accounts.length} (${writable} writable)` },
        { label: 'Data', value: `${d.length} bytes` }
      );
    }
    sections.push({ title: `${n + 1}. ${title}`, rows });
  });
  if (unknown.size)
    warnings.push(
      `Calls ${unknown.size === 1 ? 'a program' : `${unknown.size} programs`} this wallet cannot decode (${[
        ...unknown,
      ]
        .map(p => short(p, 4))
        .join(', ')}): the effect is not shown above. Only sign if you trust this site.`
    );
  if (solOut > 0n && headline === 'Solana transaction')
    headline = `Send ${formatUnits(solOut, SOL_DECIMALS, 9)} SOL`;
  sections.push({
    title: 'Transaction',
    rows: [
      { label: 'Fee payer', value: short(payer, 6), full: payer },
      { label: 'Format', value: m.version === 'legacy' ? 'legacy' : 'v0' },
      { label: 'Signers', value: m.header.numRequiredSignatures.toString() },
    ],
  });
  return { headline, sections, warnings, notes };
}

interface MessageContext {
  origin?: string;
}

const hostOf = (origin: string) => {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
};

/** Sign-In With Solana style first line: "<domain> wants you to sign in with your ... account". */
function signInDomain(text: string): string | null {
  const m = /^([^\s/]+) wants you to sign in with your\b/.exec(text);
  return m ? m[1].toLowerCase() : null;
}

/** Text of a message when it is readable (no control characters), else null. */
function messageText(msg: Uint8Array): string | null {
  try {
    const t = fromUtf8(msg);
    if (!/[\u0000-\u0008\u000e-\u001f]/.test(t)) return t;
  } catch {
    /* binary */
  }
  return null;
}

export function summarizeMessage(msg: Uint8Array, mc: MessageContext = {}): Summary {
  const text = messageText(msg);
  const signIn = text !== null ? signInDomain(text) : null;
  const signInWarnings: string[] = [];
  if (signIn && mc.origin && signIn !== hostOf(mc.origin).toLowerCase())
    signInWarnings.push(
      `The message says it signs you in to ${signIn}, but ${hostOf(mc.origin)} asked for it. Do not sign unless you trust both.`
    );
  return {
    headline: signIn ? `Sign in to ${signIn}` : 'Sign a message',
    sections: [
      {
        title: 'Message',
        rows: [
          { label: text !== null ? 'Text' : 'Bytes (hex)', value: text ?? hex(msg).slice(0, 512) },
        ],
      },
    ],
    warnings: [
      ...signInWarnings,
      ...(text === null
        ? ['The message is not readable text. Only sign it if you trust this site.']
        : []),
    ],
  };
}

// ---------------------------------------------------------------- display safety

/** Bidi overrides / isolates, zero-width and other invisible format characters, C0/C1 controls (not newline). */
const HIDDEN =
  /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

/** Strips characters that can make dApp-supplied text (names, URIs, posts) display as something else. */
function cleanText(t: string): string {
  return t.replace(HIDDEN, '');
}

/** Every string of a summary cleaned; a warning is added when anything had to be removed. */
export function sanitizeSummary(s: Summary): Summary {
  let hit = false;
  const c = (t: string) => {
    const o = cleanText(t);
    if (o !== t) hit = true;
    return o;
  };
  const out: Summary = {
    headline: c(s.headline),
    sections: s.sections.map(sec => ({
      title: c(sec.title),
      rows: sec.rows.map(r => ({
        label: c(r.label),
        value: c(r.value),
        ...(r.full !== undefined ? { full: c(r.full) } : {}),
      })),
    })),
    warnings: s.warnings.map(c),
    ...(s.notes ? { notes: s.notes.map(c) } : {}),
  };
  if (hit)
    out.warnings.unshift(
      'This request contains hidden or direction-changing characters (removed above). They are used to disguise text; be careful.'
    );
  return out;
}

/** Warnings about the requesting origin itself: internationalized (punycode) host names. */
export function originWarnings(origin: string): string[] {
  let host = '';
  try {
    host = new URL(origin).hostname;
  } catch {
    return [];
  }
  return host.split('.').some(l => l.startsWith('xn--'))
    ? [
        `The site address ${host} uses international characters (punycode). Lookalike addresses are a common phishing trick: check it is the site you meant to use.`,
      ]
    : [];
}

/** The "Simulation" section of a Solana approval: your SOL balance change as the network ran it. */
export function simulationSection(err: unknown, delta: bigint | null): Section {
  const rows: Row[] = [];
  if (err) rows.push({ label: 'Result', value: 'fails' });
  else if (delta === null)
    rows.push({ label: 'Result', value: 'ran; your balance was not reported' });
  else
    rows.push({
      label: 'Your SOL balance',
      value: `${delta < 0n ? '-' : delta > 0n ? '+' : ''}${formatUnits(delta < 0n ? -delta : delta, SOL_DECIMALS, 9)} SOL`,
    });
  return { title: 'Simulation', rows };
}
