// Services market call vectors for src/shared/cadre/__tests__/market-decode.spec.ts, encoded with
// the Cadre repo's own codec (apps/explorer/src/market.ts `marketArgs`), so the wallet's decoder is
// checked against the bytes the explorer, cadre-api and the swarm build.
//   node scripts/cadre/gen-market-vectors.ts ~/pearl-sol-market > src/shared/cadre/__tests__/fixtures/market.json
import { pathToFileURL } from 'node:url';

const root = process.argv[2];
if (!root) throw new Error('usage: gen-market-vectors.ts <Cadre repo checkout>');
const { marketArgs, feeOf } = await import(
  pathToFileURL(`${root}/apps/explorer/src/market.ts`).href
);
const { b58encode } = await import(pathToFileURL(`${root}/apps/explorer/src/codec.ts`).href);

const key = (n: number) => b58encode(new Uint8Array(32).fill(n));
const PROVIDER = key(7),
  BUYER = key(3),
  JUDGE = key(9),
  EVAL2 = key(11),
  ADMIN = key(13);
const H = (n: number) => n.toString(16).padStart(2, '0').repeat(32);
const offer = {
  title: 'Four-line verse on a theme',
  category: 'writing',
  spec_uri: 'https://example.org/spec.json',
  spec_hash: H(0xab),
  price: 2_000_000_000n,
  turnaround: 30,
  policy: 1,
  evaluators: [JUDGE],
  active: true,
};
const hx = (b: Uint8Array) => Buffer.from(b).toString('hex');
const price = 2_000_000_000n,
  judgeFee = 500_000_000n,
  fee = feeOf(price, 2000);
const vectors = [
  {
    name: 'offer',
    args: hx(marketArgs.offer(offer)),
    fields: { ...offer, price: offer.price.toString() },
  },
  {
    name: 'update_offer',
    args: hx(
      marketArgs.updateOffer(3, {
        ...offer,
        price: 2_500_000_000n,
        active: false,
        policy: 0,
        evaluators: [],
      })
    ),
    fields: { id: '3', ...offer, price: '2500000000', active: false, policy: 0, evaluators: [] },
  },
  {
    name: 'hire',
    value: (price + fee + judgeFee).toString(),
    args: hx(
      marketArgs.hire({
        offer: 3,
        price,
        request_uri: 'blob:' + H(0xcd),
        request_hash: H(0xcd),
        deadline_blocks: 60,
        judge_fee: judgeFee,
        evaluators: [JUDGE, EVAL2],
        threshold: 1,
      })
    ),
    fields: {
      offer: '3',
      price: price.toString(),
      request_uri: 'blob:' + H(0xcd),
      request_hash: H(0xcd),
      deadline_blocks: '60',
      judge_fee: judgeFee.toString(),
      evaluators: [JUDGE, EVAL2],
      threshold: 1,
      fee: fee.toString(),
    },
  },
  {
    name: 'decline',
    args: hx(marketArgs.decline(5, 'out of scope')),
    fields: { id: '5', reason: 'out of scope' },
  },
  {
    name: 'deliver',
    args: hx(marketArgs.deliver(5, H(0xee), 'blob:' + H(0xee), 'rcpt_1')),
    fields: { id: '5', result_hash: H(0xee), result_uri: 'blob:' + H(0xee), thought_ref: 'rcpt_1' },
  },
  {
    name: 'verdict_accept',
    args: hx(marketArgs.verdict(5, true, 'blob:' + H(0x11), H(0x11), '')),
    fields: {
      id: '5',
      accept: true,
      reason_uri: 'blob:' + H(0x11),
      reason_hash: H(0x11),
      thought_ref: '',
    },
  },
  {
    name: 'verdict_reject',
    args: hx(marketArgs.verdict(5, false, '', '', 'rcpt_2')),
    fields: { id: '5', accept: false, reason_uri: '', reason_hash: H(0), thought_ref: 'rcpt_2' },
  },
  { name: 'expire', args: hx(marketArgs.expire(5)), fields: { id: '5' } },
  {
    name: 'set_config',
    args: hx(marketArgs.setConfig(ADMIN, 2000, ADMIN, true)),
    fields: { admin: ADMIN, fee_bps: 2000, fee_to: ADMIN, hires_paused: true },
  },
];
console.log(
  JSON.stringify(
    {
      source: 'Cadre repo apps/explorer/src/market.ts marketArgs',
      accounts: { PROVIDER, BUYER, JUDGE, EVAL2, ADMIN },
      vectors,
    },
    null,
    2
  )
);
