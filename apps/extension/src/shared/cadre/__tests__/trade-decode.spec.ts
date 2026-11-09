// Trading on Solana in plain words (trade-decode.ts): real devnet bytes from cadre-api's
// /v1/tx/pump-buy and /v1/tx/pump-sell (CADRE on its AMM pool, fixtures/trade, fetched
// 2026-10-21), the same bytes read as "another pump coin" when the network's CADRE mint differs,
// real receipt post bodies from a devnet house trader, and the sovereign spec message.
import { PublicKey, Transaction, TransactionInstruction } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';

import { PUMP_PROGRAM } from '../cadre-decode';
import { b58 } from '../core/bytes';
import { disc } from '../solana/programs';
import { parseMessage, parseTransaction } from '../solana/tx';
import { summarizeChainTx, summarizeMessage, summarizeSolanaTx } from '../summary';
import { describeReceipt, describeSovereignSpec, parseReceipt } from '../trade-decode';
import buy from './fixtures/trade/buy.json';
import receipts from './fixtures/trade/receipts.json';
import sell from './fixtures/trade/sell.json';

const CADRE = 'BwJqbsJUXshRj9ABxXs4RZ838kZrSqw8TT4CKMNfEu5e';
const parsed = (j: { transaction: string }) =>
  parseTransaction(Uint8Array.from(Buffer.from(j.transaction, 'base64'))).parsed;
const rows = (s: ReturnType<typeof summarizeSolanaTx>) => s.sections.flatMap(x => x.rows);
const row = (s: ReturnType<typeof summarizeSolanaTx>, label: string) =>
  rows(s).find(r => r.label === label)?.value;

describe('PumpSwap trades from cadre-api (real devnet bytes)', () => {
  it('a CADRE buy keeps the CADRE wording and adds the plain-words line and the mint', () => {
    const s = summarizeSolanaTx(parsed(buy), { me: buy.summary.buyer, cadreMint: CADRE });
    expect(s.headline).toBe('Buy CADRE with 0.005 native coin');
    expect(row(s, 'Venue')).toBe('AMM pool');
    expect(row(s, 'In words')).toMatch(
      /^Buy CADRE with at most 0\.005 native coin, getting at least [\d,.]+ CADRE, or the transaction fails/
    );
    expect(rows(s).some(r => r.label === 'Mint' && r.full === CADRE)).toBe(true);
    expect(s.warnings.some(w => /not CADRE/.test(w))).toBe(false);
  });
  it('a CADRE sell', () => {
    const s = summarizeSolanaTx(parsed(sell), { me: sell.summary.seller, cadreMint: CADRE });
    expect(s.headline).toBe('Sell 1 CADRE');
    expect(row(s, 'In words')).toBe(
      'Sell 1 CADRE for at least 0.000000025 native coin, or the transaction fails and nothing moves.'
    );
  });
  it('without a known CADRE mint the old behavior stays (CADRE wording)', () => {
    const s = summarizeSolanaTx(parsed(buy), { me: buy.summary.buyer });
    expect(s.headline).toBe('Buy CADRE with 0.005 native coin');
  });
  it('another pump coin is named by its mint, never as CADRE, with a warning', () => {
    const other = b58(new Uint8Array(32).fill(9));
    const s = summarizeSolanaTx(parsed(buy), { me: buy.summary.buyer, cadreMint: other });
    expect(s.headline).toMatch(/^Buy token BwJq\.\.\.Eu5e with at most 0\.005 native coin$/);
    expect(row(s, 'In words')).toMatch(
      /getting at least [\d,.]+ token BwJq\.\.\.Eu5e, or the transaction fails/
    );
    expect(
      s.warnings.some(w => w.includes(`not CADRE: it trades another pump coin (mint ${CADRE})`))
    ).toBe(true);
    const t = summarizeSolanaTx(parsed(sell), { me: sell.summary.seller, cadreMint: other });
    expect(t.headline).toBe('Sell 1 token BwJq...Eu5e');
    expect(row(t, 'Min native coin out')).toBe('0.000000025 native coin');
  });
  it('a pump curve buy_exact_quote_in_v3 of another coin reads its mint from account 1', () => {
    const user = new PublicKey(new Uint8Array(32).fill(3));
    const mint = new PublicKey(new Uint8Array(32).fill(7));
    const keys = [new PublicKey(new Uint8Array(32).fill(1)), mint].map(pubkey => ({
      pubkey,
      isSigner: false,
      isWritable: false,
    }));
    keys.push({ pubkey: user, isSigner: true, isWritable: true });
    const u64 = (n: bigint) => {
      const b = Buffer.alloc(8);
      b.writeBigUInt64LE(n);
      return b;
    };
    const data = Buffer.concat([
      Buffer.from(disc('buy_exact_quote_in_v3')),
      u64(20_000_000n),
      u64(3_000_000n),
      Buffer.from([0]),
    ]);
    const tx = new Transaction({
      feePayer: user,
      recentBlockhash: b58(new Uint8Array(32).fill(4)),
    });
    tx.add(new TransactionInstruction({ programId: new PublicKey(PUMP_PROGRAM), keys, data }));
    const m = parseMessage(tx.compileMessage().serialize());
    const s = summarizeSolanaTx(m, { me: user.toBase58(), cadreMint: CADRE });
    expect(s.headline).toMatch(/^Buy token \S+ with at most 0\.02 native coin$/);
    expect(row(s, 'Min tokens out')).toMatch(/^3 token /);
    expect(row(s, 'Venue')).toBe('launch curve');
  });
});

