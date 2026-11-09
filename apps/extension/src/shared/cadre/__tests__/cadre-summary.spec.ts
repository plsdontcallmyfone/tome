// Approval summaries for what the Cadre site (~/cadre-web) asks the wallet to sign: pump.fun /
// PumpSwap buys, bridge deposit, buyback crank, fund_mining, the x402 top-up payment, the
// cadre-auth-v1 gateway message and RegisterAgent with an agent card. Discriminators are
// checked against the bytes in ~/pearl-sol's IDLs (research/pump-litesvm/idl, token/target/idl).
import {
  ComputeBudgetProgram,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from '@solana/web3.js';
import { describe, expect, it } from 'vitest';

import {
  PUMP_AMM_PROGRAM,
  PUMP_PROGRAM,
  decodeCadreIx,
  describeCadreAuth,
  parseCadreAuth,
} from '../cadre-decode';
import { b58, utf8 } from '../core/bytes';
import { toCx } from '../core/cx-address';
import { LOCALNET } from '../networks';
import { disc } from '../solana/programs';
import { parseMessage } from '../solana/tx';
import { summarizeChainTx, summarizeMessage, summarizeSolanaTx } from '../summary';

const ME = new PublicKey(new Uint8Array(32).fill(3));
const STORE_WALLET = new PublicKey(new Uint8Array(32).fill(8));
const BH = b58(new Uint8Array(32).fill(4));
const { bridge, storefront, reserve } = LOCALNET.programs;
const opts = { me: ME.toBase58(), bridge, storefront, reserve, mintDecimals: 6 };

const u64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
};
const data = (name: string, ...args: bigint[]) =>
  Buffer.from([...disc(name), ...args.flatMap(a => [...u64(a)])]);
const ix = (program: string, d: Buffer, extra = 0) =>
  new TransactionInstruction({
    programId: new PublicKey(program),
    keys: [
      { pubkey: ME, isSigner: true, isWritable: true },
      ...Array.from({ length: extra }, (_, i) => ({
        pubkey: new PublicKey(new Uint8Array(32).fill(40 + i)),
        isSigner: false,
        isWritable: false,
      })),
    ],
    data: d,
  });
const summarize = (t: Transaction) =>
  summarizeSolanaTx(parseMessage(new Uint8Array(t.serializeMessage())), opts);
const tx = (...ixs: TransactionInstruction[]) =>
  new Transaction({ feePayer: ME, recentBlockhash: BH }).add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }),
    ...ixs
  );
const row = (s: ReturnType<typeof summarize>, label: string) =>
  s.sections.flatMap(x => x.rows).find(r => r.label === label)?.value;

describe('discriminators match the IDLs in ~/pearl-sol', () => {
  it.each([
    ['buy', [102, 6, 61, 18, 1, 218, 235, 234]],
    ['buy_v2', [184, 23, 238, 97, 103, 197, 211, 61]],
    ['buy_v3', [7, 5, 29, 196, 245, 23, 101, 80]],
    ['buy_exact_sol_in', [56, 252, 116, 8, 158, 223, 205, 95]],
    ['buy_exact_quote_in', [198, 46, 21, 82, 180, 217, 232, 112]],
    ['buy_exact_quote_in_v2', [194, 171, 28, 70, 104, 77, 91, 47]],
    ['buy_exact_quote_in_v3', [225, 247, 80, 30, 213, 179, 132, 136]],
    ['sell', [51, 230, 133, 164, 1, 127, 131, 173]],
    ['crank_buyback', [37, 215, 1, 139, 147, 5, 99, 198]],
    ['crank_buyback_amm', [67, 8, 175, 228, 175, 56, 201, 78]],
    ['fund_mining', [199, 168, 56, 125, 81, 128, 53, 251]],
  ])('%s', (name, bytes) => expect([...disc(name)]).toEqual(bytes));
});

