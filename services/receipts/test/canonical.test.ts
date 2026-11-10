// The hashing rule, with no database: sorted keys, compact, attestation left out.
import { test, expect } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import { canonicalJson, metadataRoot, normalizeHash, isoSecs, anonId, sourceRecordId, buildBatch, verifySolanaProof, chunkBySize, traceClient, TraceError } from "../src/index.ts";

test("canonical JSON sorts keys at every level and writes no spaces", () => {
  const v = { b: 1, a: { d: [2, { z: 1, y: 2 }], c: "x" } };
  expect(canonicalJson(v)).toBe('{"a":{"c":"x","d":[2,{"y":2,"z":1}]},"b":1}');
  expect(canonicalJson({ a: undefined, b: null, c: [undefined] })).toBe('{"b":null,"c":[null]}');
  expect(() => canonicalJson({ a: Number.NaN })).toThrow();
});

test("metadata_root is sha256 of the canonical JSON without the attestation (fixed vector)", () => {
  // worked by hand: the canonical text is the string below; its sha256 was computed with `shasum -a 256`
  const canonical = '{"a":{"c":"x","d":[2,{"y":2,"z":1}]},"b":1}';
  const expected = "sha256:8280fefe643f84bbeee696cffe0ba03a09974c0b6c325c8e2890d386e245b530";
  expect(`sha256:${crypto.createHash("sha256").update(canonical).digest("hex")}`).toBe(expected);
  const plain = { b: 1, a: { d: [2, { z: 1, y: 2 }], c: "x" } };
  expect(metadataRoot(plain)).toBe(expected);
  // key order does not matter, and an attestation (which signs the root) is not part of it
  expect(metadataRoot({ a: { c: "x", d: [2, { y: 2, z: 1 }] }, b: 1 })).toBe(expected);
  expect(metadataRoot({ ...plain, attestation: { payload_hash: expected, signature: "sig", key_id: "k1" } })).toBe(expected);
  // only the top-level attestation is left out, and any other change moves the root
  expect(metadataRoot({ ...plain, a: { ...plain.a, attestation: 1 } })).not.toBe(expected);
  expect(metadataRoot({ ...plain, b: 2 })).not.toBe(expected);
});

test("hash forms Trace accepts are normalised; anything else is refused", () => {
  const h = "ab".repeat(32);
  for (const s of [h, h.toUpperCase(), `sha256:${h}`, `0x${h}`, `0x1220${h}`, `  ${h}\n`]) expect(normalizeHash(s)).toBe(h);
  for (const s of ["", "abc", h.slice(1), `${h}0`, "z".repeat(64)]) expect(normalizeHash(s)).toBeNull();
  expect(isoSecs(new Date("2026-11-10T12:34:56.789Z"))).toBe("2026-11-10T12:34:56Z");
});

test("anon_id is stable, differs per user, and does not contain the user id", () => {
  const a = "3f0c9e0a-5b7d-4c1e-9a3b-2f6d8e1c4b7a", b = "3f0c9e0a-5b7d-4c1e-9a3b-2f6d8e1c4b7b";
  const ida = anonId(a);
  expect(ida).toMatch(/^tm_[0-9a-f]{32}$/);
  expect(anonId(a)).toBe(ida);
  expect(anonId(b)).not.toBe(ida);
  expect(ida).not.toContain(a);
  expect(ida).not.toContain(a.replace(/-/g, ""));
  expect(ida).not.toContain(a.slice(0, 8));
  // record ids are opaque too, and separate per kind and record
  const r = sourceRecordId("idea", a);
  expect(r).toMatch(/^tm_idea_[0-9a-f]{32}$/);
  expect(r).not.toContain(a.slice(0, 8));
  expect(sourceRecordId("trade", a)).not.toBe(r.replace("idea", "trade"));
  expect(r.slice(8)).not.toBe(ida.slice(3));
  // the secret was made on first use, readable by the owner only
  const st = fs.statSync(process.env.TOME_RECEIPT_SECRET_FILE!);
  expect(st.mode & 0o777).toBe(0o600);
});

test("every receipt's merkle path verifies against the batch root, and a tampered root does not", () => {
  for (const n of [1, 2, 3, 5, 8, 13]) {
    const items = Array.from({ length: n }, (_, i) => ({ metadataRoot: metadataRoot({ i, n }) }));
    const b = buildBatch(items);
    expect(b.root).toMatch(/^[0-9a-f]{64}$/);
    items.forEach((it, i) => {
      expect(b.proofs[i]!.leaf).toBe(it.metadataRoot.slice(7));
      expect(verifySolanaProof(it.metadataRoot, b.proofs[i]!)).toBe(true);
    });
    expect(verifySolanaProof(metadataRoot({ i: 0, n, tampered: true }), b.proofs[0]!)).toBe(false);
    // another receipt's path does not prove this one
    if (n > 1) expect(verifySolanaProof(items[0]!.metadataRoot, b.proofs[1]!)).toBe(false);
  }
});

test("Trace batches are split under the size limit and an oversized record is refused", () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({ i, pad: "x".repeat(90) }));
  const chunks = chunkBySize(rows, 350, 200);
  expect(chunks.length).toBeGreaterThan(1);
  expect(chunks.flat()).toEqual(rows);
  for (const c of chunks) expect(Buffer.byteLength(JSON.stringify(c))).toBeLessThanOrEqual(350);
  expect(() => chunkBySize([{ pad: "x".repeat(300) }], 1000, 200)).toThrow(TraceError);
});

test("the Trace production host is refused in code", () => {
  expect(() => traceClient({ base: "https://api.dataapis.io", provider: "tome", apiKey: "k" })).toThrow(/production is refused/);
  expect(() => traceClient({ base: "https://staging-api.storyprotocol.net", provider: "", apiKey: "k" })).toThrow();
  expect(() => traceClient({ base: "https://staging-api.storyprotocol.net", provider: "tome", apiKey: "k" })).not.toThrow();
});
