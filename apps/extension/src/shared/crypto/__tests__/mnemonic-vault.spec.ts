import { describe, expect, it } from 'vitest';

import { decryptPhrase, encryptPhrase } from '../mnemonic-vault';
import vectors from './vault-vectors.json';

// Vectors written by the original vault cipher implementation (the wallet's vault format)
// with a fixed salt.
describe('vault cipher (byte compatible with existing vaults)', () => {
  for (const v of vectors) {
    it(`decrypts and re-encrypts: ${v.phrase.split(' ').length} words`, async () => {
      expect(await decryptPhrase(v.encrypted, v.password)).toBe(v.phrase);
      const salt = new Uint8Array(16).fill(v.saltFill);
      expect(await encryptPhrase(v.phrase, v.password, salt)).toBe(v.encrypted);
    });
  }
  it('refuses a wrong password', async () => {
    await expect(decryptPhrase(vectors[0].encrypted, 'nope')).rejects.toThrow(/Wrong password/);
  });
  it('still decrypts when WebCrypto PBKDF2 is unavailable (noble fallback)', async () => {
    const original = crypto.subtle.deriveBits;
    crypto.subtle.deriveBits = () => Promise.reject(new Error('no native PBKDF2'));
    try {
      expect(await decryptPhrase(vectors[0].encrypted, vectors[0].password)).toBe(
        vectors[0].phrase
      );
    } finally {
      crypto.subtle.deriveBits = original;
    }
  });
  it('round-trips with a random salt', async () => {
    const enc = await encryptPhrase(vectors[1].phrase, 'pw');
    expect(await decryptPhrase(enc, 'pw')).toBe(vectors[1].phrase);
  });
});
