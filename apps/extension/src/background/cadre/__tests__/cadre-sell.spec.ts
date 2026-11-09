// CADRE -> SOL sell (cadre.ts checkPumpSellTx, sellPrepare), the AI keys list from the
// gateway (ai.ts aiKeys, GET /v1/keys wallet-signed) and Jobs I evaluate from the Cadre API's
// evaluator index (cadre.ts evaluatorJobs). The sell txs here have the account lists cadre-api
// builds (services/cadre-api/src/sol.ts pumpSellV3Ix / ammSellV2Ix, compared there with
// pump-sdk and pump-swap-sdk).
import { ed25519 } from '@noble/curves/ed25519';
import {
  ComputeBudgetProgram,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from '@solana/web3.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { decodeCadreIx } from '@shared/cadre/cadre-decode';
import { b58, b64, concat, u64, utf8 } from '@shared/cadre/core/bytes';
import { LOCALNET } from '@shared/cadre/networks';
import { disc } from '@shared/cadre/solana/programs';
import { TOKEN_2022, TOKEN_PROGRAM, WSOL, ata, pk } from '@shared/cadre/solana/tx';

const seed = new Uint8Array(32).fill(31);
const ME = b58(ed25519.getPublicKey(seed));
const OTHER_SEED = new Uint8Array(32).fill(32);
const OTHER = b58(ed25519.getPublicKey(OTHER_SEED));
const MINT = new PublicKey(new Uint8Array(32).fill(3)).toBase58();
const PUMP = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
const AMM = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const ATA_P = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
const BASE = 'http://cadre.test';

const local: Record<string, any> = {};
vi.mock('../store', () => ({
  getLocal: async (k: string) => local[k],
  setLocal: async (o: Record<string, unknown>) => Object.assign(local, o),
}));
vi.mock('../wallet', () => ({
  ctx: async () => ({ net: { ...LOCALNET, cadreApi: `${BASE}/` } }),
  bridgeConfig: async () => ({ cfg: { mint: pk(MINT) }, decimals: 6 }),
  prepareChainTx: async () => ({}),
  sendChainTx: async () => 'f'.repeat(64),
  recordActivity: async () => {},
}));
vi.mock('../keyring', () => ({
  seedFor: async (a: string) => (a === OTHER ? OTHER_SEED : seed),
  publicAccounts: async () => [
    { id: 'd:0', address: ME },
    { id: 'd:1', address: OTHER },
  ],
}));

const { checkPumpSellTx, sellPrepare, evaluatorJobs } = await import('../cadre');
const { aiKeys, cadreAuthText } = await import('../ai');

type Handler = (url: string, init: RequestInit) => [number, unknown];
const stub = (h: Handler) => {
  const calls: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const [status, body] = h(url, init);
    return new Response(JSON.stringify(body), { status });
  });
  return calls;
};
afterEach(() => vi.unstubAllGlobals());

const me = new PublicKey(ME);
const key = (n: number) => new PublicKey(new Uint8Array(32).fill(n));
const ro = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: false });
const rw = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: true });
const wsol = new PublicKey(b58(ata(pk(ME), WSOL, TOKEN_PROGRAM)));
const myTokens = new PublicKey(b58(ata(pk(ME), pk(MINT), TOKEN_2022)));

