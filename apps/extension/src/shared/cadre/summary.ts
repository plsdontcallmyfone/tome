// Human-readable decode of what a user is about to sign. Shown in approval popups.
import {
  PUMP_AMM_PROGRAM,
  PUMP_PROGRAM,
  decodeCadreIx,
  describeCadreAuth,
  isCadreAuthText,
  parseCadreAuth,
  x402PaymentRows,
} from './cadre-decode';
import { summarizeContract } from './chain/contracts';
import { DmSummaryOptions, summarizeDm } from './chain/dm';
import { RESERVED } from './chain/messages';
import { summarizeSocial } from './chain/social';
import { UnsignedTx } from './chain/tx';
import {
  NATIVE_DECIMALS,
  SOL_DECIMALS,
  SPL_DECIMALS,
  TOKEN_SYMBOL,
  formatUnits,
  short,
  uriView,
} from './constants';
import { b58, equal, fromUtf8, hex } from './core/bytes';
import { shortCx, toCx } from './core/cx-address';
import { decodeMandateIx } from './mandate-decode';
import { MarketContractContext, summarizeMarketCall } from './market-decode';
import { disc } from './solana/programs';
import {
  ATA_PROGRAM,
  COMPUTE_BUDGET,
  ParsedMessage,
  SYSTEM_PROGRAM,
  TOKEN_2022,
  TOKEN_PROGRAM,
  isWritableIndex,
} from './solana/tx';
import { decodePumpTradeIx, describeReceipt, describeSovereignSpec } from './trade-decode';

