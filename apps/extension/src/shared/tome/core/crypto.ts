// ed25519 + hashes. A Solana keypair is seed || pubkey.
import { ed25519 } from '@noble/curves/ed25519';
import { sha256 as nobleSha256 } from '@noble/hashes/sha256';

import { concat } from './bytes';

export const pubkeyOf = (seed: Uint8Array) => ed25519.getPublicKey(seed);
export const signRaw = (seed: Uint8Array, msg: Uint8Array) => ed25519.sign(msg, seed);
export const verifyRaw = (sig: Uint8Array, msg: Uint8Array, pub: Uint8Array) => {
  try {
    return ed25519.verify(sig, msg, pub);
  } catch {
    return false;
  }
};

export const sha256 = (...parts: Uint8Array[]) => nobleSha256(concat(...parts));

/** Solana: a valid PDA must not be on the curve. */
export function isOnCurve(b: Uint8Array): boolean {
  try {
    ed25519.ExtendedPoint.fromHex(b);
    return true;
  } catch {
    return false;
  }
}

/** Accepts a 32-byte seed or a 64-byte Solana secret key (seed || pubkey, checked). */
export function seedFromSecret(sk: Uint8Array): Uint8Array {
  if (sk.length === 32) return sk.slice();
  if (sk.length === 64) {
    const seed = sk.slice(0, 32);
    const pub = pubkeyOf(seed);
    for (let i = 0; i < 32; i++)
      if (pub[i] !== sk[32 + i]) throw new Error('secret key halves do not match');
    return seed;
  }
  throw new Error(`a secret key is 32 or 64 bytes, got ${sk.length}`);
}