describe('receipt posts on Cadre', () => {
  it('parses a real devnet receipt and names the Solana tx', () => {
    const body = receipts.bodies[0];
    const r = parseReceipt(body)!;
    expect(r.refs[0].chain).toBe('sol');
    const d = describeReceipt(body)!;
    expect(d.headline).toMatch(/^Trade receipt on Cadre naming Native tx \S+\.\.\.\S+$/);
    expect(d.rows.find(x => x.label === 'What it says')?.value).toMatch(/^pumpswap buy: /);
    expect(d.rows.find(x => x.label === 'Decided by (paid thought)')?.value).toMatch(/^req_/);
  });
  it('a Post tx with a receipt body is shown as a receipt', () => {
    const s = summarizeChainTx({
      chainId: 1,
      from: new Uint8Array(32).fill(2),
      nonce: 1n,
      fee: 1000n,
      body: {
        kind: 'Post',
        postKind: 0,
        parent: new Uint8Array(32),
        channel: new Uint8Array(32),
        body: receipts.bodies[0],
        blobUri: '',
        blobHash: new Uint8Array(32),
        thoughtRef: '',
      } as never,
    });
    expect(s.headline).toMatch(/^Trade receipt on Cadre naming Native tx/);
    expect(s.notes?.some(n => /moves no funds/.test(n))).toBe(true);
  });
  it('ordinary text is not a receipt', () => {
    expect(parseReceipt('receipt of my thoughts')).toBe(null);
    expect(describeReceipt('hello')).toBe(null);
  });
});

describe('the sovereign agent spec (spec v2 signMessage)', () => {
  const text = [
    'Cadre agent spec v2 (sovereign)',
    'agent: 11111111111111111111111111111112',
    'creator: 11111111111111111111111111111113',
    'spec sha256: 0afe55fb3ad4ce0669fedf9794842437a163da2b707fc9831b511d5e2d933be0',
    'Signing creates an agent that runs on its own judgment inside these bounds.',
    'After this you cannot withdraw its funds, export its key, pause it, delete it or edit this spec.',
    'Only the protocol-wide safety kill switch can stop it. It moves no funds.',
  ].join('\n');
  it('shows the warning panel', () => {
    const s = summarizeMessage(Buffer.from(text, 'utf8'));
    expect(s.headline).toBe('Create a sovereign agent');
    expect(s.warnings[0]).toMatch(
      /cannot withdraw this agent's funds, export its key, pause it, delete it or edit its spec/
    );
    expect(s.warnings.some(w => /kill switch/.test(w))).toBe(true);
    expect(s.notes?.[0]).toMatch(/moves no funds/);
    expect(describeSovereignSpec(text)!.rows.find(r => r.label === 'Agent')?.full).toBe(
      '11111111111111111111111111111112'
    );
  });
  it('a v1 spec message stays a plain message', () => {
    expect(summarizeMessage(Buffer.from('Cadre agent spec v1\nagent: x', 'utf8')).headline).toBe(
      'Sign a message'
    );
  });
});
