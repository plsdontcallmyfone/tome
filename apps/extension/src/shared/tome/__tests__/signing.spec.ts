// Solana message signing guards and the approval summaries for transfers and messages.
import { Keypair, PublicKey, SystemProgram, Transaction } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';

import { fromHex, utf8 } from '../core/bytes';
import { pubkeyOf, verifyRaw } from '../core/crypto';
import { signSolanaMessage } from '../core/sign';
import { parseMessage } from '../solana/tx';
import { summarizeMessage, summarizeSolanaTx } from '../summary';

const seed = fromHex('b5802e2c4b58c29279a877868859e11d9c2ae86ee8bdb15ab912176fa6e74c9e');
const pub = pubkeyOf(seed);

function transferMessage(lamports: number) {
  const kp = Keypair.fromSeed(seed);
  const t = new Transaction({
    feePayer: kp.publicKey,
    recentBlockhash: 'EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k',
  }).add(
    SystemProgram.transfer({
      fromPubkey: kp.publicKey,
      toPubkey: new PublicKey(new Uint8Array(32).fill(7)),
      lamports,
    })
  );
  return { kp, bytes: new Uint8Array(t.serializeMessage()) };
}

describe('Solana signMessage guards', () => {
  it('signs plain text raw (ed25519 over the bytes, as every Solana wallet does)', () => {
    const m = utf8('Sign in to example.com');
    expect(verifyRaw(signSolanaMessage(seed, m), m, pub)).toBe(true);
  });
  it('refuses a Solana transaction message', () => {
    expect(() => signSolanaMessage(seed, transferMessage(1).bytes)).toThrow(
      /transaction; use signTransaction/
    );
  });
});

describe('approval summaries', () => {
  it('decodes a Solana SOL transfer', () => {
    const { kp, bytes } = transferMessage(1_500_000_000);
    const s = summarizeSolanaTx(parseMessage(bytes), { me: kp.publicKey.toBase58() });
    expect(s.headline).toBe('Send 1.5 SOL');
    expect(s.warnings).toHaveLength(0);
  });
  it('flags binary messages', () => {
    expect(summarizeMessage(Uint8Array.of(0, 1, 2)).warnings.length).toBe(1);
    expect(summarizeMessage(utf8('hi')).warnings.length).toBe(0);
  });
  it('names the domain of a sign-in message', () => {
    const s = summarizeMessage(
      utf8('tome.test wants you to sign in with your Solana account:\nx'),
      {
        origin: 'https://tome.test',
      }
    );
    expect(s.headline).toBe('Sign in to tome.test');
    expect(s.warnings).toEqual([]);
  });
});