/** pump sell_v3: the 17 accounts of pumpV3Keys (mint 1, user 8, user token account 9). */
function curveSellIx(
  amount: bigint,
  minOut: bigint,
  o: { user?: PublicKey; from?: PublicKey; mint?: string; name?: string } = {}
) {
  const u = o.user ?? me;
  const keys = [
    ro(key(40)),
    ro(new PublicKey(o.mint ?? MINT)),
    ro(new PublicKey(WSOL)),
    ro(new PublicKey(TOKEN_2022)),
    ro(new PublicKey(TOKEN_PROGRAM)),
    rw(key(41)),
    rw(key(42)),
    rw(key(43)),
    { pubkey: u, isSigner: true, isWritable: true },
    rw(o.from ?? myTokens),
    rw(wsol),
    rw(key(44)),
    ro(key(45)),
    rw(key(46)),
    ro(SystemProgram.programId),
    ro(key(47)),
    ro(new PublicKey(PUMP)),
  ];
  return new TransactionInstruction({
    programId: new PublicKey(PUMP),
    keys,
    data: Buffer.from(concat(disc(o.name ?? 'sell_v3'), u64(amount), u64(minOut))),
  });
}
/** PumpSwap sell_v2: ammV2Keys (pool 0, user 1, base mint 3, quote mint 4, user base 5, user quote 6). */
function ammSellIx(amount: bigint, minOut: bigint, o: { quoteTo?: PublicKey } = {}) {
  const keys = [
    rw(key(50)),
    { pubkey: me, isSigner: true, isWritable: true },
    ro(key(51)),
    ro(new PublicKey(MINT)),
    ro(new PublicKey(WSOL)),
    rw(myTokens),
    rw(o.quoteTo ?? wsol),
    rw(key(52)),
    rw(key(53)),
    ro(new PublicKey(TOKEN_2022)),
    ro(new PublicKey(TOKEN_PROGRAM)),
    ro(SystemProgram.programId),
    rw(key(54)),
    ro(key(55)),
    rw(key(56)),
    ro(key(57)),
    ro(new PublicKey(AMM)),
  ];
  return new TransactionInstruction({
    programId: new PublicKey(AMM),
    keys,
    data: Buffer.from(concat(disc('sell_v2'), u64(amount), u64(minOut))),
  });
}
const wsolAtaIx = (owned = wsol) =>
  new TransactionInstruction({
    programId: new PublicKey(ATA_P),
    keys: [
      { pubkey: me, isSigner: true, isWritable: true },
      rw(owned),
      ro(me),
      ro(new PublicKey(WSOL)),
      ro(SystemProgram.programId),
      ro(new PublicKey(TOKEN_PROGRAM)),
    ],
    data: Buffer.from([1]),
  });
const closeWsolIx = (dest = me) =>
  new TransactionInstruction({
    programId: new PublicKey(TOKEN_PROGRAM),
    keys: [rw(wsol), rw(dest), { pubkey: me, isSigner: true, isWritable: false }],
    data: Buffer.from([9]),
  });
function tx(ixs: TransactionInstruction[], payer = me) {
  const t = new Transaction({ feePayer: payer, recentBlockhash: b58(new Uint8Array(32).fill(4)) });
  t.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ...ixs);
  return b64(t.serialize({ requireAllSignatures: false, verifySignatures: false }));
}

