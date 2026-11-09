// The mandate program (Cadre repo token/programs/mandate, docs/TRADING.md) in plain words:
// open (deposit, agent, every limit, fee terms, the user's control), revoke, withdraw,
// pause through set_limits, and an agent swap flagged as something a person never signs.
// Instruction bytes are built the way cadre-api's /v1/tx/mandate-* builders build them.
import { PublicKey, Transaction, TransactionInstruction } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';

import { b58 } from '../core/bytes';
import { MANDATE_PROGRAMS, decodeMandateIx } from '../mandate-decode';
import { disc } from '../solana/programs';
import { parseMessage } from '../solana/tx';
import { summarizeSolanaTx } from '../summary';

const PROGRAM = Object.keys(MANDATE_PROGRAMS)[0];
const ME = new PublicKey(new Uint8Array(32).fill(3));
const AGENT = new PublicKey(new Uint8Array(32).fill(5));
const MINT = new PublicKey(new Uint8Array(32).fill(6));
const BH = b58(new Uint8Array(32).fill(4));
const u64 = (n: bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(n);
  return b;
};
const u16 = (n: number) => {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
};
const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
};
function limits(paused = false) {
  const mints = Buffer.concat([MINT.toBuffer(), Buffer.alloc(96)]);
  return Buffer.concat([
    Buffer.from([2, 0, 1]),
    mints,
    u64(20_000_000n),
    u64(300_000_000n),
    u32(86_400),
    u16(48),
    u16(300),
    u64(1_000_000_000n),
    u16(100),
    u64(0n),
    Buffer.from([paused ? 1 : 0]),
  ]);
}
const ix = (data: Buffer, n = 4) =>
  new TransactionInstruction({
    programId: new PublicKey(PROGRAM),
    keys: [
      { pubkey: ME, isSigner: true, isWritable: true },
      ...Array.from({ length: n - 1 }, (_, i) => ({
        pubkey: new PublicKey(new Uint8Array(32).fill(20 + i)),
        isSigner: false,
        isWritable: true,
      })),
    ],
    data,
  });
function summary(i: TransactionInstruction) {
  const tx = new Transaction({ feePayer: ME, recentBlockhash: BH }).add(i);
  return summarizeSolanaTx(parseMessage(tx.serializeMessage()), { me: ME.toBase58() });
}

describe('mandate decoder', () => {
  it('open: deposit, agent, limits and fee terms in words; the user keeps control', () => {
    const data = Buffer.concat([
      Buffer.from(disc('open')),
      u64(7n),
      AGENT.toBuffer(),
      AGENT.toBuffer(),
      limits(),
      u16(2_000),
      u32(86_400),
      u64(100_000_000n),
    ]);
    expect(limits().length).toBe(174);
    const s = summary(ix(data));
    expect(s.headline).toMatch(/trade 0\.1 native coin for you/);
    const all = s.sections.flatMap(x => x.rows.map(r => `${r.label}: ${r.value}`)).join('\n');
    expect(all).toContain('Largest trade: 0.02 native coin');
    expect(all).toContain('Per window: 0.3 native coin and 48 trades every 24 h');
    expect(all).toContain('Slippage: at most 3%');
    expect(all).toMatch(/20% of realized profit above the high-water mark/);
    expect(all).toMatch(
      /withdraw coins or tokens, pause, change limits or revoke the agent at any time/
    );
    expect(s.warnings.join(' ')).not.toMatch(/cannot decode/);
  });
  it('revoke, withdraw, pause and set_agent', () => {
    expect(summary(ix(Buffer.from(disc('revoke')), 2)).headline).toBe('Revoke the agent');
    expect(
      summary(ix(Buffer.concat([Buffer.from(disc('withdraw_sol')), u64(395_000_000n)]))).headline
    ).toBe('Withdraw 0.395 native coin to your wallet');
    expect(
      summary(ix(Buffer.concat([Buffer.from(disc('set_limits')), limits(true)]), 2)).headline
    ).toBe('Pause the agent');
    const r = decodeMandateIx(
      PROGRAM,
      Buffer.concat([Buffer.from(disc('set_agent')), AGENT.toBuffer()]),
      () => ME.toBase58()
    );
    expect(r?.rows[1].value).toMatch(/can no longer trade/);
  });
  it('an agent swap is flagged; other programs are not decoded here', () => {
    const s = summary(
      ix(Buffer.concat([Buffer.from(disc('swap')), Buffer.from([0]), u64(10_000_000n), u64(1n)]), 6)
    );
    expect(s.headline).toBe('Agent buy from a trading account');
    expect(s.warnings.join(' ')).toMatch(/a person normally never signs it/);
    expect(
      decodeMandateIx(b58(new Uint8Array(32).fill(9)), Buffer.from(disc('revoke')), () => '')
    ).toBeNull();
  });
});
