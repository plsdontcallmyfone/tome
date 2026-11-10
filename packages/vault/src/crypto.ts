// The vault's encryption: PBKDF2-SHA256 turns the password into an AES-256-GCM key; every write
// uses a fresh random 12-byte IV. WebCrypto only.
import { VaultError } from "./errors";
import { Bytes, fromBase64, randomBytes, toBase64, utf8 } from "./bytes";

/** PBKDF2 rounds for new vaults. Stored in each vault's header, so it can be raised later:
 *  a vault keeps opening with the count it was made with, and changing the password moves it
 *  up to the current value. */
export const PBKDF2_ITERATIONS = 600_000;
export const KDF_NAME = "PBKDF2-SHA256";
export const VAULT_VERSION = 1;
export const SALT_BYTES = 16;
export const IV_BYTES = 12;
export const MIN_PASSWORD_LENGTH = 10;

// A header outside these bounds was not written by this code. The upper bound also stops a
// planted header from freezing the page for minutes.
const MIN_ITERATIONS = 100_000;
const MAX_ITERATIONS = 10_000_000;

export interface Sealed {
  iv: string;
  data: string;
}

export function checkPasswordStrength(password: string): void {
  if (typeof password !== "string" || [...password].length < MIN_PASSWORD_LENGTH) {
    throw new VaultError("weak_password");
  }
}

export function validKdfParams(iterations: unknown, salt: unknown): boolean {
  if (typeof iterations !== "number" || !Number.isInteger(iterations)) return false;
  if (iterations < MIN_ITERATIONS || iterations > MAX_ITERATIONS) return false;
  if (typeof salt !== "string") return false;
  try {
    return fromBase64(salt).length === SALT_BYTES;
  } catch {
    return false;
  }
}

/** Derive the AES key. It is not extractable: once made, script can use it but cannot read it. */
export async function deriveKey(password: string, salt: Bytes, iterations: number): Promise<CryptoKey> {
  const material = utf8(password.normalize("NFKC"));
  try {
    const base = await crypto.subtle.importKey("raw", material, "PBKDF2", false, ["deriveKey"]);
    return await crypto.subtle.deriveKey(
      { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
      base,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    );
  } finally {
    material.fill(0);
  }
}

export function newSalt(): Bytes {
  return randomBytes(SALT_BYTES);
}

/** The header fields that decide how the vault decrypts are bound into every ciphertext, so a
 *  header edited to different values no longer matches the data. */
export function headerAad(iterations: number, saltB64: string, part: "data" | "check"): Bytes {
  return utf8(`tome-vault|${VAULT_VERSION}|${KDF_NAME}|${iterations}|${saltB64}|${part}`);
}

export async function seal(key: CryptoKey, plain: Bytes, aad: Bytes): Promise<Sealed> {
  const iv = randomBytes(IV_BYTES);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad }, key, plain);
  return { iv: toBase64(iv), data: toBase64(new Uint8Array(ct)) };
}

/** Decrypt, or null if the key, the IV, the ciphertext or the bound header do not match. */
export async function open(key: CryptoKey, sealed: Sealed, aad: Bytes): Promise<Bytes | null> {
  let iv: Bytes;
  let data: Bytes;
  try {
    iv = fromBase64(sealed.iv);
    data = fromBase64(sealed.data);
  } catch {
    return null;
  }
  if (iv.length !== IV_BYTES) return null;
  try {
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: aad }, key, data);
    return new Uint8Array(pt);
  } catch {
    return null;
  }
}

/** A fixed marker encrypted under the vault key. If it opens, the password is right, which lets
 *  the vault tell "wrong password" apart from "the data was changed". */
export const CHECK_MARKER = "tome-vault-check";