describe('checkPumpSellTx (cadre-api /v1/tx/pump-sell)', () => {
  it('accepts the curve sell_v3 shape and reads the minimum SOL out from the instruction', () => {
    const r = checkPumpSellTx(tx([curveSellIx(5_000_000n, 123_456n)]), ME, 5_000_000n, MINT);
    expect(r.venue).toBe('curve');
    expect(r.minSolOut).toBe(123_456n);
  });
  it('accepts the PumpSwap shape: own wSOL account, sell_v2, unwrap to self', () => {
    const r = checkPumpSellTx(
      tx([wsolAtaIx(), ammSellIx(7_000_000n, 9_999n), closeWsolIx()]),
      ME,
      7_000_000n,
      MINT
    );
    expect(r.venue).toBe('pumpswap');
    expect(r.minSolOut).toBe(9_999n);
  });
  it('refuses another fee payer or a second signer', () => {
    expect(() => checkPumpSellTx(tx([curveSellIx(1n, 1n)], key(9)), ME, 1n, MINT)).toThrow(
      /fee payer/
    );
    expect(() =>
      checkPumpSellTx(tx([curveSellIx(1n, 1n, { user: key(9) })]), ME, 1n, MINT)
    ).toThrow(/more signers/);
  });
  it('refuses a different amount, another mint, or tokens taken from another account', () => {
    expect(() => checkPumpSellTx(tx([curveSellIx(2n, 1n)]), ME, 1n, MINT)).toThrow(
      /different amount/
    );
    expect(() =>
      checkPumpSellTx(tx([curveSellIx(1n, 1n, { mint: key(12).toBase58() })]), ME, 1n, MINT)
    ).toThrow(/mint/);
    expect(() =>
      checkPumpSellTx(tx([curveSellIx(1n, 1n, { from: key(13) })]), ME, 1n, MINT)
    ).toThrow(/not yours/);
  });
  it('refuses SOL paid elsewhere, any SOL transfer, a foreign close, two sells, a buy', () => {
    expect(() =>
      checkPumpSellTx(tx([wsolAtaIx(), ammSellIx(1n, 1n, { quoteTo: key(14) })]), ME, 1n, MINT)
    ).toThrow(/wrapped-coin|coin wrap/);
    const transfer = SystemProgram.transfer({ fromPubkey: me, toPubkey: key(15), lamports: 1 });
    expect(() => checkPumpSellTx(tx([curveSellIx(1n, 1n), transfer]), ME, 1n, MINT)).toThrow(
      /unexpected program/
    );
    expect(() =>
      checkPumpSellTx(tx([wsolAtaIx(), ammSellIx(1n, 1n), closeWsolIx(key(16))]), ME, 1n, MINT)
    ).toThrow(/closing your wrapped-coin/);
    expect(() =>
      checkPumpSellTx(tx([wsolAtaIx(key(17)), curveSellIx(1n, 1n)]), ME, 1n, MINT)
    ).toThrow(/token account other than/);
    expect(() =>
      checkPumpSellTx(tx([curveSellIx(1n, 1n), curveSellIx(1n, 1n)]), ME, 1n, MINT)
    ).toThrow(/more than one/);
    expect(() =>
      checkPumpSellTx(tx([curveSellIx(1n, 1n, { name: 'buy_exact_quote_in_v3' })]), ME, 1n, MINT)
    ).toThrow(/not a sell/);
    expect(() => checkPumpSellTx(tx([]), ME, 1n, MINT)).toThrow(/no pool sell/);
  });
  it('the approval decoder names sell_v2 and sell_v3', () => {
    const d = decodeCadreIx(PUMP, Uint8Array.from(curveSellIx(1_000_000n, 5n).data), {});
    expect(d?.title).toMatch(/^Sell CADRE/);
    expect(d?.rows[1]).toEqual({ label: 'Min native coin out', value: '0.000000005 native coin' });
    expect(decodeCadreIx(AMM, Uint8Array.from(ammSellIx(1n, 1n).data), {})?.title).toMatch(
      /AMM pool/
    );
  });
});

describe('sellPrepare', () => {
  it('posts {seller, amount_spl, slippage_bps} and returns the checked minimum', async () => {
    const calls = stub(url => {
      if (url.endsWith('/v1/tx/pump-sell'))
        return [
          200,
          {
            transaction: tx([curveSellIx(3_000_000n, 4_242n)]),
            summary: { quote_sol_out_lamports: '4400', fee_allowance_bps: 125 },
          },
        ];
      return [404, {}];
    });
    const p = await sellPrepare(ME, 3_000_000n, 150);
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      seller: ME,
      amount_spl: '3000000',
      slippage_bps: 150,
    });
    expect(p.minSolOut).toBe('4242');
    expect(p.quoteSolOut).toBe('4400');
    expect(p.venue).toBe('curve');
  });
  it('reports the API refusal (insufficient tokens) instead of building', async () => {
    stub(() => [422, { error: { code: 'insufficient_tokens', message: 'the seller holds 0' } }]);
    await expect(sellPrepare(ME, 1n, 100)).rejects.toThrow(/holds 0/);
  });
});

