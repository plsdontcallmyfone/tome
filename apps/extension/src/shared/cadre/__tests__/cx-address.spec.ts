// Cx address format (Cadre repo docs/SPEC.md 2.1) against the shared vectors, plus the
// Phantom mirroring proof: a Phantom seed phrase gives the same keys here.
import { Keypair } from '@solana/web3.js';
import { createHmac, pbkdf2Sync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { b58, hex, isAddress, isSolanaAddress, key32 } from '../core/bytes';
import { pubkeyOf } from '../core/crypto';
import {
  CxError,
  displayCx,
  parseAddress,
  sameAddress,
  shortAddress,
  shortCx,
  toBase58,
  toCx,
} from '../core/cx-address';
import { seedFromMnemonic } from '../core/vault';
import { FIXTURES } from './repo-paths';

const V = JSON.parse(readFileSync(resolve(FIXTURES, 'vectors/cx-address.json'), 'utf8'));

describe('Cx address vectors', () => {
  it('encodes, shortens and round trips every shared vector', () => {
    for (const v of V.valid) {
      const k = Uint8Array.from(Buffer.from(v.hex, 'hex'));
      expect(toCx(k)).toBe(v.cx);
      expect(shortCx(k)).toBe(v.short);
      expect(toBase58(k)).toBe(v.base58);
      for (const form of [v.cx, v.cx_lowercase, v.base58]) {
        expect(hex(parseAddress(form))).toBe(v.hex);
        expect(hex(key32(form))).toBe(v.hex);
        expect(isAddress(form)).toBe(true);
      }
      expect(displayCx(v.cx_lowercase)).toBe(v.cx);
      expect(shortAddress(v.base58)).toBe(v.short);
      expect(sameAddress(v.cx, v.base58)).toBe(true);
    }
  });
  it('refuses a wrong casing (checksum) and malformed input with its error code', () => {
    for (const v of V.invalid) {
      expect(() => parseAddress(v.input)).toThrow(CxError);
      try {
        parseAddress(v.input);
      } catch (e) {
        expect((e as CxError).code).toBe(v.error);
      }
      expect(isAddress(v.input)).toBe(false);
    }
    const bad = V.invalid.find((v: { error: string }) => v.error === 'checksum');
    expect(() => key32(bad.input)).toThrow(/checksum failed/);
  });
  it('Solana fields stay base58 only', () => {
    const v = V.valid[0];
    expect(isSolanaAddress(v.base58)).toBe(true);
    expect(isSolanaAddress(v.cx)).toBe(false);
  });
});

// Independent reference: BIP-39 seed and SLIP-0010 ed25519 derivation written here with
// node:crypto only, and the public key from @solana/web3.js Keypair.fromSeed (tweetnacl),
// none of which the wallet's own path (@scure/bip39, @noble/hashes, @noble/curves) uses.
function referenceSeed(mnemonic: string, index: number): Uint8Array {
  const bip39 = pbkdf2Sync(Buffer.from(mnemonic.normalize('NFKD')), 'mnemonic', 2048, 64, 'sha512');
  let I = createHmac('sha512', 'ed25519 seed').update(bip39).digest();
  for (const i of [44, 501, index, 0]) {
    const idx = Buffer.alloc(4);
    idx.writeUInt32BE((i | 0x80000000) >>> 0);
    I = createHmac('sha512', I.subarray(32))
      .update(Buffer.concat([Buffer.alloc(1), I.subarray(0, 32), idx]))
      .digest();
  }
  return Uint8Array.from(I.subarray(0, 32));
}

describe("Phantom mirroring (m/44'/501'/i'/0')", () => {
  // Public BIP-39 test mnemonic. Account 0 on the Solana path is the widely published
  // HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk (the address Phantom, Solflare and
  // solana-keygen with --derivation-path m/44'/501'/0'/0' show for this phrase).
  const MNEMONIC =
    'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
  const EXPECTED = [
    {
      base58: 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk',
      cx: 'Cxf036276246A75b9de3349ed42b15E232f6518FC20f5FCd4f1D64E81F9bD258f7',
    },
    {
      base58: 'Hh8QwFUA6MtVu1qAoq12ucvFHNwCcVTV7hpWjeY1Hztb',
      cx: 'CxF8029acF5cbcbDD5AC46Ec147F3B78a3Df6E5022EF0411dB2bAb650d329A4Cd4',
    },
    {
      base58: '7WktogJEd2wQ9eH2oWusmcoFTgeYi6rS632UviTBJ2jm',
      cx: 'Cx60C5985F58a32Ff8aB91e2Fbd1d211B8DE6b4acC4f6Ce4458830Efc0c801ca1c',
    },
  ];
  it('accounts 0..2 match the reference keys, base58 and Cx', () => {
    EXPECTED.forEach((e, i) => {
      const ours = seedFromMnemonic(MNEMONIC, i);
      const ref = referenceSeed(MNEMONIC, i);
      // private keys compared in memory only, never printed
      expect(hex(ours) === hex(ref)).toBe(true);
      const pk = pubkeyOf(ours);
      expect(b58(pk)).toBe(Keypair.fromSeed(ref).publicKey.toBase58());
      expect(b58(pk)).toBe(e.base58);
      expect(toCx(pk)).toBe(e.cx);
      expect(sameAddress(e.cx, e.base58)).toBe(true);
    });
  });
});
