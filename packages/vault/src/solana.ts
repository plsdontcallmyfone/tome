// Solana keys and transaction signing without @solana/web3.js.
//
// A serialized transaction is: a compact-u16 count of signatures, that many 64-byte signature
// slots, then the message. The message is what gets signed, whole (for a v0 transaction that
// includes its leading version byte). Its header says how many accounts must sign, and the first
// that many account keys are the signers, in the same order as the signature slots. So signing is:
// find our public key among those, ed25519-sign the message bytes, write the result into the
// slot with the same index. Nothing else in the transaction is touched.
import { ed25519 } from "@noble/curves/ed25519";
import { base58 } from "@scure/base";
import { Bytes, copy, equalBytes } from "./bytes";

export function solanaAddress(publicKey: Uint8Array): string {
  return base58.encode(publicKey);
}

export type SolSecretFormat = "base58" | "json";

/** Parse a 64-byte Solana secret key (32-byte seed then the 32-byte public key), given as
 *  base58 or as a JSON array of 64 numbers. Returns null if it is not one. Never throws and
 *  never echoes the input. */
export function parseSolanaSecret(input: string): { secret: Bytes; format: SolSecretFormat } | null {
  const text = input.trim();
  let bytes: Uint8Array | null = null;
  let format: SolSecretFormat = "base58";
  if (text.startsWith("[")) {
    format = "json";
    try {
      const arr: unknown = JSON.parse(text);
      if (Array.isArray(arr) && arr.length === 64 && arr.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
        bytes = Uint8Array.from(arr as number[]);
      }
    } catch {
      bytes = null;
    }
  } else {
    try {
      bytes = base58.decode(text);
    } catch {
      bytes = null;
    }
  }
  if (!bytes || bytes.length !== 64) {
    bytes?.fill(0);
    return null;
  }
  const secret = copy(bytes);
  bytes.fill(0);
  // The second half must be the public key of the first half, or this is not a real keypair.
  if (!equalBytes(ed25519.getPublicKey(secret.subarray(0, 32)), secret.subarray(32))) {
    secret.fill(0);
    return null;
  }
  return { secret, format };
}

export function formatSolanaSecret(secret: Uint8Array, format: SolSecretFormat): string {
  return format === "json" ? `[${Array.from(secret).join(",")}]` : base58.encode(secret);
}

function readCompactU16(b: Uint8Array, at: number): { value: number; next: number } {
  let value = 0;
  for (let i = 0; i < 3; i++) {
    const byte = b[at + i];
    if (byte === undefined) throw new Error("truncated");
    value |= (byte & 0x7f) << (7 * i);
    if ((byte & 0x80) === 0) return { value, next: at + i + 1 };
  }
  throw new Error("bad length prefix");
}

export interface ParsedSolanaTx {
  version: "legacy" | 0;
  signatureCount: number;
  /** Offset of the first signature slot. */
  signaturesAt: number;
  /** The bytes that are signed. A view into the transaction, not a copy. */
  message: Uint8Array;
  /** The accounts that must sign, in slot order. Views into the transaction. */
  signers: Uint8Array[];
}

/** Read just enough of a serialized transaction to sign it. Throws a plain Error if the bytes
 *  are not a well-formed legacy or v0 transaction. */
export function parseSolanaTx(tx: Uint8Array): ParsedSolanaTx {
  const sigs = readCompactU16(tx, 0);
  const signaturesAt = sigs.next;
  const messageAt = signaturesAt + sigs.value * 64;
  if (messageAt >= tx.length) throw new Error("truncated");
  let at = messageAt;
  let version: "legacy" | 0 = "legacy";
  const first = tx[at]!;
  if (first & 0x80) {
    if ((first & 0x7f) !== 0) throw new Error("unsupported transaction version");
    version = 0;
    at += 1;
  }
  if (at + 3 > tx.length) throw new Error("truncated");
  const required = tx[at]!;
  at += 3;
  const keys = readCompactU16(tx, at);
  at = keys.next;
  if (required === 0 || required > keys.value) throw new Error("bad header");
  if (sigs.value !== required) throw new Error("signature count does not match the header");
  if (at + keys.value * 32 + 32 > tx.length) throw new Error("truncated");
  const signers: Uint8Array[] = [];
  for (let i = 0; i < required; i++) signers.push(tx.subarray(at + i * 32, at + (i + 1) * 32));
  return { version, signatureCount: sigs.value, signaturesAt, message: tx.subarray(messageAt), signers };
}

/** Sign `tx` with a 64-byte secret key and return a new transaction with the signature in the
 *  signer's slot. Returns null if this key is not one of the transaction's signers. */
export function signSolanaTxBytes(tx: Uint8Array, secret: Uint8Array): Bytes | null {
  const parsed = parseSolanaTx(tx);
  const publicKey = secret.subarray(32, 64);
  const index = parsed.signers.findIndex((k) => equalBytes(k, publicKey));
  if (index < 0) return null;
  const signature = ed25519.sign(parsed.message, secret.subarray(0, 32));
  const out = copy(tx);
  out.set(signature, parsed.signaturesAt + index * 64);
  return out;
}