describe('pump.fun / PumpSwap buys', () => {
  it('buy_exact_sol_in on the curve: SOL in, min CADRE out', () => {
    const s = summarize(
      tx(
        ix(
          PUMP_PROGRAM,
          Buffer.concat([
            data('buy_exact_sol_in', 250_000_000n, 1_234_567_890n),
            Buffer.from([0, 0]),
          ]),
          15
        )
      )
    );
    expect(s.headline).toBe('Buy CADRE with 0.25 native coin');
    expect(row(s, 'Native coin in')).toBe('0.25 native coin');
    expect(row(s, 'Min CADRE out')).toBe('1,234.56789 CADRE');
    expect(row(s, 'Venue')).toBe('launch curve');
    expect(s.warnings).toEqual([]);
  });
  it('buy on the curve: CADRE out, max SOL in', () => {
    const s = summarize(tx(ix(PUMP_PROGRAM, data('buy', 5_000_000n, 10_000_000n), 10)));
    expect(s.headline).toBe('Buy 5 CADRE');
    expect(row(s, 'Max native coin in')).toBe('0.01 native coin');
  });
  it('buy_v3 and PumpSwap buy_exact_quote_in', () => {
    expect(summarize(tx(ix(PUMP_PROGRAM, data('buy_v3', 1_000_000n, 1n)))).headline).toBe(
      'Buy 1 CADRE'
    );
    const s = summarize(
      tx(ix(PUMP_AMM_PROGRAM, data('buy_exact_quote_in', 1_000_000_000n, 2_000_000n)))
    );
    expect(s.headline).toBe('Buy CADRE with 1 native coin');
    expect(row(s, 'Venue')).toBe('AMM pool');
    expect(row(s, 'Min CADRE out')).toBe('2 CADRE');
  });
  it('sell', () => {
    const s = summarize(tx(ix(PUMP_PROGRAM, data('sell', 3_000_000n, 1_000n))));
    expect(s.headline).toBe('Sell 3 CADRE');
    expect(row(s, 'Min native coin out')).toBe('0.000001 native coin');
  });
  it('unknown pump instruction keeps the generic view', () => {
    const s = summarize(tx(ix(PUMP_PROGRAM, data('collect_creator_fee', 0n, 0n))));
    expect(s.headline).toBe('Native transaction');
    expect(row(s, 'Data')).toBe('24 bytes');
  });
});

describe('bridge deposit (cadre-api /v1/tx/bridge-deposit)', () => {
  it('shows the CADRE amount and the chain recipient', () => {
    const recipient = new Uint8Array(32).fill(21);
    const d = Buffer.from([...disc('deposit'), ...u64(12_500_000n), ...recipient]);
    const s = summarize(tx(ix(bridge, d, 8)));
    expect(s.headline).toBe('Bridge 12.5 CADRE to the agent chain');
    expect(row(s, 'Amount')).toBe('12.5 CADRE');
    const r = s.sections.flatMap(x => x.rows).find(x => x.label === 'Chain recipient');
    expect(r?.full).toBe(toCx(recipient));
  });
});

describe('buyback crank and fund_mining', () => {
  it('storefront crank_buyback', () => {
    const s = summarize(tx(ix(storefront, data('crank_buyback', 100_000_000n, 0n), 20)));
    expect(s.headline).toBe('Run the buyback crank');
    expect(row(s, 'Max native coin in')).toBe('0.1 native coin');
    expect(row(s, 'Paid from')).toBe('storefront buyback vault');
    expect(row(s, 'Venue')).toBe('launch curve');
  });
  it('reserve crank_buyback_amm', () => {
    const s = summarize(tx(ix(reserve!, data('crank_buyback_amm', 1n, 7_000_000n), 20)));
    expect(s.sections[0].title).toBe('1. Compute budget');
    expect(s.sections[1].title).toBe('2. Buyback crank (reserve, pool)');
    expect(row(s, 'Min CADRE out')).toBe('7 CADRE');
  });
  it('reserve fund_mining', () => {
    const s = summarize(tx(ix(reserve!, data('fund_mining', 42_000_000n), 10)));
    expect(s.headline).toBe('Fund mining with 42 CADRE');
    expect(row(s, 'To')).toMatch(/mining pool/);
  });
  it('fund_mining on an unknown program is not decoded', () => {
    const other = b58(new Uint8Array(32).fill(77));
    expect(summarize(tx(ix(other, data('fund_mining', 1n)))).headline).toBe('Native transaction');
  });
});

describe('x402 top-up payment (cadre-api /v1/inference/x402/payment-tx)', () => {
  const pay = (lamports: number, feePayer = STORE_WALLET, to = STORE_WALLET) =>
    new Transaction({ feePayer, recentBlockhash: BH }).add(
      ComputeBudgetProgram.setComputeUnitLimit({ units: 10_000 }),
      SystemProgram.transfer({ fromPubkey: ME, toPubkey: to, lamports })
    );
  it('shows exact lamports, the pay-to and no fee-payer warning', () => {
    const s = summarize(pay(12_345_678));
    expect(s.headline).toBe('Pay 0.012345678 native coin for AI credit (x402)');
    expect(row(s, 'Base units')).toBe('12345678');
    expect(s.sections[0].rows.find(r => r.label === 'Pay to (storefront)')?.full).toBe(
      STORE_WALLET.toBase58()
    );
    expect(s.warnings).toEqual([]);
    expect(s.notes?.[0]).toMatch(/Partial signature/);
  });
  it('a transfer to someone other than the fee payer is not an x402 payment', () => {
    const s = summarize(pay(5, STORE_WALLET, new PublicKey(new Uint8Array(32).fill(9))));
    expect(s.headline).not.toMatch(/x402/);
    expect(s.warnings[0]).toMatch(/Fee payer is/);
  });
});

