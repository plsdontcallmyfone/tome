// EIP-712 typed-data hashing and secp256k1 signing, for the two schemes Hyperliquid uses.
//
// Only the subset EIP-712 needs here is implemented: a flat struct whose fields are `string`,
// `address`, `bytes32`, `bool` or `uintN`. Hyperliquid has no nested-struct or dynamic-array
// action payloads, and implementing more would be unverifiable surface.
//
// Built on @noble/hashes and @noble/curves, already in this repo's dependency tree (they are
// what @solana/web3.js uses). No new dependency, and no ethers/viem, which are not root deps.
import { keccak_256 } from "@noble/hashes/sha3";
import { secp256k1 } from "@noble/curves/secp256k1";

export interface TypedField {
  name: string;
  type: string;
}

export interface Eip712Domain {
  name: string;
  version: string;
  chainId: number;
  verifyingContract: string;
}

export interface Signature {
  r: string;
  s: string;
  v: number;
}

export function keccak(data: Buffer | Uint8Array): Buffer {
  return Buffer.from(keccak_256(data));
}

function hexToBytes(hex: string): Buffer {
  const h = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (h.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(h)) {
    throw new Error(`not hex: ${hex}`);
  }
  return Buffer.from(h, "hex");
}

function left32(b: Buffer): Buffer {
  if (b.length > 32) throw new Error("value wider than 32 bytes");
  return Buffer.concat([Buffer.alloc(32 - b.length), b]);
}

function encodeType(primaryType: string, fields: TypedField[]): string {
  return `${primaryType}(${fields.map((f) => `${f.type} ${f.name}`).join(",")})`;
}

function encodeValue(type: string, value: unknown): Buffer {
  if (type === "string") {
    return keccak(Buffer.from(String(value), "utf8"));
  }
  if (type === "address") {
    const b = hexToBytes(String(value));
    if (b.length !== 20) throw new Error(`address must be 20 bytes: ${value}`);
    return left32(b);
  }
  if (type === "bytes32") {
    const b = value instanceof Uint8Array ? Buffer.from(value) : hexToBytes(String(value));
    if (b.length !== 32) throw new Error("bytes32 must be 32 bytes");
    return b;
  }
  if (type === "bool") {
    return left32(Buffer.from([value ? 1 : 0]));
  }
  if (/^uint\d+$/.test(type)) {
    const n = typeof value === "bigint" ? value : BigInt(String(value));
    if (n < 0n) throw new Error(`negative value for ${type}`);
    let hex = n.toString(16);
    if (hex.length % 2) hex = `0${hex}`;
    return left32(Buffer.from(hex, "hex"));
  }
  throw new Error(`unsupported EIP-712 field type: ${type}`);
}

export function hashStruct(
  primaryType: string,
  fields: TypedField[],
  message: Record<string, unknown>
): Buffer {
  const parts: Buffer[] = [keccak(Buffer.from(encodeType(primaryType, fields), "utf8"))];
  for (const f of fields) {
    if (!(f.name in message)) {
      throw new Error(`EIP-712 message is missing field "${f.name}" for ${primaryType}`);
    }
    parts.push(encodeValue(f.type, message[f.name]));
  }
  return keccak(Buffer.concat(parts));
}

const DOMAIN_FIELDS: TypedField[] = [
  { name: "name", type: "string" },
  { name: "version", type: "string" },
  { name: "chainId", type: "uint256" },
  { name: "verifyingContract", type: "address" },
];

export function domainSeparator(domain: Eip712Domain): Buffer {
  return hashStruct("EIP712Domain", DOMAIN_FIELDS, domain as unknown as Record<string, unknown>);
}

/** The EIP-191 / EIP-712 digest: keccak(0x19 0x01 || domainSeparator || hashStruct(message)). */
export function typedDataDigest(
  domain: Eip712Domain,
  primaryType: string,
  fields: TypedField[],
  message: Record<string, unknown>
): Buffer {
  return keccak(
    Buffer.concat([
      Buffer.from([0x19, 0x01]),
      domainSeparator(domain),
      hashStruct(primaryType, fields, message),
    ])
  );
}

export function privateKeyToAddress(privateKeyHex: string): string {
  const priv = hexToBytes(privateKeyHex);
  if (priv.length !== 32) throw new Error("private key must be 32 bytes");
  const pub = secp256k1.getPublicKey(priv, false); // uncompressed, 0x04 || X || Y
  return `0x${keccak(pub.slice(1)).subarray(-20).toString("hex")}`;
}

/** Sign a 32-byte digest, returning Hyperliquid's {r, s, v} shape with v in {27, 28}. */
export function signDigest(digest: Buffer, privateKeyHex: string): Signature {
  const priv = hexToBytes(privateKeyHex);
  const sig = secp256k1.sign(digest, priv, { lowS: true, prehash: false });
  // Trailing zeroes matter to Hyperliquid's parser: the Python SDK emits `to_hex(int)`, which
  // is minimal-length hex with no left padding, so "0x53749d..." can be 63 nibbles. Match that
  // rather than always padding to 64, or the signature bytes differ from the vendor's.
  const toMinimalHex = (x: bigint) => `0x${x.toString(16)}`;
  return {
    r: toMinimalHex(sig.r),
    s: toMinimalHex(sig.s),
    v: 27 + sig.recovery,
  };
}

/** Recover the signing address from a digest plus Hyperliquid's {r, s, v} shape. This is the
 *  check that actually matters operationally: Hyperliquid reports a bad signature only as
 *  "User or API Wallet 0x... does not exist", where the address shown is whoever the bad
 *  signature happened to recover to. Recovering locally before sending turns that into a clear
 *  failure. Note the caveat from Hyperliquid's own signing docs: recovering correctly locally
 *  does not by itself prove the payload is right, because the payload you recover against is
 *  the one you built. It does prove the key-to-signature half. */
export function recoverAddress(digest: Buffer, sig: Signature): string {
  const r = BigInt(sig.r);
  const s = BigInt(sig.s);
  const recovery = sig.v - 27;
  if (recovery !== 0 && recovery !== 1) throw new Error(`unexpected v: ${sig.v}`);
  const signature = new secp256k1.Signature(r, s, recovery);
  const pub = signature.recoverPublicKey(digest).toBytes(false);
  return `0x${keccak(pub.slice(1)).subarray(-20).toString("hex")}`;
}
