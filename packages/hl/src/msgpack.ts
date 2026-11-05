// A minimal msgpack encoder, matching `msgpack.packb` from msgpack-python (>= 1.0, i.e.
// `use_bin_type=True`) for exactly the value kinds a Hyperliquid L1 action contains: ordered
// string-keyed maps, arrays, strings, booleans, null and integers.
//
// Why this exists rather than a dependency: `action_hash` in Hyperliquid's own Python SDK
// (hyperliquid/utils/signing.py) hashes `msgpack.packb(action)` bytes, and Hyperliquid's own
// signing docs list "not realizing that the order of fields matter for msgpack" as a top cause
// of silently-wrong signatures. The encoder therefore preserves insertion order, exactly as
// CPython dicts do, and refuses any value kind it has not been proven against rather than
// guessing an encoding.
//
// Proven against the vendor's own published test vectors: see `scripts/hyperliquid/verify-signing.ts`,
// which reproduces every assertion in hyperliquid-python-sdk `tests/signing_test.py`.

export type MsgpackValue =
  | null
  | boolean
  | number
  | bigint
  | string
  | MsgpackValue[]
  | { [key: string]: MsgpackValue };

function u8(n: number): Buffer {
  return Buffer.from([n]);
}

function be(n: bigint, bytes: number): Buffer {
  const b = Buffer.alloc(bytes);
  let v = n;
  for (let i = bytes - 1; i >= 0; i--) {
    b[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return b;
}

function packInt(value: bigint): Buffer {
  // Mirrors msgpack-python's fallback `_pack` integer branch exactly, including which width it
  // picks. A wider-than-necessary encoding is still valid msgpack but hashes differently, which
  // would produce a signature the venue rejects with no explanation.
  if (value >= 0n) {
    if (value < 0x80n) return u8(Number(value));
    if (value <= 0xffn) return Buffer.concat([u8(0xcc), be(value, 1)]);
    if (value <= 0xffffn) return Buffer.concat([u8(0xcd), be(value, 2)]);
    if (value <= 0xffffffffn) return Buffer.concat([u8(0xce), be(value, 4)]);
    if (value <= 0xffffffffffffffffn) return Buffer.concat([u8(0xcf), be(value, 8)]);
    throw new Error(`integer too large for msgpack: ${value}`);
  }
  if (value >= -0x20n) return u8(Number(0x100n + value));
  if (value >= -0x80n) return Buffer.concat([u8(0xd0), be(BigInt.asUintN(8, value), 1)]);
  if (value >= -0x8000n) return Buffer.concat([u8(0xd1), be(BigInt.asUintN(16, value), 2)]);
  if (value >= -0x80000000n) return Buffer.concat([u8(0xd2), be(BigInt.asUintN(32, value), 4)]);
  if (value >= -0x8000000000000000n) {
    return Buffer.concat([u8(0xd3), be(BigInt.asUintN(64, value), 8)]);
  }
  throw new Error(`integer too small for msgpack: ${value}`);
}

function packStr(s: string): Buffer {
  const body = Buffer.from(s, "utf8");
  const n = body.length;
  if (n <= 0x1f) return Buffer.concat([u8(0xa0 | n), body]);
  if (n <= 0xff) return Buffer.concat([u8(0xd9), be(BigInt(n), 1), body]);
  if (n <= 0xffff) return Buffer.concat([u8(0xda), be(BigInt(n), 2), body]);
  if (n <= 0xffffffff) return Buffer.concat([u8(0xdb), be(BigInt(n), 4), body]);
  throw new Error("string too long for msgpack");
}

function packArrayHeader(n: number): Buffer {
  if (n <= 0x0f) return u8(0x90 | n);
  if (n <= 0xffff) return Buffer.concat([u8(0xdc), be(BigInt(n), 2)]);
  if (n <= 0xffffffff) return Buffer.concat([u8(0xdd), be(BigInt(n), 4)]);
  throw new Error("array too long for msgpack");
}

function packMapHeader(n: number): Buffer {
  if (n <= 0x0f) return u8(0x80 | n);
  if (n <= 0xffff) return Buffer.concat([u8(0xde), be(BigInt(n), 2)]);
  if (n <= 0xffffffff) return Buffer.concat([u8(0xdf), be(BigInt(n), 4)]);
  throw new Error("map too long for msgpack");
}

function packFloat64(x: number): Buffer {
  const b = Buffer.alloc(9);
  b[0] = 0xcb;
  b.writeDoubleBE(x, 1);
  return b;
}

export function packb(value: MsgpackValue): Buffer {
  if (value === null || value === undefined) return u8(0xc0);
  if (typeof value === "boolean") return u8(value ? 0xc3 : 0xc2);
  if (typeof value === "bigint") return packInt(value);
  if (typeof value === "number") {
    if (Number.isInteger(value)) {
      if (!Number.isSafeInteger(value)) {
        // Silently losing precision here would produce a wrong hash and therefore a signature
        // that recovers to a stranger's address. Refuse instead: pass a bigint.
        throw new Error(`integer ${value} exceeds Number.MAX_SAFE_INTEGER, pass a bigint`);
      }
      return packInt(BigInt(value));
    }
    return packFloat64(value);
  }
  if (typeof value === "string") return packStr(value);
  if (Array.isArray(value)) {
    const parts = [packArrayHeader(value.length)];
    for (const item of value) parts.push(packb(item));
    return Buffer.concat(parts);
  }
  if (typeof value === "object") {
    const keys = Object.keys(value);
    const parts = [packMapHeader(keys.length)];
    for (const k of keys) {
      parts.push(packStr(k));
      parts.push(packb((value as Record<string, MsgpackValue>)[k]!));
    }
    return Buffer.concat(parts);
  }
  throw new Error(`unsupported msgpack value: ${typeof value}`);
}
