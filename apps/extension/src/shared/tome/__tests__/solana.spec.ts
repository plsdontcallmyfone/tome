// Solana side: message bytes and signatures against @solana/web3.js.
import {
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';
import { describe, expect, it } from 'vitest';

import { b58, fromHex, hex } from '../core/bytes';
import { pubkeyOf, signRaw, verifyRaw } from '../core/crypto';
import {
  Instruction,
  buildSigned,
  compileLegacy,
  insertSignature,
  parseMessage,
  parseTransaction,
  pk,
  serializeMessage,
  systemTransfer,
} from '../solana/tx';

const seed = fromHex('b5802e2c4b58c29279a877868859e11d9c2ae86ee8bdb15ab912176fa6e74c9e');
const me = pubkeyOf(seed);
const mint = pk('8eJrnVjzdEYGYMF8hx1bTfxi5wSANT41fV5c3bCKpump');
const P = (b: Uint8Array) => new PublicKey(b);

describe('message compile vs web3.js', () => {
  const toW3 = (ix: Instruction) =>
    new TransactionInstruction({
      programId: P(ix.programId),
      keys: ix.keys.map(k => ({
        pubkey: P(k.pubkey),
        isSigner: k.isSigner,
        isWritable: k.isWritable,
      })),
      data: Buffer.from(ix.data),
    });
  const blockhash = 'EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k';
  const cases: Record<string, Instruction[]> = {
    'sol transfer': [systemTransfer(me, mint, 5000n)],
    'two transfers': [systemTransfer(me, mint, 5000n), systemTransfer(me, mint, 7n)],
  };
  for (const [name, ixs] of Object.entries(cases)) {
    it(name, () => {
      const ours = serializeMessage(compileLegacy(ixs, me, pk(blockhash)));
      const t = new Transaction({ feePayer: P(me), recentBlockhash: blockhash });
      ixs.forEach(ix => t.add(toW3(ix)));
      expect(hex(ours)).toBe(hex(new Uint8Array(t.serializeMessage())));
      const signed = buildSigned(ixs, seed, me, blockhash);
      const kp = Keypair.fromSeed(seed);
      t.sign(kp);
      expect(hex(signed.tx)).toBe(hex(new Uint8Array(t.serialize())));
    });
  }
  it('parses v0 messages and inserts a signature', () => {
    const kp = Keypair.fromSeed(seed);
    const msg = new TransactionMessage({
      payerKey: kp.publicKey,
      recentBlockhash: blockhash,
      instructions: [
        SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: P(mint), lamports: 1 }),
      ],
    }).compileToV0Message();
    const vt = new VersionedTransaction(msg);
    const bytes = new Uint8Array(vt.serialize());
    const p = parseTransaction(bytes);
    expect(p.parsed.version).toBe(0);
    expect(b58(p.parsed.staticKeys[0])).toBe(kp.publicKey.toBase58());
    const sig = signRaw(seed, p.message);
    const out = insertSignature(bytes, me, sig);
    const back = VersionedTransaction.deserialize(out);
    expect(
      verifyRaw(new Uint8Array(back.signatures[0]), new Uint8Array(back.message.serialize()), me)
    ).toBe(true);
    expect(parseMessage(new Uint8Array(msg.serialize())).instructions.length).toBe(1);
  });
});
