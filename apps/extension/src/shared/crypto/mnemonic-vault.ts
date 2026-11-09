// The wallet's vault cipher, implemented here, byte for byte
// compatible with its encryptMnemonic / decryptMnemonic (so vaults written by earlier builds
// or by earlier builds of this wallet still unlock):
//
//   keys = PBKDF2-SHA512(password, salt[16], 100000 iterations, 48 bytes)
//   encKey = keys[0..16], macKey = keys[16..32], iv = keys[32..48]
//   ct = AES-128-CBC(encKey, iv, BIP-39 entropy of the phrase)
//   out = salt || HMAC-SHA256(macKey, salt || ct) || ct
//
// `password` is the argon2 encryptionKey hex the wallet derives (see generate-encryption-key).
import { hmac } from '@noble/hashes/hmac';
import { pbkdf2Async } from '@noble/hashes/pbkdf2';
import { sha256 } from '@noble/hashes/sha256';
import { sha512 } from '@noble/hashes/sha512';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';
import { entropyToMnemonic, mnemonicToEntropy, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';

const ITERATIONS = 100000;

// WebCrypto's native PBKDF2 (same bytes, milliseconds); noble's JS one took about 3 s, and the
// popup runs this on every open to restore the session. noble stays as the fallback.
async function pbkdf2Sha512(password: Uint8Array, salt: Uint8Array): Promise<Uint8Array> {
  try {
    const base = await crypto.subtle.importKey('raw', password, 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-512', salt, iterations: ITERATIONS },
      base,
      48 * 8
    );
    return new Uint8Array(bits);
  } catch {
    return pbkdf2Async(sha512, password, salt, { c: ITERATIONS, dkLen: 48 });
  }
}

async function keys(password: string, salt: Uint8Array) {
  const k = await pbkdf2Sha512(utf8ToBytes(password), salt);
  return { encKey: k.slice(0, 16), macKey: k.slice(16, 32), iv: k.slice(32, 48) };
}

async function aesCbc(
  mode: 'encrypt' | 'decrypt',
  key: Uint8Array,
  iv: Uint8Array,
  data: Uint8Array
) {
  const k = await crypto.subtle.importKey('raw', key, 'AES-CBC', false, [mode]);
  const fn = mode === 'encrypt' ? crypto.subtle.encrypt : crypto.subtle.decrypt;
  return new Uint8Array(await fn.call(crypto.subtle, { name: 'AES-CBC', iv }, k, data));
}

function concat(...parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function equal(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

/** Encrypts a BIP-39 phrase; returns hex. `salt` is for tests only (default: 16 random bytes). */
export async function encryptPhrase(phrase: string, password: string, salt?: Uint8Array) {
  let entropy: Uint8Array;
  try {
    entropy = mnemonicToEntropy(phrase, wordlist);
  } catch {
    throw new Error('Not a valid bip39 mnemonic');
  }
  const s = salt ?? crypto.getRandomValues(new Uint8Array(16));
  const { encKey, macKey, iv } = await keys(password, s);
  const ct = await aesCbc('encrypt', encKey, iv, entropy);
  return bytesToHex(concat(s, hmac(sha256, macKey, concat(s, ct)), ct));
}

export async function decryptPhrase(encryptedHex: string, password: string) {
  const data = hexToBytes(encryptedHex);
  const salt = data.slice(0, 16);
  const mac = data.slice(16, 48);
  const ct = data.slice(48);
  const { encKey, macKey, iv } = await keys(password, salt);
  if (!equal(hmac(sha256, macKey, concat(salt, ct)), mac))
    throw new Error('Wrong password (HMAC mismatch)');
  let phrase: string;
  try {
    phrase = entropyToMnemonic(await aesCbc('decrypt', encKey, iv, ct), wordlist);
  } catch {
    throw new Error('Wrong password (invalid plaintext)');
  }
  if (!validateMnemonic(phrase, wordlist)) throw new Error('Wrong password (invalid plaintext)');
  return phrase;
}
