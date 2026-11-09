// AI gateway engine (ai.ts) against a stubbed cadre-api: prepaid 501 pending_upstream is
// reported as unavailable (never a balance), receipts are mapped, and the x402 top-up checks
// the payment tx, partially signs it and sends X-PAYMENT in the storefront's format.
import { ed25519 } from '@noble/curves/ed25519';
import { ComputeBudgetProgram, PublicKey, SystemProgram, Transaction } from '@solana/web3.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { b58, b64, fromB64, fromUtf8 } from '@shared/cadre/core/bytes';
import { LOCALNET } from '@shared/cadre/networks';
import { parseTransaction } from '@shared/cadre/solana/tx';

const seed = new Uint8Array(32).fill(12);
const ME = b58(ed25519.getPublicKey(seed));
const STORE = new PublicKey(new Uint8Array(32).fill(8)).toBase58();
const BASE = 'http://cadre.test';

vi.mock('../wallet', () => ({
  ctx: async () => ({ net: { ...LOCALNET, cadreApi: `${BASE}/` } }),
}));
vi.mock('../keyring', () => ({ seedFor: async () => seed }));

const { aiState, aiTopupPay, aiTopupPrepare, checkPaymentTx, mapReceipts, xPaymentHeader } =
  await import('../ai');

const payTx = (lamports: number, to = STORE) =>
  b64(
    new Transaction({
      feePayer: new PublicKey(STORE),
      recentBlockhash: b58(new Uint8Array(32).fill(4)),
    })
      .add(
        ComputeBudgetProgram.setComputeUnitLimit({ units: 10_000 }),
        SystemProgram.transfer({
          fromPubkey: new PublicKey(ME),
          toPubkey: new PublicKey(to),
          lamports,
        })
      )
      .serialize({ requireAllSignatures: false, verifySignatures: false })
  );

const requirements = {
  x402Version: 1,
  error: 'X-PAYMENT header is required',
  accepts: [
    {
      scheme: 'exact',
      network: 'solana-localnet',
      maxAmountRequired: '4096000',
      payTo: STORE,
      resource: `${BASE}/v1/inference/prepaid/topup`,
      description: 'prepaid balance: 4096 rows',
      extra: { assetKind: 'native', feePayer: STORE },
    },
  ],
};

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

describe('aiState', () => {
  it('reports 501 pending_upstream as unavailable, maps receipts', async () => {
    stub(url =>
      url.includes('/prepaid/')
        ? [501, { error: { code: 'pending_upstream', message: 'not deployed here yet' } }]
        : [
            200,
            {
              total: 1,
              receipts: [
                {
                  ticket_id: 'aa'.repeat(32),
                  status: 'completed',
                  model_id: 'bb'.repeat(32),
                  worker_pay: '1500000000',
                  blocks_mined: 3,
                  posted_height: 120,
                  links: { receipt: '/v1/inference/receipts/aa', explorer: 'http://ex/job/aa' },
                },
              ],
            },
          ]
    );
    const s = await aiState(ME);
    if (!s.configured) throw new Error('expected configured');
    expect(s.api).toBe(BASE);
    expect(s.prepaid).toEqual({
      available: false,
      pending: true,
      message:
        "Prepaid balance unavailable: the gateway's prepaid API is not deployed on this network",
    });
    if (!s.receipts.ok) throw new Error('expected receipts');
    expect(s.receipts.items[0]).toMatchObject({
      status: 'completed',
      workerPay: '1500000000',
      blocksMined: 3,
      explorer: 'http://ex/job/aa',
      receipt: `${BASE}/v1/inference/receipts/aa`,
    });
  });
  it('passes a real balance through, reports other errors as errors', async () => {
    stub(url =>
      url.includes('/prepaid/')
        ? [200, { wallet: ME, rows_free: 4000, tickets: [] }]
        : [500, { error: { code: 'x', message: 'index down' } }]
    );
    const s = await aiState(ME);
    if (!s.configured) throw new Error('expected configured');
    expect(s.prepaid).toEqual({
      available: true,
      balance: { wallet: ME, rows_free: 4000, tickets: [] },
    });
    expect(s.receipts).toEqual({ ok: false, message: 'index down' });
  });
});

describe('mapReceipts', () => {
  it('keeps unknown values null, never invents them', () => {
    const [r] = mapReceipts(BASE, { receipts: [{ ticket_id: 'cc', status: 'open', links: {} }] });
    expect(r).toEqual({
      ticketId: 'cc',
      status: 'open',
      modelId: null,
      workerPay: null,
      blocksMined: null,
      postedHeight: null,
      explorer: null,
      receipt: null,
    });
  });
});

describe('x402 top-up', () => {
  it('checkPaymentTx refuses a wrong amount or a wrong pay-to', () => {
    expect(() => checkPaymentTx(payTx(4096000), ME, STORE, 4096000n)).not.toThrow();
    expect(() => checkPaymentTx(payTx(5000000), ME, STORE, 4096000n)).toThrow(/moves 5000000/);
    const other = new PublicKey(new Uint8Array(32).fill(9)).toBase58();
    expect(() => checkPaymentTx(payTx(4096000, other), ME, STORE, 4096000n)).toThrow();
  });
  it('xPaymentHeader is base64 JSON in the storefront-x402 format', () => {
    expect(JSON.parse(fromUtf8(fromB64(xPaymentHeader('solana-devnet', 'dHg='))))).toEqual({
      x402Version: 1,
      scheme: 'exact',
      network: 'solana-devnet',
      payload: { transaction: 'dHg=' },
    });
  });
  it('prepare -> pay: 402, payment-tx, partial signature, X-PAYMENT', async () => {
    const calls = stub((url, init) => {
      const h = (init.headers ?? {}) as Record<string, string>;
      if (url.endsWith('/v1/inference/prepaid/topup'))
        return h['X-PAYMENT']
          ? [201, { ticket_id: 'dd'.repeat(32), order: 7, rows: 4096, wallet: ME }]
          : [402, requirements];
      if (url.endsWith('/v1/inference/x402/payment-tx'))
        return [200, { transaction: payTx(4096000), network: 'solana-localnet' }];
      return [404, {}];
    });
    const p = await aiTopupPrepare(ME, 4096);
    expect(p).toMatchObject({ lamports: '4096000', payTo: STORE, feePayer: STORE, rows: 4096 });
    expect(p.summary.headline).toBe('Pay 0.004096 native coin for AI credit (x402)');
    expect(JSON.parse(String(calls[1].init.body))).toEqual({ payer: ME, requirements });
    const r = await aiTopupPay(ME, p.id);
    expect(r.ticket_id).toBe('dd'.repeat(32));
    const hdr = (calls[2].init.headers as Record<string, string>)['X-PAYMENT'];
    const x = JSON.parse(fromUtf8(fromB64(hdr)));
    expect(x).toMatchObject({ x402Version: 1, scheme: 'exact', network: 'solana-localnet' });
    const { signatures, message } = parseTransaction(fromB64(x.payload.transaction));
    expect(signatures[0].every(v => v === 0)).toBe(true); // storefront signs at settlement
    expect(ed25519.verify(signatures[1], message, ed25519.getPublicKey(seed))).toBe(true);
    await expect(aiTopupPay(ME, p.id)).rejects.toThrow(/expired/);
  });
  it('501 pending_upstream on the top-up says the prepaid API is not deployed', async () => {
    stub(() => [501, { error: { code: 'pending_upstream', message: 'x' } }]);
    await expect(aiTopupPrepare(ME)).rejects.toThrow(/prepaid API is not deployed/);
  });
});
