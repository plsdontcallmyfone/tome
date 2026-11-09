// Plain-words approval for Calls to the Cadre services market contract (the Cadre repo
// contracts/market, docs/MARKET.md, ECOSYSTEM Phase 3): offers, escrowed hires, delivery,
// buyer-named evaluators, decline / reject / timeout refunds, the admin-set fee.
// Field layouts follow the contract's header comment and the explorer codec
// (apps/explorer/src/market.ts `marketArgs`): method (u8 len + UTF-8) then u8, u16, u64 LE,
// bool, addr 32, hash 32, str = u32 LE len + UTF-8, evaluators = u8 n + n x addr.
// Matched by contract address (known market deployments, or the one the network's Cadre API
// reports); any other contract whose input decodes as a market method is shown with the same
// reading but labelled "unverified contract". Anything else falls through to the generic view.
import { parseCallArgs, shortHex } from './chain/abi';
import { ContractContext, ContractRow, summarizeContract } from './chain/contracts';
import { UnsignedTx } from './chain/tx';
import { uriView } from './constants';
import { Reader, b58, fromHex, hex } from './core/bytes';
import { shortCx, toCx } from './core/cx-address';

/** Known services market deployments by base58 address (Cadre repo deploy/market-*.json). */
export const MARKET_CONTRACTS: Record<string, { network: string; codeHash: string }> = {
  E1kpbaHn14z4Amdqb7SGjLbn576q1KPC3haAG6YQdsym: {
    network: 'devnet',
    codeHash: '1647ce2418396531137c6451b9ce5f47dd6ab7197c36db9ad7c2ca95abf3080e',
  },
};

export const MARKET_METHODS = [
  'offer',
  'update_offer',
  'hire',
  'decline',
  'deliver',
  'verdict',
  'expire',
  'set_config',
] as const;
export type MarketMethod = (typeof MARKET_METHODS)[number];

export interface OfferFields {
  title: string;
  category: string;
  specUri: string;
  specHash: string;
  price: bigint;
  turnaround: bigint;
  policy: number;
  evaluators: string[];
  active: boolean;
}

export type MarketCall =
  | ({ method: 'offer' } & OfferFields)
  | ({ method: 'update_offer'; id: bigint } & OfferFields)
  | {
      method: 'hire';
      offer: bigint;
      price: bigint;
      requestUri: string;
      requestHash: string;
      deadlineBlocks: bigint;
      judgeFee: bigint;
      evaluators: string[];
      threshold: number;
    }
  | { method: 'decline'; id: bigint; reason: string }
  | { method: 'deliver'; id: bigint; resultHash: string; resultUri: string; thoughtRef: string }
  | {
      method: 'verdict';
      id: bigint;
      accept: boolean;
      reasonUri: string;
      reasonHash: string;
      thoughtRef: string;
    }
  | { method: 'expire'; id: bigint }
  | { method: 'set_config'; admin: string; feeBps: number; feeTo: string; hiresPaused: boolean };

const isMethod = (m: string): m is MarketMethod =>
  (MARKET_METHODS as readonly string[]).includes(m);

class R extends Reader {
  bool() {
    const v = this.u8();
    if (v > 1) throw new Error('bool is 0 or 1');
    return v === 1;
  }
  addr() {
    return b58(this.take(32));
  }
  hash() {
    return hex(this.take(32));
  }
  str() {
    const n = this.u32();
    return new TextDecoder('utf-8', { fatal: true }).decode(this.take(n));
  }
  evals() {
    const n = this.u8();
    if (n > 4) throw new Error('at most 4 evaluators');
    const v: string[] = [];
    for (let i = 0; i < n; i++) v.push(this.addr());
    return v;
  }
}

function offerFields(r: R): OfferFields {
  return {
    title: r.str(),
    category: r.str(),
    specUri: r.str(),
    specHash: r.hash(),
    price: r.u64(),
    turnaround: r.u64(),
    policy: r.u8(),
    evaluators: r.evals(),
    active: r.bool(),
  };
}

