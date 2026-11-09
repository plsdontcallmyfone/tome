// Cadre API pages' engine (cadre.ts, ai.ts additions): the CADRE buy cadre-api builds is
// checked before signing, wallet-signed gateway headers follow cadre-auth-v1, and evaluator
// verdicts carry raw ed25519 signatures over the result / reject message.
import { ed25519 } from '@noble/curves/ed25519';
import {
  ComputeBudgetProgram,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from '@solana/web3.js';
import { describe, expect, it, vi } from 'vitest';

import { rejectMessage, resultMessage } from '@shared/cadre/chain/messages';
import { b58, b64, concat, fromHex, hex, u64, utf8 } from '@shared/cadre/core/bytes';
import { sha256 } from '@shared/cadre/core/crypto';
import { LOCALNET } from '@shared/cadre/networks';
import { disc } from '@shared/cadre/solana/programs';
import { TOKEN_2022, TOKEN_PROGRAM, WSOL, ata, pk } from '@shared/cadre/solana/tx';

const seed = new Uint8Array(32).fill(21);
const ME = b58(ed25519.getPublicKey(seed));
const evalSeed = new Uint8Array(32).fill(22);
const EVAL = b58(ed25519.getPublicKey(evalSeed));
const MINT = new PublicKey(new Uint8Array(32).fill(3)).toBase58();
const AMM = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const ATA_P = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';

const sent: any[] = [];
const job = {
  job_id: 'ab'.repeat(32),
  status: 'delivered',
  deliverer: b58(new Uint8Array(32).fill(8)),
  result_hash: 'cd'.repeat(32),
  evaluators: [EVAL],
  threshold: 1,
};
vi.mock('../wallet', () => ({
  ctx: async () => ({
    net: { ...LOCALNET, cadreApi: 'http://cadre.test' },
    chain: { job: async () => job },
  }),
  bridgeConfig: async () => ({ cfg: { mint: pk(MINT) }, decimals: 6 }),
  prepareChainTx: async (from: string, body: any) => ({ from, body }),
  sendChainTx: async (_a: string, t: any) => (sent.push(t), 'f'.repeat(64)),
  recordActivity: async () => {},
}));
vi.mock('../keyring', () => ({
  seedFor: async (a: string) => (a === EVAL ? evalSeed : seed),
  publicAccounts: async () => [
    { id: 'd:0', address: ME },
    { id: 'i:x', address: EVAL },
  ],
}));

const { checkPumpBuyTx, evaluateJob } = await import('../cadre');
const { cadreAuthHeaders, cadreAuthText } = await import('../ai');

const me = new PublicKey(ME);
const wsol = new PublicKey(b58(ata(pk(ME), WSOL, TOKEN_PROGRAM)));
const tokenAta = new PublicKey(b58(ata(pk(ME), pk(MINT), TOKEN_2022)));
const ataIx = (owned: PublicKey, mint: string, prog: Uint8Array, owner = me) =>
  new TransactionInstruction({
    programId: new PublicKey(ATA_P),
    keys: [
      { pubkey: me, isSigner: true, isWritable: true },
      { pubkey: owned, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: new PublicKey(mint), isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: new PublicKey(prog), isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]),
  });
const filler = (n: number) => new PublicKey(new Uint8Array(32).fill(n));
// PumpSwap buy_exact_quote_in_v2 account list (cadre-api ammV2Keys): pool 0, user 1, global 2,
// base mint 3, quote mint 4, user base 5, user quote 6, then vaults and programs
const buyIx = (
  solIn: bigint,
  minOut: bigint,
  o: { to?: PublicKey; quote?: PublicKey; name?: string; tail?: number[] } = {}
) =>
  new TransactionInstruction({
    programId: new PublicKey(AMM),
    keys: [
      filler(6),
      me,
      filler(7),
      new PublicKey(MINT),
      new PublicKey(WSOL),
      o.to ?? tokenAta,
      o.quote ?? wsol,
      filler(14),
      filler(15),
    ].map((pubkey, i) => ({ pubkey, isSigner: i === 1, isWritable: i !== 2 })),
    data: Buffer.from(
      concat(
        disc(o.name ?? 'buy_exact_quote_in_v2'),
        u64(solIn),
        u64(minOut),
        Uint8Array.from(o.tail ?? [])
      )
    ),
  });

function buyTx(
  o: {
    solIn?: bigint;
    payer?: PublicKey;
    transferTo?: PublicKey;
    extra?: any;
    buy?: TransactionInstruction;
  } = {}
) {
  const solIn = o.solIn ?? 10_000_000n;
  const t = new Transaction({
    feePayer: o.payer ?? me,
    recentBlockhash: b58(new Uint8Array(32).fill(4)),
  });
  t.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }));
  t.add(ataIx(wsol, b58(WSOL), TOKEN_PROGRAM));
  t.add(
    SystemProgram.transfer({ fromPubkey: me, toPubkey: o.transferTo ?? wsol, lamports: 10_000_000 })
  );
  t.add(
    new TransactionInstruction({
      programId: new PublicKey(TOKEN_PROGRAM),
      keys: [{ pubkey: wsol, isSigner: false, isWritable: true }],
      data: Buffer.from([17]),
    })
  );
  t.add(ataIx(tokenAta, MINT, TOKEN_2022));
  t.add(o.buy ?? buyIx(solIn, 1_000_000n));
  t.add(
    new TransactionInstruction({
      programId: new PublicKey(TOKEN_PROGRAM),
      keys: [
        { pubkey: wsol, isSigner: false, isWritable: true },
        { pubkey: me, isSigner: false, isWritable: true },
        { pubkey: me, isSigner: true, isWritable: false },
      ],
      data: Buffer.from([9]),
    })
  );
  if (o.extra) t.add(o.extra);
  return b64(t.serialize({ requireAllSignatures: false, verifySignatures: false }));
}