describe('aiKeys from the gateway (GET /v1/keys)', () => {
  it('signs GET /v1/keys, lists every key with last use, keeps local labels', async () => {
    local.aiKeys = {
      [`${LOCALNET.id}:${ME}`]: [{ keyId: 'key_a', createdAt: 1, label: 'laptop' }],
    };
    const GW = '5wHXuYu1cZ8m3hVJk2pQe9Rb4sTn7LxYdGfA6CwE2N3o';
    const calls = stub(url =>
      url.endsWith('/v1/openai/models')
        ? [200, { data: [{ id: 'm', cadre: { server: GW } }] }]
        : [
            200,
            {
              wallet: ME,
              keys: [
                { key_id: 'key_a', created_ms: 1_760_000_000_000, last_used_ms: 1_760_000_500_000 },
                { key_id: 'key_b', created_ms: 1_760_000_100_000, last_used_ms: null },
              ],
            },
          ]
    );
    const r = await aiKeys(ME);
    expect(calls[0].url).toBe(`${BASE}/v1/openai/models`);
    expect(calls[1].url).toBe(`${BASE}/v1/openai/keys`);
    const h = calls[1].init.headers as Record<string, string>;
    expect(h['X-Cadre-Wallet'] ?? h['x-cadre-wallet']).toBe(ME);
    const ts = Number(h['X-Cadre-Timestamp'] ?? h['x-cadre-timestamp']);
    const sig = h['X-Cadre-Signature'] ?? h['x-cadre-signature'];
    const msg = utf8(cadreAuthText(GW, 'GET', '/v1/keys', ts, ''));
    expect(ed25519.verify(Buffer.from(sig, 'hex'), msg, pk(ME))).toBe(true);
    expect(r.available).toBe(true);
    expect(r.keys.map(k => k.keyId)).toEqual(['key_b', 'key_a']);
    expect(r.keys[1]).toEqual({
      keyId: 'key_a',
      createdAt: 1_760_000_000_000,
      lastUsedAt: 1_760_000_500_000,
      label: 'laptop',
    });
    expect(r.keys[0].lastUsedAt).toBeNull();
  });
  it('says unavailable with the reason when the API has no gateway', async () => {
    stub(() => [501, { error: { code: 'upstream_not_configured', message: 'no gateway here' } }]);
    const r = await aiKeys(ME);
    expect(r.available).toBe(false);
    expect(r.reason).toMatch(/no gateway here/);
    expect(r.keys).toEqual([]);
  });
});

describe('evaluatorJobs from the Cadre API index', () => {
  it('asks /v1/jobs?evaluator= for every account, pages, merges, newest first', async () => {
    const j = (id: string, h: number, evs: string[]) => ({
      job_id: id.repeat(64),
      status: 'delivered',
      evaluators: evs,
      threshold: 1,
      deliverer: null,
      worker_pay: '1',
      posted_height: h,
    });
    const urls: string[] = [];
    stub(url => {
      urls.push(url);
      const u = new URL(url);
      const ev = u.searchParams.get('evaluator');
      const off = Number(u.searchParams.get('offset'));
      if (ev === ME)
        return off === 0
          ? [200, { evaluator: ME, jobs: [j('a', 5, [ME])], next_offset: 1 }]
          : [200, { evaluator: ME, jobs: [j('b', 9, [ME, OTHER])], next_offset: null }];
      return [
        200,
        { evaluator: OTHER, jobs: [j('b', 9, [ME, OTHER]), j('c', 7, [OTHER])], next_offset: null },
      ];
    });
    const r = await evaluatorJobs(ME, 'rejected');
    expect(r.jobs.map(x => x.job_id[0])).toEqual(['b', 'c', 'a']);
    expect(r.total).toBe(3);
    expect(r.selectedIsEvaluator).toBe(2);
    expect(urls.every(u => u.includes('status=rejected'))).toBe(true);
    expect(urls).toHaveLength(3);
  });
  it('says so when the API predates the index', async () => {
    stub(() => [200, { total: 0, jobs: [] }]);
    await expect(evaluatorJobs(ME, 'all')).rejects.toThrow(/no evaluator index/);
  });
});