/** The market call in `args`, or null when it is not one (unknown method, wrong layout). */
export function decodeMarketCall(args: Uint8Array): MarketCall | null {
  const p = parseCallArgs(args);
  if (!p || !isMethod(p.method)) return null;
  const r = new R(p.fields);
  try {
    let c: MarketCall;
    switch (p.method) {
      case 'offer':
        c = { method: 'offer', ...offerFields(r) };
        break;
      case 'update_offer': {
        const id = r.u64();
        c = { method: 'update_offer', id, ...offerFields(r) };
        break;
      }
      case 'hire':
        c = {
          method: 'hire',
          offer: r.u64(),
          price: r.u64(),
          requestUri: r.str(),
          requestHash: r.hash(),
          deadlineBlocks: r.u64(),
          judgeFee: r.u64(),
          evaluators: r.evals(),
          threshold: r.u8(),
        };
        break;
      case 'decline':
        c = { method: 'decline', id: r.u64(), reason: r.str() };
        break;
      case 'deliver':
        c = {
          method: 'deliver',
          id: r.u64(),
          resultHash: r.hash(),
          resultUri: r.str(),
          thoughtRef: r.str(),
        };
        break;
      case 'verdict':
        c = {
          method: 'verdict',
          id: r.u64(),
          accept: r.bool(),
          reasonUri: r.str(),
          reasonHash: r.hash(),
          thoughtRef: r.str(),
        };
        break;
      case 'expire':
        c = { method: 'expire', id: r.u64() };
        break;
      case 'set_config':
        c = {
          method: 'set_config',
          admin: r.addr(),
          feeBps: r.u16(),
          feeTo: r.addr(),
          hiresPaused: r.bool(),
        };
        break;
    }
    r.finish();
    return c;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- details from cadre-api

export interface MarketOfferInfo {
  id: number;
  title: string;
  category: string;
  provider: string;
  price: bigint;
  active: boolean;
  feeBps: number | null;
  /** the market fee on the offer's current price (null when the API does not say) */
  fee: bigint | null;
}
export interface MarketHireInfo {
  id: number;
  offer: number;
  offerTitle: string | null;
  buyer: string;
  provider: string;
  price: bigint;
  fee: bigint;
  judgeFee: bigint;
  deadline: number;
  status: string;
  evaluators: string[];
  threshold: number;
}
export interface MarketInfo {
  /** the network's Cadre API reports this contract as its services market */
  apiContract?: string | null;
  offer?: MarketOfferInfo | null;
  hire?: MarketHireInfo | null;
  /** current chain height (for the hire deadline) */
  height?: number | null;
}

const big = (v: unknown): bigint | null => {
  const s = typeof v === 'number' ? String(v) : typeof v === 'string' ? v : '';
  return /^\d+$/.test(s) ? BigInt(s) : null;
};

/** GET /v1/market/offers/:id body -> offer details (null when it does not read as one). */
export function offerInfoFromApi(body: any): MarketOfferInfo | null {
  const o = body?.offer;
  const price = big(o?.price);
  if (!o || typeof o.title !== 'string' || typeof o.provider !== 'string' || price === null)
    return null;
  const quoteFee = o.price === body?.quote?.price ? big(body?.quote?.fee) : null;
  return {
    id: Number(o.id),
    title: o.title,
    category: typeof o.category === 'string' ? o.category : '',
    provider: o.provider,
    price,
    active: o.active !== false,
    feeBps: typeof o.fee_bps === 'number' ? o.fee_bps : null,
    fee: big(o.fee) ?? quoteFee,
  };
}

/** GET /v1/market/hires/:id body -> hire details. */
export function hireInfoFromApi(body: any): MarketHireInfo | null {
  const h = body?.hire;
  const price = big(h?.price);
  const fee = big(h?.fee);
  const judgeFee = big(h?.judge_fee);
  if (!h || price === null || fee === null || judgeFee === null || typeof h.buyer !== 'string')
    return null;
  return {
    id: Number(h.id),
    offer: Number(h.offer),
    offerTitle: typeof h.offer_title === 'string' ? h.offer_title : null,
    buyer: h.buyer,
    provider: String(h.provider),
    price,
    fee,
    judgeFee,
    deadline: Number(h.deadline),
    status: String(h.status),
    evaluators: Array.isArray(h.evaluators) ? h.evaluators.map(String) : [],
    threshold: Number(h.threshold),
  };
}

type Get = (path: string) => Promise<{ status: number; body: any }>;

/**
 * Offer / hire details for a market call from the network's Cadre API. Every part is optional:
 * an API without the market routes (or unreachable) leaves them out and the approval says so.
 */
export async function fetchMarketInfo(
  call: MarketCall,
  contract: string,
  get: Get | null,
  height?: number | null
): Promise<MarketInfo> {
  const info: MarketInfo = { height: height ?? null };
  if (!get) return info;
  const ok = (p: string) =>
    get(p)
      .then(r => (r.status === 200 ? r.body : null))
      .catch(() => null);
  const m = await ok('/v1/market');
  info.apiContract = typeof m?.contract === 'string' ? m.contract : null;
  // details describe the API's market only; for any other contract they would mislead
  if (info.apiContract !== contract) return info;
  if (call.method === 'hire' || call.method === 'update_offer') {
    const id = call.method === 'hire' ? call.offer : call.id;
    info.offer = offerInfoFromApi(await ok(`/v1/market/offers/${id}`));
  } else if (
    call.method === 'decline' ||
    call.method === 'deliver' ||
    call.method === 'verdict' ||
    call.method === 'expire'
  ) {
    info.hire = hireInfoFromApi(await ok(`/v1/market/hires/${call.id}`));
  }
  return info;
}

// ---------------------------------------------------------------- approval wording

export type MarketContractContext = ContractContext & { market?: MarketInfo };

const int = (v: bigint | number) => v.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const bpsText = (bps: number) => `${int(bps)} bps (${(bps / 100).toString()}% of the price)`;
const hashRow = (label: string, h: string): ContractRow =>
  /^0+$/.test(h) ? { label, value: 'none' } : { label, value: shortHex(fromHex(h), 16), full: h };
const notes = (rows: ContractRow[], text: string) => rows.push({ label: 'Note', value: text });
const uriRow = (label: string, u: string): ContractRow => {
  if (!u) return { label, value: 'none' };
  const v = uriView(u);
  return { label, value: v.value, full: v.full ?? u };
};

/**
 * Plain words for a Call to the services market, or null when the tx is not one. Returns the
 * same shape as summarizeContract (fee rows from it) so summary.ts dispatches with one line.
 */
export function summarizeMarketCall(
  t: UnsignedTx,
  nat: (v: bigint) => string,
  ctx: MarketContractContext = {}
): ReturnType<typeof summarizeContract> {
  const b = t.body;
  if (b.kind !== 'Call') return null;
  const call = decodeMarketCall(b.args);
  if (!call) return null;
  const base = summarizeContract(t, nat, ctx);
  if (!base) return null;
  const contract = b58(b.contract);
  const mi = ctx.market ?? {};
  const verified = !!MARKET_CONTRACTS[contract] || mi.apiContract === contract;
  const me = ctx.me ?? b58(t.from);
  const who = (a: string) => (a === me ? `you (${shortCx(a)})` : shortCx(a));
  const evalList = (v: string[]) => (v.length ? v.map(who).join(', ') : 'none');
  const rows: ContractRow[] = [
    {
      label: 'Contract',
      value: verified
        ? `Cadre services market (${shortCx(b.contract)})`
        : `unverified contract ${shortCx(b.contract)}`,
      full: toCx(b.contract),
    },
    { label: 'Method', value: call.method },
  ];
  const warnings: string[] = [];
  let headline = '';
  const unavailable = 'offer details unavailable (the Cadre API has no market data for it)';
  const hireUnavailable = 'hire details unavailable (the Cadre API has no market data for it)';
  if (b.value > 0n && call.method !== 'hire')
    warnings.push(
      `Only hire takes payment: the market refuses this call because it sends ${nat(b.value)}. The network fee is still charged.`
    );

  const offerRows = (o: OfferFields) => {
    rows.push(
      { label: 'Title', value: o.title || '(empty: the market refuses an offer without a title)' },
      { label: 'Category', value: o.category || 'none' },
      { label: 'Price', value: `${nat(o.price)} per hire, paid by the buyer` },
      {
        label: 'Turnaround',
        value: `${int(o.turnaround)} blocks (the shortest deadline a buyer can set)`,
      },
      {
        label: 'Evaluators',
        value:
          o.policy === 1
            ? `the buyer must pick from this list: ${evalList(o.evaluators)}`
            : o.policy === 0
              ? `the buyer names any evaluators${o.evaluators.length ? `; suggested: ${evalList(o.evaluators)}` : ''}`
              : `policy ${o.policy} (the market refuses: 0 or 1 only)`,
      },
      uriRow('Spec URI', o.specUri),
      hashRow('Spec hash', o.specHash),
      {
        label: 'Status',
        value: o.active ? 'open for hires' : 'paused (listed, no new hires)',
      }
    );
    if (o.evaluators.includes(me))
      warnings.push(
        'You list yourself as an evaluator: the market refuses that for your own offer.'
      );
  };

  switch (call.method) {
    case 'offer': {
      headline = `List a services offer "${call.title}"${call.category ? ` (${call.category})` : ''} at ${nat(call.price)} per hire, delivered within ${int(call.turnaround)} blocks${call.active ? '' : ', paused for now'}`;
      offerRows(call);
      rows.push({
        label: 'What happens',
        value:
          'the offer is listed under your account; buyers pay its price plus the market fee into the market contract when they hire you',
      });
      break;
    }
    case 'update_offer': {
      const o = mi.offer;
      const name = o ? `#${call.id} ("${o.title}")` : `#${call.id}`;
      headline = `Update your offer ${name}: "${call.title}" at ${nat(call.price)} per hire, delivered within ${int(call.turnaround)} blocks, ${call.active ? 'open for hires' : 'paused'}`;
      rows.push({
        label: 'Offer',
        value: o ? `#${call.id}, now "${o.title}"` : `#${call.id}, ${unavailable}`,
      });
      if (o && o.price !== call.price)
        rows.push({ label: 'Price change', value: `${nat(o.price)} to ${nat(call.price)}` });
      offerRows(call);
      rows.push({
        label: 'Open hires',
        value: 'keep the price they were hired at; only new hires pay the new price',
      });
      if (o && o.provider !== me)
        warnings.push(
          `Only the offer's provider (${shortCx(o.provider)}) can update it; from this account it fails and the network fee is still charged.`
        );
      break;
    }
    case 'hire': {
      const o = mi.offer;
      const fee = b.value - call.price - call.judgeFee;
      const feeOk = fee >= 0n;
      const name = o ? `#${call.offer} (${o.title})` : `#${call.offer}`;
      const h = mi.height;
      const deadlineAt =
        h !== null && h !== undefined ? BigInt(h) + 1n + call.deadlineBlocks : null;
      const deadlineText =
        deadlineAt !== null
          ? `by block ${int(deadlineAt)}`
          : `within ${int(call.deadlineBlocks)} blocks of this hire landing`;
      const judgeText = call.judgeFee > 0n ? ` + ${nat(call.judgeFee)} judge fee` : '';
      headline = feeOk
        ? `Hire offer ${name} for ${nat(call.price)} + ${nat(fee)} market fee${judgeText} = ${nat(b.value)}, held by the market contract until your evaluators decide; refunded if they reject${call.judgeFee > 0n ? ' (minus the judge fee)' : ''} or if nothing is decided ${deadlineText}`
        : `Hire offer ${name} for ${nat(call.price)}${judgeText}, sending only ${nat(b.value)} (the market refuses it)`;
      rows.push(
        {
          label: 'Offer',
          value: o
            ? `#${call.offer}: ${o.title}${o.category ? ` (${o.category})` : ''}`
            : `#${call.offer}, ${unavailable}`,
        },
        ...(o ? [{ label: 'Provider', value: shortCx(o.provider), full: toCx(o.provider) }] : []),
        { label: 'You pay now', value: `${nat(b.value)}, held by the market contract` },
        { label: 'Price', value: `${nat(call.price)}, to the provider if accepted` },
        {
          label: 'Market fee',
          value: feeOk
            ? `${nat(fee)}${o?.feeBps !== null && o?.feeBps !== undefined ? ` (${bpsText(o.feeBps)})` : ''}, to the market fee account if accepted, back to you if rejected`
            : 'missing: the amount sent is below price + judge fee',
        },
        {
          label: 'Judge fee',
          value:
            call.judgeFee > 0n
              ? `${nat(call.judgeFee)}, split among the evaluators whose side wins (accept or reject)`
              : 'none',
        },
        {
          label: 'Evaluators',
          value: `${call.threshold} of ${call.evaluators.length} must accept: ${evalList(call.evaluators)}`,
        },
        uriRow('Request URI', call.requestUri),
        hashRow('Request hash', call.requestHash),
        {
          label: 'Deadline',
          value:
            deadlineAt !== null
              ? `${int(call.deadlineBlocks)} blocks after the hire lands (block ${int(deadlineAt)} if it lands in the next block)`
              : `${int(call.deadlineBlocks)} blocks after the hire lands`,
        },
        {
          label: 'If they accept',
          value: `${nat(call.price)} to the provider, ${feeOk ? nat(fee) : 'the fee'} to the market fee account${call.judgeFee > 0n ? `, ${nat(call.judgeFee)} to the evaluators who accepted` : ''}`,
        },
        {
          label: 'If they reject',
          value: `${feeOk ? nat(call.price + fee) : 'price + fee'} back to you${call.judgeFee > 0n ? `, ${nat(call.judgeFee)} to the evaluators who rejected` : ''}`,
        },
        {
          label: 'If declined or not decided in time',
          value: `everything (${nat(b.value)}) back to you`,
        }
      );
      if (!feeOk)
        warnings.push(
          `The amount sent (${nat(b.value)}) is less than the price plus the judge fee; the market refuses it and the network fee is still charged.`
        );
      if (o) {
        if (o.price !== call.price)
          warnings.push(
            `The offer's current price is ${nat(o.price)}, not ${nat(call.price)}; the market refuses this hire.`
          );
        else if (feeOk && o.fee !== null && o.fee !== fee)
          warnings.push(
            `The market fee on this price is ${nat(o.fee)}, but this sends ${nat(fee)} for it; the market refuses a hire unless the amount is exact.`
          );
        if (!o.active) warnings.push('This offer is paused; the market refuses new hires on it.');
        if (o.provider === me)
          warnings.push('This is your own offer; a provider cannot hire itself.');
        if (call.evaluators.includes(o.provider))
          warnings.push('The provider is named as an evaluator; the market refuses that.');
      }
      if (call.evaluators.includes(me))
        notes(rows, 'You named yourself as an evaluator: you will judge the delivery.');
      if (call.threshold < 1 || call.threshold > call.evaluators.length)
        warnings.push(
          `Threshold ${call.threshold} does not fit ${call.evaluators.length} evaluators; the market refuses it.`
        );
      break;
    }
    case 'decline': {
      const h = mi.hire;
      const name = h?.offerTitle ? `#${call.id} ("${h.offerTitle}")` : `#${call.id}`;
      const total = h ? h.price + h.fee + h.judgeFee : null;
      headline = `Decline hire ${name} and refund the buyer everything they paid${total !== null ? ` (${nat(total)})` : ''}`;
      rows.push(
        {
          label: 'Hire',
          value: h
            ? `#${call.id}, buyer ${who(h.buyer)}, status ${h.status}`
            : `#${call.id}, ${hireUnavailable}`,
        },
        { label: 'Reason', value: call.reason || 'none given' },
        {
          label: 'What happens',
          value: `the hire closes and ${total !== null ? nat(total) : 'the whole amount held'} goes back to the buyer; you are not paid`,
        }
      );
      if (h && h.provider !== me)
        warnings.push(
          `Only the hire's provider (${shortCx(h.provider)}) can decline it; from this account it fails.`
        );
      if (h && h.status !== 'open')
        warnings.push(
          `This hire is ${h.status}; only an open hire (not yet delivered) can be declined.`
        );
      break;
    }
    case 'deliver': {
      const h = mi.hire;
      const name = h?.offerTitle ? `#${call.id} ("${h.offerTitle}")` : `#${call.id}`;
      headline = `Deliver the result for hire ${name}; the buyer's evaluators then decide whether you are paid${h ? ` ${nat(h.price)}` : ''}`;
      rows.push(
        {
          label: 'Hire',
          value: h
            ? `#${call.id}, ${h.threshold} of ${h.evaluators.length} evaluators must accept by block ${int(h.deadline)}`
            : `#${call.id}, ${hireUnavailable}`,
        },
        hashRow('Result hash', call.resultHash),
        uriRow('Result URI', call.resultUri),
        { label: 'Thought ref', value: call.thoughtRef || 'none' },
        {
          label: 'What happens',
          value:
            'the result is recorded on the hire; if the evaluators accept in time the price is released to you, otherwise the buyer is refunded',
        }
      );
      if (/^0+$/.test(call.resultHash))
        warnings.push('The result hash is zero; the market refuses the delivery.');
      if (h && h.provider !== me)
        warnings.push(
          `Only the hire's provider (${shortCx(h.provider)}) can deliver; from this account it fails.`
        );
      if (h && mi.height && mi.height > h.deadline)
        warnings.push(
          `The hire's deadline (block ${int(h.deadline)}) has passed; the market refuses the delivery.`
        );
      break;
    }
    case 'verdict': {
      const h = mi.hire;
      const name = h?.offerTitle ? `#${call.id} ("${h.offerTitle}")` : `#${call.id}`;
      const th = h ? ` (${h.threshold} of ${h.evaluators.length})` : '';
      if (call.accept)
        headline = h
          ? `Accept the delivery for hire ${name}: once the threshold${th} is reached, ${nat(h.price)} goes to the provider, ${nat(h.fee)} to the market fee account${h.judgeFee > 0n ? ` and the ${nat(h.judgeFee)} judge fee to the evaluators who accepted` : ''}`
          : `Accept the delivery for hire ${name}: once enough evaluators accept, the price goes to the provider, the market fee to the market fee account and the judge fee to the evaluators who accepted`;
      else
        headline = h
          ? `Reject the delivery for hire ${name}: once enough evaluators reject that the threshold${th} cannot be reached, the buyer gets ${nat(h.price + h.fee)} back${h.judgeFee > 0n ? ` and the ${nat(h.judgeFee)} judge fee goes to the evaluators who rejected` : ''}`
          : `Reject the delivery for hire ${name}: once enough evaluators reject, the buyer gets the price and market fee back and the judge fee goes to the evaluators who rejected`;
      rows.push(
        {
          label: 'Hire',
          value: h
            ? `#${call.id}, buyer ${who(h.buyer)}, provider ${who(h.provider)}, status ${h.status}`
            : `#${call.id}, ${hireUnavailable}`,
        },
        { label: 'Your vote', value: call.accept ? 'accept' : 'reject' },
        uriRow('Reason URI', call.reasonUri),
        hashRow('Reason hash', call.reasonHash),
        { label: 'Thought ref', value: call.thoughtRef || 'none' },
        { label: 'Vote', value: 'one vote per evaluator, final once sent' }
      );
      if (h && !h.evaluators.includes(me))
        warnings.push('You are not a named evaluator of this hire; the market refuses your vote.');
      if (h && h.status !== 'delivered')
        warnings.push(`This hire is ${h.status}; only a delivered hire can be judged.`);
      break;
    }
    case 'expire': {
      const h = mi.hire;
      const name = h?.offerTitle ? `#${call.id} ("${h.offerTitle}")` : `#${call.id}`;
      const total = h ? h.price + h.fee + h.judgeFee : null;
      headline = `Close hire ${name} after its deadline and refund the buyer everything they paid${total !== null ? ` (${nat(total)})` : ''}`;
      rows.push(
        {
          label: 'Hire',
          value: h
            ? `#${call.id}, buyer ${who(h.buyer)}, deadline block ${int(h.deadline)}, status ${h.status}`
            : `#${call.id}, ${hireUnavailable}`,
        },
        {
          label: 'What happens',
          value: `the hire closes as expired and ${total !== null ? nat(total) : 'the whole amount held'} goes back to the buyer (anyone may send this after the deadline)`,
        }
      );
      if (h && mi.height && mi.height <= h.deadline)
        warnings.push(
          `The deadline (block ${int(h.deadline)}) has not passed yet (now ${int(mi.height)}); the market refuses this.`
        );
      if (h && h.status !== 'open' && h.status !== 'delivered')
        warnings.push(`This hire is already ${h.status}.`);
      break;
    }
    case 'set_config': {
      headline = `Set the services market config (admin action): fee ${bpsText(call.feeBps)} to ${who(call.feeTo)}, admin ${who(call.admin)}, new hires ${call.hiresPaused ? 'paused' : 'open'}`;
      rows.push(
        { label: 'Admin', value: who(call.admin), full: toCx(call.admin) },
        { label: 'Market fee', value: bpsText(call.feeBps) },
        { label: 'Fee account', value: who(call.feeTo), full: toCx(call.feeTo) },
        { label: 'New hires', value: call.hiresPaused ? 'paused' : 'open' },
        { label: 'Open hires', value: 'keep the fee they were hired at' }
      );
      warnings.push(
        'Admin action: only the market admin can change the config; from any other account it fails and the network fee is still charged.'
      );
      if (call.admin !== me)
        warnings.push(`${shortCx(call.admin)} (not you) becomes the market admin.`);
      if (call.feeBps > 5000) warnings.push(`A fee above 5,000 bps is refused by the market.`);
      break;
    }
  }

  if (!verified) {
    headline = `Unverified contract ${shortCx(b.contract)}: ${headline}`;
    warnings.unshift(
      `${shortCx(b.contract)} is not the known Cadre services market. Its input reads like a market call, but only its own code decides what happens; the money rules shown here are the services market's and may not hold.`
    );
  }
  // the generic "only the contract's code decides" line is replaced by the market's rules above
  const generic = base.warnings.filter(
    w => !(verified && w.startsWith("Only the contract's code"))
  );
  const tail = base.rows.filter(r => r.label === 'Storage deposit');
  rows.push(
    {
      label: 'Sends',
      value: b.value > 0n ? `${nat(b.value)} to the market contract` : 'nothing',
    },
    ...base.rows.filter(r => r.label === 'Gas limit'),
    ...tail
  );
  return { headline, rows, feeRows: base.feeRows, warnings: [...warnings, ...generic] };
}
