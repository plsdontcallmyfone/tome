// Hyperliquid L1 action signing for the browser.
//
// This is the same scheme as packages/hl/src/{msgpack,signing,eip712}.ts, written again over
// Uint8Array because that package uses Node's Buffer and its index pulls in `fs`, neither of
// which exists in an extension panel or a web page. It is not a second opinion on the scheme:
// test/hl.test.ts proves the output is byte for byte what packages/hl's signL1Action gives for
// the same key, action and nonce, and packages/hl is itself proven against the vendor's vectors.
// If you change anything here, that test is the judge.
import { keccak_256 } from "@noble/hashes/sha3";
import { secp256k1 } from "@noble/curves/secp256k1";
import { Bytes, concat, fromHex, toHex, utf8 } from "./bytes";

export type HlValue = null | boolean | number | bigint | string | HlValue[] | { [key: string]: HlValue };
export type HlAction = { [key: string]: HlValue };
export interface HlSignature {
  r: string;
  s: string;
  v: number;
}

function u8(n: number): Bytes {
  return new Uint8Array([n]);
}

function be(n: bigint, bytes: number): Bytes {
  const b = new Uint8Array(bytes);
  let v = n;
  for (let i = bytes - 1; i >= 0; i--) {
    b[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return b;
}

function packInt(value: bigint): Bytes {
  if (value >= 0n) {
    if (value < 0x80n) return u8(Number(value));
    if (value <= 0xffn) return concat([u8(0xcc), be(value, 1)]);
    if (value <= 0xffffn) return concat([u8(0xcd), be(value, 2)]);
    if (value <= 0xffffffffn) return concat([u8(0xce), be(value, 4)]);
    if (value <= 0xffffffffffffffffn) return concat([u8(0xcf), be(value, 8)]);
    throw new Error("integer too large for msgpack");
  }
  if (value >= -0x20n) return u8(Number(0x100n + value));
  if (value >= -0x80n) return concat([u8(0xd0), be(BigInt.asUintN(8, value), 1)]);
  if (value >= -0x8000n) return concat([u8(0xd1), be(BigInt.asUintN(16, value), 2)]);
  if (value >= -0x80000000n) return concat([u8(0xd2), be(BigInt.asUintN(32, value), 4)]);
  if (value >= -0x8000000000000000n) return concat([u8(0xd3), be(BigInt.asUintN(64, value), 8)]);
  throw new Error("integer too small for msgpack");
}

function packStr(s: string): Bytes {
  const body = utf8(s);
  const n = body.length;
  if (n <= 0x1f) return concat([u8(0xa0 | n), body]);
  if (n <= 0xff) return concat([u8(0xd9), be(BigInt(n), 1), body]);
  if (n <= 0xffff) return concat([u8(0xda), be(BigInt(n), 2), body]);
  if (n <= 0xffffffff) return concat([u8(0xdb), be(BigInt(n), 4), body]);
  throw new Error("string too long for msgpack");
}

function packArrayHeader(n: number): Bytes {
  if (n <= 0x0f) return u8(0x90 | n);
  if (n <= 0xffff) return concat([u8(0xdc), be(BigInt(n), 2)]);
  if (n <= 0xffffffff) return concat([u8(0xdd), be(BigInt(n), 4)]);
  throw new Error("array too long for msgpack");
}

function packMapHeader(n: number): Bytes {
  if (n <= 0x0f) return u8(0x80 | n);
  if (n <= 0xffff) return concat([u8(0xde), be(BigInt(n), 2)]);
  if (n <= 0xffffffff) return concat([u8(0xdf), be(BigInt(n), 4)]);
  throw new Error("map too long for msgpack");
}

function packFloat64(x: number): Bytes {
  const b = new Uint8Array(9);
  b[0] = 0xcb;
  new DataView(b.buffer).setFloat64(1, x, false);
  return b;
}

/** msgpack exactly as packages/hl's `packb` (which mirrors msgpack-python's width choices). */
export function packb(value: HlValue | undefined): Bytes {
  if (value === null || value === undefined) return u8(0xc0);
  if (typeof value === "boolean") return u8(value ? 0xc3 : 0xc2);
  if (typeof value === "bigint") return packInt(value);
  if (typeof value === "number") {
    if (Number.isInteger(value)) {
      if (!Number.isSafeInteger(value)) throw new Error("integer exceeds Number.MAX_SAFE_INTEGER, pass a bigint");
      return packInt(BigInt(value));
    }
    return packFloat64(value);
  }
  if (typeof value === "string") return packStr(value);
  if (Array.isArray(value)) {
    const parts = [packArrayHeader(value.length)];
    for (const item of value) parts.push(packb(item));
    return concat(parts);
  }
  if (typeof value === "object") {
    const keys = Object.keys(value);
    const parts = [packMapHeader(keys.length)];
    for (const k of keys) {
      parts.push(packStr(k));
      parts.push(packb(value[k]));
    }
    return concat(parts);
  }
  throw new Error("unsupported msgpack value");
}

function keccak(b: Uint8Array): Bytes {
  return keccak_256(b) as Bytes;
}

function left32(b: Uint8Array): Bytes {
  const out = new Uint8Array(32);
  out.set(b, 32 - b.length);
  return out;
}

export function isEvmAddress(a: unknown): a is string {
  return typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a);
}

/** `action_hash` in the vendor's signing.py. */
export function hlActionHash(
  action: HlAction,
  vaultAddress: string | null,
  nonce: number | bigint,
  expiresAfter: number | bigint | null
): Bytes {
  const parts: Uint8Array[] = [packb(action), be(BigInt.asUintN(64, BigInt(nonce)), 8)];
  if (vaultAddress === null) {
    parts.push(u8(0x00));
  } else {
    if (!isEvmAddress(vaultAddress)) throw new Error("vault address must be 0x and 40 hex characters");
    parts.push(u8(0x01), fromHex(vaultAddress.slice(2)));
  }
  if (expiresAfter !== null && expiresAfter !== undefined) {
    // A 0x00 byte and then the value: that is what the vendor does.
    parts.push(u8(0x00), be(BigInt.asUintN(64, BigInt(expiresAfter)), 8));
  }
  return keccak(concat(parts));
}

// EIP-712 for the one struct the L1 scheme signs: Agent(string source, bytes32 connectionId)
// under the fixed domain Exchange / 1 / 1337 / 0x0.
const DOMAIN_SEPARATOR: Bytes = keccak(
  concat([
    keccak(utf8("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)")),
    keccak(utf8("Exchange")),
    keccak(utf8("1")),
    left32(be(1337n, 2)),
    left32(new Uint8Array(20)),
  ])
);
const AGENT_TYPEHASH: Bytes = keccak(utf8("Agent(string source,bytes32 connectionId)"));

/** The 32-byte digest an L1 action is signed over. */
export function hlL1Digest(
  action: HlAction,
  vaultAddress: string | null,
  nonce: number | bigint,
  expiresAfter: number | bigint | null,
  isMainnet: boolean
): Bytes {
  const connectionId = hlActionHash(action, vaultAddress, nonce, expiresAfter);
  const struct = keccak(concat([AGENT_TYPEHASH, keccak(utf8(isMainnet ? "a" : "b")), connectionId]));
  return keccak(concat([new Uint8Array([0x19, 0x01]), DOMAIN_SEPARATOR, struct]));
}

/** Sign a digest with a raw 32-byte key. r and s are minimal-length hex, as the vendor emits. */
export function signDigestBytes(digest: Uint8Array, privateKey: Uint8Array): HlSignature {
  const sig = secp256k1.sign(digest, privateKey, { lowS: true, prehash: false });
  return { r: `0x${sig.r.toString(16)}`, s: `0x${sig.s.toString(16)}`, v: 27 + sig.recovery };
}

/** Lowercase 0x address of a raw 32-byte secp256k1 key. Throws on an out-of-range key. */
export function evmAddress(privateKey: Uint8Array): string {
  const pub = secp256k1.getPublicKey(privateKey, false);
  return `0x${toHex(keccak(pub.subarray(1)).subarray(12))}`;
}

/** The address a signature over `digest` recovers to. */
export function recoverEvmAddress(digest: Uint8Array, sig: HlSignature): string {
  const recovery = sig.v - 27;
  if (recovery !== 0 && recovery !== 1) throw new Error("unexpected v");
  const pub = new secp256k1.Signature(BigInt(sig.r), BigInt(sig.s), recovery).recoverPublicKey(digest).toBytes(false);
  return `0x${toHex(keccak(pub.subarray(1)).subarray(12))}`;
}

/** What the vault will sign for Hyperliquid: placing, changing and cancelling orders and setting
 *  leverage. Nothing that moves money (transfers, withdrawals, sub-account or vault funding) is
 *  on this list, and none may be added: tome is not a wallet. */
export const HL_SIGNABLE_ACTION_TYPES = [
  "order",
  "cancel",
  "cancelByCloid",
  "modify",
  "batchModify",
  "updateLeverage",
  "scheduleCancel",
] as const;

export function isHlMainnet(network: string): boolean {
  return /(^|:)mainnet$/i.test(network.trim());
}