describe('checkPumpBuyTx (cadre-api /v1/tx/pump-buy)', () => {
  it('accepts the PumpSwap buy shape and reads the minimum out', () => {
    const r = checkPumpBuyTx(buyTx(), ME, 10_000_000n, MINT);
    expect(r.venue).toBe('pumpswap');
    expect(r.minOut).toBe(1_000_000n);
  });
  it('refuses another fee payer', () => {
    const other = new PublicKey(new Uint8Array(32).fill(9));
    expect(() => checkPumpBuyTx(buyTx({ payer: other }), ME, 10_000_000n, MINT)).toThrow(
      /fee payer/
    );
  });
  it('refuses a different SOL amount than entered', () => {
    expect(() => checkPumpBuyTx(buyTx({ solIn: 20_000_000n }), ME, 10_000_000n, MINT)).toThrow(
      /different amount/
    );
  });
  it('refuses SOL sent anywhere but the own wSOL account', () => {
    const stranger = new PublicKey(new Uint8Array(32).fill(11));
    expect(() => checkPumpBuyTx(buyTx({ transferTo: stranger }), ME, 10_000_000n, MINT)).toThrow(
      /wrapped-coin|coin wrap/
    );
  });
  it('refuses another mint and unknown programs', () => {
    expect(() =>
      checkPumpBuyTx(
        buyTx(),
        ME,
        10_000_000n,
        new PublicKey(new Uint8Array(32).fill(12)).toBase58()
      )
    ).toThrow(/mint/);
    const extra = new TransactionInstruction({
      programId: new PublicKey(new Uint8Array(32).fill(13)),
      keys: [],
      data: Buffer.from([0]),
    });
    expect(() => checkPumpBuyTx(buyTx({ extra }), ME, 10_000_000n, MINT)).toThrow(/unexpected/);
  });
  // security pass W-1: a compromised cadre-api kept user = you (so `acc.includes(me)` passed)
  // but pointed the bought tokens at its own token account
  it('refuses a buy whose tokens land in someone else token account', () => {
    const theirs = new PublicKey(b58(ata(pk(b58(filler(30).toBytes())), pk(MINT), TOKEN_2022)));
    const buy = buyIx(10_000_000n, 1_000_000n, { to: theirs });
    expect(() => checkPumpBuyTx(buyTx({ buy }), ME, 10_000_000n, MINT)).toThrow(
      /tokens to an account that is not yours/
    );
  });
  it('refuses a buy paid from a wSOL account that is not yours', () => {
    const buy = buyIx(10_000_000n, 1_000_000n, { quote: filler(31) });
    expect(() => checkPumpBuyTx(buyTx({ buy }), ME, 10_000_000n, MINT)).toThrow(
      /wrapped-coin|coin wrap/
    );
  });
  it('refuses buy variants cadre-api does not build (exact-out, other layouts)', () => {
    for (const name of ['buy', 'buy_v2', 'buy_exact_quote_in']) {
      const buy = buyIx(10_000_000n, 1_000_000n, { name });
      expect(() => checkPumpBuyTx(buyTx({ buy }), ME, 10_000_000n, MINT)).toThrow(
        /exact-amount-in/
      );
    }
    const long = buyIx(10_000_000n, 1_000_000n, { tail: [1] });
    expect(() => checkPumpBuyTx(buyTx({ buy: long }), ME, 10_000_000n, MINT)).toThrow(
      /exact-amount-in/
    );
  });
  it('checks the curve buy (pump buy_exact_quote_in_v3) by position too', () => {
    const PUMP = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
    const curveIx = (to: PublicKey, partial = 0) =>
      new TransactionInstruction({
        programId: new PublicKey(PUMP),
        // cadre-api pumpV3Keys: global 0, mint 1, wSOL 2, token programs 3-4, curve 5-7,
        // user 8, user token 9, user wSOL 10, ...
        keys: [
          filler(40),
          new PublicKey(MINT),
          new PublicKey(WSOL),
          new PublicKey(TOKEN_2022),
          new PublicKey(TOKEN_PROGRAM),
          filler(41),
          filler(42),
          filler(43),
          me,
          to,
          wsol,
          filler(44),
        ].map((pubkey, i) => ({ pubkey, isSigner: i === 8, isWritable: i >= 5 })),
        data: Buffer.from(
          concat(disc('buy_exact_quote_in_v3'), u64(10_000_000n), u64(5n), Uint8Array.of(partial))
        ),
      });
    const ok = checkPumpBuyTx(buyTx({ buy: curveIx(tokenAta) }), ME, 10_000_000n, MINT);
    expect(ok.venue).toBe('curve');
    expect(ok.minOut).toBe(5n);
    expect(() =>
      checkPumpBuyTx(buyTx({ buy: curveIx(filler(45)) }), ME, 10_000_000n, MINT)
    ).toThrow(/not yours/);
    expect(() =>
      checkPumpBuyTx(buyTx({ buy: curveIx(tokenAta, 1) }), ME, 10_000_000n, MINT)
    ).toThrow(/exact-amount-in/);
  });
});

