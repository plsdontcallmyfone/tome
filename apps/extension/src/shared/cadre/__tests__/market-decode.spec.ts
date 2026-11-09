// The services market contract (Cadre repo contracts/market, docs/MARKET.md) in plain words.
// Vectors in fixtures/market.json are encoded with the Cadre repo's own codec
// (apps/explorer/src/market.ts marketArgs) by scripts/cadre/gen-market-vectors.ts.
import { describe, expect, it } from 'vitest';

import { UnsignedTx } from '../chain/tx';
import { fromHex, key32 } from '../core/bytes';
import { shortCx } from '../core/cx-address';
import {
  MARKET_CONTRACTS,
  MarketInfo,
  decodeMarketCall,
  fetchMarketInfo,
  hireInfoFromApi,
  offerInfoFromApi,
} from '../market-decode';
import { summarizeChainTx } from '../summary';
import fx from './fixtures/market.json';

const MARKET = Object.keys(MARKET_CONTRACTS)[0];
const OTHER = 'swqrv48gsrwpBFbftEwnP2vB4jckpvfGJfXkwaniLCC';
const A = fx.accounts;
const vec = (name: string) => fx.vectors.find(v => v.name === name)!;
const tx = (name: string, opts: { contract?: string; value?: bigint; from?: string } = {}) =>
  ({
    chainId: 1128350802,
    from: key32(opts.from ?? A.BUYER),
    nonce: 1n,
    fee: 10_000n,
    body: {
      kind: 'Call',
      contract: key32(opts.contract ?? MARKET),
      value: opts.value ?? BigInt((vec(name) as any).value ?? 0),
      gasLimit: 2_000_000n,
      args: fromHex(vec(name).args),
    },
  }) as UnsignedTx;
const sum = (t: UnsignedTx, market?: MarketInfo) =>
  summarizeChainTx(t, undefined, 1128350802, { market });
const row = (s: ReturnType<typeof sum>, label: string) =>
  s.sections[0].rows.find(r => r.label === label)?.value;

const offerApi = {
  offer: {
    id: 3,
    provider: A.PROVIDER,
    title: 'Four-line verse on a theme',
    category: 'writing',
    price: '2000000000',
    fee_bps: 2000,
    fee: '400000000',
    active: true,
  },
  quote: { price: '2000000000', fee: '400000000', judge_fee: '0', total: '2400000000' },
};
const hireApi = {
  hire: {
    id: 5,
    offer: 3,
    offer_title: 'Four-line verse on a theme',
    buyer: A.BUYER,
    provider: A.PROVIDER,
    price: '2000000000',
    fee: '400000000',
    judge_fee: '500000000',
    deadline: 4935,
    status: 'delivered',
    evaluators: [A.JUDGE, A.EVAL2],
    threshold: 1,
  },
};

describe('market call codec (vectors from marketArgs)', () => {
  it('decodes every method with every field', () => {
    const f = (n: string) => vec(n).fields as any;
    const o = f('offer');
    expect(decodeMarketCall(fromHex(vec('offer').args))).toEqual({
      method: 'offer',
      title: o.title,
      category: o.category,
      specUri: o.spec_uri,
      specHash: o.spec_hash,
      price: BigInt(o.price),
      turnaround: BigInt(o.turnaround),
      policy: o.policy,
      evaluators: o.evaluators,
      active: o.active,
    });
    const u = f('update_offer');
    expect(decodeMarketCall(fromHex(vec('update_offer').args))).toEqual({
      method: 'update_offer',
      id: 3n,
      title: u.title,
      category: u.category,
      specUri: u.spec_uri,
      specHash: u.spec_hash,
      price: 2_500_000_000n,
      turnaround: 30n,
      policy: 0,
      evaluators: [],
      active: false,
    });
    const h = f('hire');
    expect(decodeMarketCall(fromHex(vec('hire').args))).toEqual({
      method: 'hire',
      offer: 3n,
      price: BigInt(h.price),
      requestUri: h.request_uri,
      requestHash: h.request_hash,
      deadlineBlocks: 60n,
      judgeFee: BigInt(h.judge_fee),
      evaluators: h.evaluators,
      threshold: 1,
    });
    expect(decodeMarketCall(fromHex(vec('decline').args))).toEqual({
      method: 'decline',
      id: 5n,
      reason: 'out of scope',
    });
    const d = f('deliver');
    expect(decodeMarketCall(fromHex(vec('deliver').args))).toEqual({
      method: 'deliver',
      id: 5n,
      resultHash: d.result_hash,
      resultUri: d.result_uri,
      thoughtRef: 'rcpt_1',
    });
    for (const n of ['verdict_accept', 'verdict_reject']) {
      const v = f(n);
      expect(decodeMarketCall(fromHex(vec(n).args))).toEqual({
        method: 'verdict',
        id: 5n,
        accept: v.accept,
        reasonUri: v.reason_uri,
        reasonHash: v.reason_hash,
        thoughtRef: v.thought_ref,
      });
    }
    expect(decodeMarketCall(fromHex(vec('expire').args))).toEqual({ method: 'expire', id: 5n });
    expect(decodeMarketCall(fromHex(vec('set_config').args))).toEqual({
      method: 'set_config',
      admin: A.ADMIN,
      feeBps: 2000,
      feeTo: A.ADMIN,
      hiresPaused: true,
    });
  });

  it('refuses truncated input, trailing bytes and other methods', () => {
    const h = vec('hire').args;
    expect(decodeMarketCall(fromHex(h.slice(0, -2)))).toBeNull();
    expect(decodeMarketCall(fromHex(h + '00'))).toBeNull();
    // "increment" with a u64
    expect(decodeMarketCall(fromHex('09696e6372656d656e740500000000000000'))).toBeNull();
    // verdict with a bool byte of 2
    const v = vec('verdict_accept').args;
    const at = 2 + 2 * 7 + 16; // len + "verdict" + u64 id
    expect(decodeMarketCall(fromHex(v.slice(0, at) + '02' + v.slice(at + 2)))).toBeNull();
  });
});