describe('cadre-auth-v1 messages', () => {
  const H = 'ab'.repeat(32);
  const now = 1_760_000_000_000;
  it('parses METHOD, PATH, timestamp', () => {
    expect(parseCadreAuth(`cadre-auth-v1\nPOST\n/v1/chat/completions\n${now}\n${H}`)).toEqual({
      method: 'POST',
      path: '/v1/chat/completions',
      timestamp: now,
      bodySha256: H,
    });
    expect(parseCadreAuth(`cadre-auth-v1\npost\n/x\n1\n${H}`)).toBeNull();
    expect(parseCadreAuth(`cadre-auth-v1\nPOST\n/x\n1`)).toBeNull();
    expect(parseCadreAuth('hello')).toBeNull();
  });
  it('parses cadre-auth-v2 with the gateway key (security pass V-9)', () => {
    const GW = '5wHXuYu1cZ8m3hVJk2pQe9Rb4sTn7LxYdGfA6CwE2N3o';
    expect(parseCadreAuth(`cadre-auth-v2\n${GW}\nPOST\n/v1/keys\n${now}\n${H}`)).toEqual({
      audience: GW,
      method: 'POST',
      path: '/v1/keys',
      timestamp: now,
      bodySha256: H,
    });
    expect(parseCadreAuth(`cadre-auth-v2\nnot-base58!\nPOST\n/v1/keys\n${now}\n${H}`)).toBeNull();
    expect(parseCadreAuth(`cadre-auth-v2\nPOST\n/v1/keys\n${now}\n${H}`)).toBeNull();
  });
  it('a gateway request says it spends the prepaid balance', () => {
    const v = describeCadreAuth(
      { method: 'POST', path: '/v1/chat/completions', timestamp: now, bodySha256: H },
      now + 1000
    );
    expect(v.headline).toBe('Sign an AI gateway request');
    expect(v.note).toMatch(/prepaid AI balance/);
    expect(v.rows.find(r => r.label === 'Time')?.value).toBe(
      new Date(now)
        .toISOString()
        .replace('T', ' ')
        .replace(/\.\d+Z$/, ' UTC')
    );
    expect(v.warnings).toEqual([]);
  });
  it('POST /v1/keys creates an API key; a stale timestamp warns', () => {
    const v = describeCadreAuth(
      { method: 'POST', path: '/v1/keys', timestamp: now, bodySha256: H },
      now + 200_000
    );
    expect(v.headline).toBe('Create an API key bound to this wallet');
    expect(v.warnings[0]).toMatch(/120 seconds/);
    expect(
      describeCadreAuth(
        { method: 'DELETE', path: '/v1/keys/k1', timestamp: now, bodySha256: H },
        now
      ).headline
    ).toBe('Revoke an AI gateway API key');
  });
  it('summarizeMessage uses it; malformed falls back to the text view', () => {
    const s = summarizeMessage(utf8(`cadre-auth-v1\nGET\n/v1/balance\n${Date.now()}\n${H}`));
    expect(s.headline).toBe('Sign an AI gateway request');
    expect(s.sections[0].rows.map(r => r.label)).toEqual(['Method', 'Path', 'Time', 'Body sha256']);
    expect(s.notes?.length).toBe(1);
    const bad = summarizeMessage(utf8('cadre-auth-v1\nnot it'));
    expect(bad.headline).toBe('Sign a message');
  });
});

describe('RegisterAgent with an agent card', () => {
  const t = (uri: string) => ({
    chainId: 1,
    from: ME.toBytes(),
    nonce: 0n,
    fee: 1000n,
    body: { kind: 'RegisterAgent' as const, name: 'scout', uri },
  });
  it('puts the agent card URI first and in a note', () => {
    const s = summarizeChainTx(t('https://cadre.example/agents/scout.json'), ME.toBase58(), 1);
    expect(s.sections[0].rows[0]).toMatchObject({
      label: 'Agent card URI',
      value: 'https://cadre.example/agents/scout.json',
    });
    expect(s.notes?.[0]).toMatch(/^Agent card: https:\/\/cadre\.example/);
    expect(s.warnings).toEqual([]);
  });
  it('warns on plain http, says when there is no card', () => {
    expect(summarizeChainTx(t('http://x.test/a.json'), ME.toBase58(), 1).warnings[0]).toMatch(
      /plain http/
    );
    expect(summarizeChainTx(t(''), ME.toBase58(), 1).notes?.[0]).toMatch(/No agent card/);
  });
});

describe('unknown instructions keep the generic view', () => {
  it('a storefront instruction we do not decode', () => {
    const s = summarize(tx(ix(storefront, data('settle_share', 0n, 0n), 3)));
    expect(s.sections[1].rows.map(r => r.label)).toEqual(['Program', 'Accounts', 'Data']);
  });
  it('decodeCadreIx returns null for short data', () => {
    expect(decodeCadreIx(PUMP_PROGRAM, new Uint8Array(8), {})).toBeNull();
  });
});