describe('cadre-auth-v2 headers (SPEC 5.4, security pass V-9)', () => {
  it('signs the gateway key, METHOD, gateway PATH, time and sha256(body) with the account key', async () => {
    const GW = '5wHXuYu1cZ8m3hVJk2pQe9Rb4sTn7LxYdGfA6CwE2N3o';
    const h = await cadreAuthHeaders(ME, GW, 'POST', '/v1/keys', '{}', 1_700_000_000_000);
    const text = cadreAuthText(GW, 'POST', '/v1/keys', 1_700_000_000_000, '{}');
    expect(text).toBe(
      `cadre-auth-v2\n${GW}\nPOST\n/v1/keys\n1700000000000\n${hex(sha256(utf8('{}')))}`
    );
    expect(h['X-Cadre-Wallet']).toBe(ME);
    expect(h['X-Cadre-Timestamp']).toBe('1700000000000');
    expect(
      ed25519.verify(fromHex(h['X-Cadre-Signature']), utf8(text), ed25519.getPublicKey(seed))
    ).toBe(true);
  });
});

describe('evaluateJob (CompleteJob / RejectResult)', () => {
  it('rejects with the evaluator key the wallet holds, over the reject message', async () => {
    sent.length = 0;
    await evaluateJob(ME, job.job_id, 'reject');
    const t = sent[0];
    expect(t.from).toBe(ME);
    expect(t.body.kind).toBe('RejectResult');
    expect(b58(t.body.sigs[0].pubkey)).toBe(EVAL);
    const msg = rejectMessage(fromHex(job.job_id), pk(job.deliverer), fromHex(job.result_hash));
    expect(ed25519.verify(t.body.sigs[0].sig, msg, pk(EVAL))).toBe(true);
    expect(
      ed25519.verify(
        t.body.sigs[0].sig,
        resultMessage(fromHex(job.job_id), pk(job.deliverer), fromHex(job.result_hash)),
        pk(EVAL)
      )
    ).toBe(false);
  });
  it('completes over the result message', async () => {
    sent.length = 0;
    await evaluateJob(ME, job.job_id, 'complete');
    expect(sent[0].body.kind).toBe('CompleteJob');
    const msg = resultMessage(fromHex(job.job_id), pk(job.deliverer), fromHex(job.result_hash));
    expect(ed25519.verify(sent[0].body.sigs[0].sig, msg, pk(EVAL))).toBe(true);
  });
  it('refuses when the wallet holds fewer evaluator keys than the threshold', async () => {
    job.threshold = 2;
    job.evaluators = [EVAL, b58(new Uint8Array(32).fill(30))];
    await expect(evaluateJob(ME, job.job_id, 'complete')).rejects.toThrow(/needs 2/);
    job.threshold = 1;
    job.evaluators = [EVAL];
  });
});
