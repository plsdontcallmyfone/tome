// The hashing rule for receipts. metadata_root is "sha256:" + sha256 of the metadata as compact JSON with
// keys sorted at every level and the `attestation` section left out (the attestation signs the root, so
// it cannot be inside it). This rule reproduced the on-chain root of a real Trace record (docs/DATA.md).
// Keys sort by UTF-16 code unit and strings are written as JSON.stringify writes them; receipts hold
// ASCII only, where every JSON canonicaliser agrees.
import crypto from "node:crypto";

export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map((x) => canonicalJson(x === undefined ? null : x)).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
  }
  if (typeof v === "number" && !Number.isFinite(v)) throw new Error("a receipt cannot hold a number that is not finite");
  return JSON.stringify(v ?? null);
}

export const sha256Hex = (s: string | Buffer): string => crypto.createHash("sha256").update(s).digest("hex");

/** The root of a trace-v1.0 metadata object: its top-level `attestation` is not part of it. */
export function metadataRoot(metadata: Record<string, unknown>): string {
  const { attestation: _signedOver, ...rest } = metadata;
  return `sha256:${sha256Hex(canonicalJson(rest))}`;
}

const HEX64 = /^[0-9a-f]{64}$/;
/** Accepts the forms Trace accepts (sha256:<hex>, bare hex, 0x<hex>, 0x1220<hex>); returns 64 lowercase hex or null. */
export function normalizeHash(s: string): string | null {
  let h = s.trim().toLowerCase();
  if (h.startsWith("sha256:")) h = h.slice(7);
  else if (h.startsWith("0x1220") && h.length === 70) h = h.slice(6);
  else if (h.startsWith("0x")) h = h.slice(2);
  return HEX64.test(h) ? h : null;
}

/** Timestamps in receipts: UTC, whole seconds, as in the Trace examples. */
export const isoSecs = (d: Date): string => d.toISOString().replace(/\.\d{3}Z$/, "Z");