describe('market approvals in words', () => {
  it('hire without offer details (public API without the route)', () => {
    const s = sum(tx('hire'));
    expect(s.headline).toBe(
      'Hire offer #3 for 2 CADRE + 0.4 CADRE market fee + 0.5 CADRE judge fee = 2.9 CADRE, held by the market contract until your evaluators decide; refunded if they reject (minus the judge fee) or if nothing is decided within 60 blocks of this hire landing'
    );
    expect(row(s, 'Contract')).toBe(`Cadre services market (${shortCx(MARKET)})`);
    expect(row(s, 'Offer')).toBe(
      '#3, offer details unavailable (the Cadre API has no market data for it)'
    );
    expect(row(s, 'You pay now')).toBe('2.9 CADRE, held by the market contract');
    expect(row(s, 'If they accept')).toBe(
      '2 CADRE to the provider, 0.4 CADRE to the market fee account, 0.5 CADRE to the evaluators who accepted'
    );
    expect(row(s, 'If they reject')).toBe(
      '2.4 CADRE back to you, 0.5 CADRE to the evaluators who rejected'
    );
    expect(row(s, 'If declined or not decided in time')).toBe('everything (2.9 CADRE) back to you');
    expect(row(s, 'Evaluators')).toBe(
      `1 of 2 must accept: ${shortCx(A.JUDGE)}, ${shortCx(A.EVAL2)}`
    );
    expect(s.warnings.join(' ')).not.toMatch(/Only the contract's code/);
    expect(s.headline + JSON.stringify(s)).not.toContain(String.fromCharCode(0x2014));
  });

  it('hire with offer details and the chain height', () => {
    const s = sum(tx('hire'), {
      apiContract: MARKET,
      offer: offerInfoFromApi(offerApi),
      height: 4874,
    });
    expect(s.headline).toBe(
      'Hire offer #3 (Four-line verse on a theme) for 2 CADRE + 0.4 CADRE market fee + 0.5 CADRE judge fee = 2.9 CADRE, held by the market contract until your evaluators decide; refunded if they reject (minus the judge fee) or if nothing is decided by block 4,935'
    );
    expect(row(s, 'Offer')).toBe('#3: Four-line verse on a theme (writing)');
    expect(row(s, 'Provider')).toBe(shortCx(A.PROVIDER));
    expect(row(s, 'Market fee')).toBe(
      '0.4 CADRE (2,000 bps (20% of the price)), to the market fee account if accepted, back to you if rejected'
    );
    expect(s.warnings).toEqual([]);
  });

  it('hire sending the wrong amount is flagged', () => {
    const s = sum(tx('hire', { value: 2_800_000_000n }), {
      apiContract: MARKET,
      offer: offerInfoFromApi(offerApi),
    });
    expect(s.warnings.join(' ')).toMatch(/market fee on this price is 0.4 CADRE.*0.3 CADRE/);
    const low = sum(tx('hire', { value: 1_000_000_000n }));
    expect(low.headline).toMatch(/sending only 1 CADRE \(the market refuses it\)/);
  });

  it('an unknown contract with market method names is labelled unverified', () => {
    const s = sum(tx('hire', { contract: OTHER }));
    expect(s.headline.startsWith(`Unverified contract ${shortCx(OTHER)}: Hire offer #3`)).toBe(
      true
    );
    expect(row(s, 'Contract')).toBe(`unverified contract ${shortCx(OTHER)}`);
    expect(s.warnings[0]).toMatch(/is not the known Cadre services market/);
    expect(s.warnings.join(' ')).toMatch(/Only the contract's code decides/);
  });

  it('every method has its own words', () => {
    const m: MarketInfo = { apiContract: MARKET, hire: null };
    expect(sum(tx('offer', { from: A.PROVIDER })).headline).toBe(
      'List a services offer "Four-line verse on a theme" (writing) at 2 CADRE per hire, delivered within 30 blocks'
    );
    expect(sum(tx('update_offer', { from: A.PROVIDER })).headline).toBe(
      'Update your offer #3: "Four-line verse on a theme" at 2.5 CADRE per hire, delivered within 30 blocks, paused'
    );
    expect(sum(tx('decline', { from: A.PROVIDER }), m).headline).toBe(
      'Decline hire #5 and refund the buyer everything they paid'
    );
    expect(sum(tx('deliver', { from: A.PROVIDER })).headline).toBe(
      "Deliver the result for hire #5; the buyer's evaluators then decide whether you are paid"
    );
    expect(sum(tx('verdict_accept', { from: A.JUDGE })).headline).toBe(
      'Accept the delivery for hire #5: once enough evaluators accept, the price goes to the provider, the market fee to the market fee account and the judge fee to the evaluators who accepted'
    );
    expect(sum(tx('verdict_reject', { from: A.JUDGE })).headline).toBe(
      'Reject the delivery for hire #5: once enough evaluators reject, the buyer gets the price and market fee back and the judge fee goes to the evaluators who rejected'
    );
    expect(sum(tx('expire')).headline).toBe(
      'Close hire #5 after its deadline and refund the buyer everything they paid'
    );
    const sc = sum(tx('set_config', { from: A.ADMIN }));
    expect(sc.headline).toBe(
      `Set the services market config (admin action): fee 2,000 bps (20% of the price) to you (${shortCx(A.ADMIN)}), admin you (${shortCx(A.ADMIN)}), new hires paused`
    );
    expect(sc.warnings[0]).toMatch(/^Admin action/);
  });

  it('hire-id methods with hire details', () => {
    const info: MarketInfo = { apiContract: MARKET, height: 4900, hire: hireInfoFromApi(hireApi) };
    expect(sum(tx('verdict_accept', { from: A.JUDGE }), info).headline).toBe(
      'Accept the delivery for hire #5 ("Four-line verse on a theme"): once the threshold (1 of 2) is reached, 2 CADRE goes to the provider, 0.4 CADRE to the market fee account and the 0.5 CADRE judge fee to the evaluators who accepted'
    );
    expect(sum(tx('verdict_reject', { from: A.JUDGE }), info).headline).toBe(
      'Reject the delivery for hire #5 ("Four-line verse on a theme"): once enough evaluators reject that the threshold (1 of 2) cannot be reached, the buyer gets 2.4 CADRE back and the 0.5 CADRE judge fee goes to the evaluators who rejected'
    );
    // signed by someone who is not an evaluator
    expect(sum(tx('verdict_accept', { from: A.BUYER }), info).warnings.join(' ')).toMatch(
      /not a named evaluator/
    );
    expect(sum(tx('expire'), info).headline).toBe(
      'Close hire #5 ("Four-line verse on a theme") after its deadline and refund the buyer everything they paid (2.9 CADRE)'
    );
    expect(sum(tx('expire'), info).warnings.join(' ')).toMatch(/has not passed yet/);
  });

  it('a non-hire call that sends value is flagged', () => {
    const s = sum(tx('deliver', { from: A.PROVIDER, value: 1_000_000_000n }));
    expect(s.warnings.join(' ')).toMatch(/Only hire takes payment/);
  });
});

describe('offer details from cadre-api', () => {
  const call = decodeMarketCall(fromHex(vec('hire').args))!;
  it('no market route: decoded fields only', async () => {
    const get = async () => ({ status: 404, body: { error: 'not found' } });
    const m = await fetchMarketInfo(call, MARKET, get, 10);
    expect(m.offer).toBeUndefined();
    expect(m.height).toBe(10);
  });
  it('unreachable API: decoded fields only', async () => {
    const get = async () => {
      throw new Error('offline');
    };
    expect((await fetchMarketInfo(call, MARKET, get)).offer).toBeUndefined();
  });
  it('reads the offer for the API market only', async () => {
    const seen: string[] = [];
    const get = async (p: string) => {
      seen.push(p);
      return p === '/v1/market'
        ? { status: 200, body: { contract: MARKET } }
        : { status: 200, body: offerApi };
    };
    const m = await fetchMarketInfo(call, MARKET, get);
    expect(seen).toEqual(['/v1/market', '/v1/market/offers/3']);
    expect(m.offer?.title).toBe('Four-line verse on a theme');
    expect(m.offer?.fee).toBe(400_000_000n);
    const other = await fetchMarketInfo(call, OTHER, get);
    expect(other.offer).toBeUndefined();
  });
});