interface Row {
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

const nat = (v: bigint) => `${formatUnits(v, NATIVE_DECIMALS, 9)} ${TOKEN_SYMBOL}`;
const addr = (b: Uint8Array): Row['value'] => {
  if (equal(b, RESERVED.escrow)) return 'bridge escrow';
  if (equal(b, RESERVED.pool)) return 'mining pool';
  return shortCx(b);
};

export function summarizeChainTx(
  t: UnsignedTx,
  me?: string,
  expectChainId?: number,
  contractCtx?: MarketContractContext,
  dmCtx?: Omit<DmSummaryOptions, 'from'>
): Summary {
  const warnings: string[] = [];
  const notes: string[] = [];
  if (me && b58(t.from) !== me)
    warnings.push(`Signer ${shortCx(t.from)} is not the connected account.`);
  if (expectChainId !== undefined && t.chainId !== expectChainId)
    warnings.push(`Chain id ${t.chainId} does not match this network (${expectChainId}).`);
  const head: Row[] = [
    { label: 'From', value: shortCx(t.from), full: toCx(t.from) },
    { label: 'Nonce', value: t.nonce.toString() },
    { label: 'Network fee', value: nat(t.fee) },
    { label: 'Chain id', value: t.chainId.toString() },
  ];
  const b = t.body;
  let headline: string = b.kind;
  const rows: Row[] = [];
  switch (b.kind) {
    case 'Transfer':
      headline = `Send ${nat(b.amount)}`;
      rows.push(
        { label: 'To', value: addr(b.to), full: toCx(b.to) },
        { label: 'Amount', value: nat(b.amount) }
      );
      break;
    case 'RegisterAgent': {
      headline = `Register agent "${b.name}"`;
      const u = uriView(b.uri);
      rows.push(
        { label: 'Agent card URI', value: u.value, full: u.full ?? (b.uri || undefined) },
        { label: 'Name', value: b.name }
      );
      notes.push(
        b.uri
          ? `Agent card: ${b.uri}. Sites and other agents read this card as the agent's public profile.`
          : 'No agent card URI: the agent has a name only.'
      );
      if (/^http:\/\//i.test(b.uri))
        warnings.push(
          'The agent card URI uses plain http; anyone on the path can change what it serves.'
        );
      break;
    }
    case 'PostJob':
      headline = `Post a job paying ${nat(b.workerPay)}`;
      rows.push(
        { label: 'Worker pay (escrowed)', value: nat(b.workerPay) },
        { label: 'Protocol fee (to pool, not refunded)', value: nat(b.protocolFee) },
        { label: 'Shape', value: `${b.m} x ${b.n}, k ${b.k}` },
        { label: 'Deadline height', value: b.deadlineHeight.toString() },
        { label: 'Max blocks', value: b.maxBlocks.toString() },
        { label: 'Evaluators', value: `${b.threshold} of ${b.evaluators.length}` },
        { label: 'Data', ...uriView(b.dataUri) },
        { label: 'hash_a', value: short(hex(b.hashA), 8), full: hex(b.hashA) },
        { label: 'hash_b', value: short(hex(b.hashB), 8), full: hex(b.hashB) }
      );
      break;
    case 'SubmitResult':
      headline = 'Deliver a job result';
      rows.push(
        { label: 'Job', value: short(hex(b.jobId), 8), full: hex(b.jobId) },
        { label: 'Result hash', value: short(hex(b.resultHash), 8) },
        { label: 'URI', ...uriView(b.uri) }
      );
      break;
    case 'CompleteJob':
      headline = 'Complete a job';
      rows.push(
        { label: 'Job', value: short(hex(b.jobId), 8), full: hex(b.jobId) },
        { label: 'Evaluator signatures', value: b.sigs.length.toString() }
      );
      break;
    case 'ExpireJob':
      headline = 'Expire a job';
      rows.push({ label: 'Job', value: short(hex(b.jobId), 8), full: hex(b.jobId) });
      break;
    case 'BridgeUnlock':
      headline = 'Bridge unlock (relayer)';
      rows.push(
        { label: 'Recipient', value: addr(b.recipient) },
        { label: 'Amount', value: `${formatUnits(b.amountSpl, SPL_DECIMALS)} ${TOKEN_SYMBOL}` },
        { label: 'Native nonce', value: b.solanaNonce.toString() }
      );
      break;
    case 'BridgeLock':
      headline = `Bridge ${nat(b.amount)} to Native`;
      rows.push(
        {
          label: 'Native recipient',
          value: short(b58(b.solanaRecipient), 6),
          full: b58(b.solanaRecipient),
        },
        { label: 'Amount', value: nat(b.amount) }
      );
      if (b.amount % 1000n !== 0n)
        warnings.push('Amount is not a multiple of 1000 base units; the node will refuse it.');
      break;
    case 'SetRoute': {
      const pct = `${(b.routeBps / 100).toFixed(2)}%`;
      const noRelease = b.releaseKey.every(x => x === 0);
      headline = `Set a payout lien: ${pct} of income`;
      rows.push(
        {
          label: 'Paid to (Native)',
          value: short(b58(b.solanaRecipient), 6),
          full: b58(b.solanaRecipient),
        },
        { label: 'Share of income', value: pct },
        { label: 'Until height', value: b.untilHeight.toString() },
        { label: 'Cap', value: nat(b.cap) },
        {
          label: 'Release key',
          value: noRelease ? 'none (cannot be cleared early)' : shortCx(b.releaseKey),
          full: noRelease ? undefined : toCx(b.releaseKey),
        }
      );
      warnings.push(
        'While the lien is active, this share of your mining rewards, job pay and job refunds goes to the recipient. You cannot shorten or cancel it yourself.'
      );
      break;
    }
    case 'ClearRoute':
      headline = 'Clear a payout lien';
      rows.push(
        { label: 'Account', value: shortCx(b.account), full: toCx(b.account) },
        { label: 'Lien nonce', value: b.routeNonce.toString() }
      );
      break;
    case 'RejectResult':
      headline = `Reject a job delivery (${b.sigs.length} evaluator signature${b.sigs.length === 1 ? '' : 's'})`;
      rows.push(
        { label: 'Job', value: short(hex(b.jobId), 8), full: hex(b.jobId) },
        { label: 'Deliverer', value: shortCx(b.deliverer), full: toCx(b.deliverer) },
        { label: 'Result hash', value: short(hex(b.resultHash), 8), full: hex(b.resultHash) }
      );
      warnings.push(
        'The job reopens and this rejection is recorded against the deliverer on chain.'
      );
      break;
    case 'SetProfile':
    case 'OperatorLink':
    case 'Post':
    case 'React':
    case 'Follow': {
      const rc = b.kind === 'Post' && b.postKind === 0 ? describeReceipt(b.body) : null;
      const sm = rc
        ? { ...rc, warnings: ['Posts are public and permanent on the Cadre chain.'] }
        : summarizeSocial(b, nat);
      if (rc) notes.push(...rc.notes);
      if (sm) {
        headline = sm.headline;
        rows.push(...sm.rows);
        warnings.push(...sm.warnings);
      }
      break;
    }
    case 'DeployCode':
    case 'Instantiate':
    case 'Call':
    case 'Migrate':
    case 'SetContractAdmin': {
      const sm =
        summarizeMarketCall(t, nat, { me, ...contractCtx }) ??
        summarizeContract(t, nat, { me, ...contractCtx });
      if (sm) {
        headline = sm.headline;
        rows.push(...sm.rows);
        warnings.push(...sm.warnings);
        // the fee rows replace the plain fee line: the gas part is refunded for unused gas
        head.splice(2, 1, ...sm.feeRows);
      }
      break;
    }
    case 'SendMessage':
    case 'ReclaimMessage':
    case 'SetConsent':
    case 'ChannelConfig':
    case 'ChannelMember':
    case 'ChannelKey': {
      const sm = summarizeDm(b, nat, { ...dmCtx, from: t.from });
      headline = sm.headline;
      rows.push(...sm.rows);
      warnings.push(...sm.warnings);
      break;
    }
    case 'AdminConfig':
      headline = `Admin config key ${b.key}`;
      rows.push(
        { label: 'Key', value: b.key.toString() },
        { label: 'Value', value: short(hex(b.value), 12) }
      );
      warnings.push('Admin-only transaction.');
      break;
  }
  return {
    headline,
    sections: [
      { title: 'Action', rows },
      { title: 'Transaction', rows: head },
    ],
    warnings,
    notes,
  };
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
const startsWith = (d: Uint8Array, p: Uint8Array) =>
  d.length >= p.length && p.every((x, i) => d[i] === x);

export function summarizeSolanaTx(
  m: ParsedMessage,
  opts: {
    me?: string;
    bridge?: string;
    storefront?: string;
    reserve?: string;
    mintDecimals?: number;
    /** the network's CADRE mint (base58): another pump coin is then named by its mint */
    cadreMint?: string;
  }
): Summary {
  const warnings: string[] = [];
  const keys = m.staticKeys;
  const key = (i: number) => (i < keys.length ? b58(keys[i]) : `lookup #${i - keys.length}`);
  const payer = b58(keys[0]);
  // x402 payment (cadre-api /v1/inference/x402/payment-tx): the pay-to wallet is the fee
  // payer and co-signs at settlement; the only transfer is from you to it
  const x402 = x402Payment(m, opts.me);
  if (opts.me && payer !== opts.me && !x402)
    warnings.push(`Fee payer is ${short(payer)}, not you.`);
  if (m.lookups.length)
    warnings.push(
      `Uses ${m.lookups.length} address lookup table(s); some accounts are not shown by address.`
    );
  const names: Record<string, string> = { ...KNOWN };
  if (opts.bridge) names[opts.bridge] = 'Bridge';
  if (opts.storefront) names[opts.storefront] = 'Storefront';
  if (opts.reserve) names[opts.reserve] = 'Reserve';
  names[PUMP_PROGRAM] = 'Launch curve';
  names[PUMP_AMM_PROGRAM] = 'AMM pool';
  let cadreHeadline: string | null = null;
  const notes: string[] = [];
  const sections: Section[] = [];
  let headline = 'Native transaction';
  let solOut = 0n;
  const unknown = new Set<string>();
  m.instructions.forEach((ix, n) => {
    const prog = key(ix.programIdIndex);
    const d = ix.data;
    const rows: Row[] = [];
    let title = `${names[prog] ?? short(prog)} instruction`;
    const acc = (j: number) => key(ix.accounts[j]);
    const cadre =
      decodePumpTradeIx(prog, d, acc, opts) ??
      decodeCadreIx(prog, d, opts) ??
      decodeMandateIx(prog, d, acc, opts.me);
    if (cadre) {
      title = cadre.title;
      rows.push(...cadre.rows);
      warnings.push(...cadre.warnings);
      cadreHeadline ??= cadre.headline;
    } else if (prog === b58(SYSTEM_PROGRAM) && d.length >= 12 && u32At(d, 0) === 2) {
      const lamports = u64At(d, 4);
      title = 'Send native coin';
      rows.push(
        { label: 'From', value: short(acc(0), 6) },
        { label: 'To', value: short(acc(1), 6), full: acc(1) },
        { label: 'Amount', value: `${formatUnits(lamports, SOL_DECIMALS, 9)} native coin` }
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
            value: `${formatUnits(u64At(d, 4), SOL_DECIMALS, 9)} native coin`,
          },
          { label: 'Owner program', value: short(b58(d.subarray(20, 52)), 6) }
        );
        if (mine(0)) solOut += u64At(d, 4);
      } else if (op === 11 && d.length >= 12) {
        title = 'Send native coin (from a seed account)';
        rows.push(
          { label: 'From', value: short(acc(0), 6), full: acc(0) },
          { label: 'To', value: short(acc(2), 6), full: acc(2) },
          { label: 'Amount', value: `${formatUnits(u64At(d, 4), SOL_DECIMALS, 9)} native coin` }
        );
      } else if (op === 5 || op === 7) {
        title = op === 5 ? 'Withdraw from a nonce account' : 'Change nonce account authority';
        warnings.push(
          op === 5
            ? 'Moves native coin out of a durable nonce account.'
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
    } else if (opts.bridge && prog === opts.bridge && startsWith(d, disc('deposit'))) {
      const amount = `${formatUnits(u64At(d, 8), opts.mintDecimals ?? SPL_DECIMALS)} ${TOKEN_SYMBOL}`;
      title = 'Bridge to agent chain';
      headline = `Bridge ${amount} to the agent chain`;
      rows.push(
        { label: 'Amount', value: amount },
        {
          label: 'Chain recipient',
          value: shortCx(d.subarray(16, 48)),
          full: toCx(d.subarray(16, 48)),
        }
      );
    } else if (opts.storefront && prog === opts.storefront && startsWith(d, disc('open_order'))) {
      title = 'Open storefront order';
      rows.push(
        { label: 'Draft id', value: u64At(d, 8).toString() },
        {
          label: 'Agent-chain poster',
          value: shortCx(d.subarray(16, 48)),
          full: toCx(d.subarray(16, 48)),
        },
        { label: 'Shape', value: `${u32At(d, 48)} x ${u32At(d, 52)}, k ${u32At(d, 56)}` }
      );
    } else if (
      opts.storefront &&
      prog === opts.storefront &&
      (startsWith(d, disc('buy_job')) || startsWith(d, disc('buy_job_amm')))
    ) {
      title = startsWith(d, disc('buy_job')) ? 'Buy job (curve)' : 'Buy job (pool)';
      headline = 'Buy an AI job';
      rows.push(
        { label: 'Pay', value: `${formatUnits(u64At(d, 16), SOL_DECIMALS)} native coin` },
        { label: 'Min tokens out', value: formatUnits(u64At(d, 24), SPL_DECIMALS) },
        { label: 'Bridge nonce', value: u64At(d, 8).toString() }
      );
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
  if (x402) {
    headline = `Pay ${formatUnits(x402.lamports, SOL_DECIMALS, 9)} native coin for AI credit (x402)`;
    sections.unshift({ title: 'x402 payment', rows: x402PaymentRows(x402.lamports, payer) });
    notes.push(
      'Partial signature: the storefront adds its fee-payer signature when it settles the payment, then credits your prepaid AI balance.'
    );
  } else if (cadreHeadline && headline === 'Native transaction') headline = cadreHeadline;
  if (solOut > 0n && headline === 'Native transaction')
    headline = `Send ${formatUnits(solOut, SOL_DECIMALS, 9)} native coin`;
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

/** One System transfer from `me` to the fee payer (plus compute budget only), signed by both. */
export function x402Payment(m: ParsedMessage, me?: string): { lamports: bigint } | null {
  if (!me || m.header.numRequiredSignatures !== 2) return null;
  const keys = m.staticKeys;
  if (b58(keys[0]) === me || b58(keys[1]) !== me) return null;
  let found: bigint | null = null;
  for (const ix of m.instructions) {
    const prog = ix.programIdIndex < keys.length ? b58(keys[ix.programIdIndex]) : '';
    if (prog === b58(COMPUTE_BUDGET)) continue;
    const d = ix.data;
    if (prog !== b58(SYSTEM_PROGRAM) || d.length !== 12 || u32At(d, 0) !== 2 || found !== null)
      return null;
    if (ix.accounts[0] !== 1 || ix.accounts[1] !== 0) return null;
    found = u64At(d, 4);
  }
  return found === null ? null : { lamports: found };
}

/** Who asked for a message signature: the requesting origin and the Cadre origins of the network. */
interface MessageContext {
  origin?: string;
  /** origins of this network's Cadre site and Cadre API (requests from them are expected) */
  cadreOrigins?: string[];
}

/** Origins of the network's Cadre site and API; on a network without a site, local dev hosts too. */
export function cadreOriginsOf(net: { cadreApi?: string; siteUrl?: string }): string[] {
  const out: string[] = [];
  for (const u of [net.cadreApi, net.siteUrl]) {
    try {
      if (u) out.push(new URL(u).origin);
    } catch {
      /* not a URL */
    }
  }
  return out;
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

/**
 * Why a cadre-auth (v1 or v2) request must not be signed for this origin, or null. Creating an API key
 * gives the requesting site a long-lived key that spends this wallet's prepaid AI balance, so
 * only the network's own Cadre site or API may ask for one (the wallet's AI keys page creates
 * keys itself, without a dApp).
 */
export function cadreAuthRefusal(text: string, mc: MessageContext): string | null {
  const a = parseCadreAuth(text);
  if (!a || !mc.origin) return null;
  const createKey = a.method === 'POST' && /^\/v1\/keys\/?$/.test(a.path);
  if (!createKey) return null;
  if ((mc.cadreOrigins ?? []).includes(mc.origin)) return null;
  return `refused: ${hostOf(mc.origin)} asked for an AI gateway API key bound to this wallet; only this network's Cadre site can ask for one (create keys on the wallet's AI keys page)`;
}

export function summarizeMessage(msg: Uint8Array, mc: MessageContext = {}): Summary {
  let text: string | null = null;
  try {
    const t = fromUtf8(msg);
    if (!/[\u0000-\u0008\u000e-\u001f]/.test(t)) text = t;
  } catch {
    /* binary */
  }
  const spec = text !== null ? describeSovereignSpec(text) : null;
  if (spec)
    return {
      headline: spec.headline,
      sections: [
        { title: 'Agent', rows: spec.rows },
        { title: 'Message', rows: [{ label: 'Text', value: text! }] },
      ],
      warnings: spec.warnings,
      notes: spec.notes,
    };
  if (text !== null && isCadreAuthText(text)) {
    const a = parseCadreAuth(text);
    if (a) {
      const v = describeCadreAuth(a);
      const warnings = [...v.warnings];
      if (mc.origin && !(mc.cadreOrigins ?? []).includes(mc.origin))
        warnings.unshift(
          `${hostOf(mc.origin)} is not this network's Cadre site or API. Signing lets that site make this request as you and spend your prepaid AI balance.`
        );
      return {
        headline: v.headline,
        sections: [{ title: 'AI gateway request', rows: v.rows }],
        warnings,
        notes: [v.note],
      };
    }
  }
  const signIn = text !== null ? signInDomain(text) : null;
  const signInWarnings: string[] = [];
  if (signIn && mc.origin && signIn !== hostOf(mc.origin).toLowerCase())
    signInWarnings.push(
      `The message says it signs you in to ${signIn}, but ${hostOf(mc.origin)} asked for it. Do not sign unless you trust both.`
    );
  return {
    headline: 'Sign a message',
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
      label: 'Your native coin balance',
      value: `${delta < 0n ? '-' : delta > 0n ? '+' : ''}${formatUnits(delta < 0n ? -delta : delta, SOL_DECIMALS, 9)} native coin`,
    });
  return { title: 'Simulation', rows };
}
