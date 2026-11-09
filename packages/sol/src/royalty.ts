// Royalty epochs, off chain: the same leaf hash and sorted-pair sha256 tree the mandate program checks in
// `claim` (programs/mandate/src/util.rs). Pure (node:crypto only), so the program's own LiteSVM test can
// import it and prove parity (programs/tests/royalty-parity.test.cjs).
import crypto from "node:crypto";

export interface RoyaltyEntry { index: number; payee: Uint8Array; amount: bigint }

const sha = (...parts: Uint8Array[]): Buffer => {
  const h = crypto.createHash("sha256");
  for (const p of parts) h.update(p);
  return h.digest();
};
const le = (n: bigint, bytes: number): Buffer => {
  const b = Buffer.alloc(bytes);
  if (bytes === 8) b.writeBigUInt64LE(n); else b.writeUInt32LE(Number(n));
  return b;
};

/** sha256("tome-royalty", epoch_id u64 LE, index u32 LE, payee 32 bytes, amount u64 LE) */
export function royaltyLeaf(epochId: bigint, e: RoyaltyEntry): Buffer {
  if (e.payee.length !== 32) throw new Error("payee must be a 32-byte public key");
  if (e.amount <= 0n) throw new Error("a leaf amount must be positive");
  return sha(Buffer.from("tome-royalty"), le(epochId, 8), le(BigInt(e.index), 4), e.payee, le(e.amount, 8));
}

const pair = (a: Buffer, b: Buffer): Buffer => (Buffer.compare(a, b) <= 0 ? sha(a, b) : sha(b, a));

/** Root and one proof per entry (in entry order). An odd node is carried up unchanged. */
export function royaltyTree(epochId: bigint, entries: RoyaltyEntry[]): { root: Buffer; proofs: Buffer[][]; total: bigint } {
  if (entries.length === 0) throw new Error("an epoch needs at least one payee");
  const seen = new Set<number>();
  for (const e of entries) { if (seen.has(e.index)) throw new Error(`duplicate leaf index ${e.index}`); seen.add(e.index); }
  const layers: Buffer[][] = [entries.map((e) => royaltyLeaf(epochId, e))];
  while (layers[layers.length - 1]!.length > 1) {
    const l = layers[layers.length - 1]!, next: Buffer[] = [];
    for (let i = 0; i < l.length; i += 2) next.push(i + 1 < l.length ? pair(l[i]!, l[i + 1]!) : l[i]!);
    layers.push(next);
  }
  const proofs = entries.map((_, at) => {
    const proof: Buffer[] = [];
    let i = at;
    for (let d = 0; d < layers.length - 1; d++) {
      const l = layers[d]!, sib = i ^ 1;
      if (sib < l.length) proof.push(l[sib]!);
      i >>= 1;
    }
    return proof;
  });
  return { root: layers[layers.length - 1]![0]!, proofs, total: entries.reduce((s, e) => s + e.amount, 0n) };
}

export function verifyRoyaltyProof(root: Uint8Array, epochId: bigint, e: RoyaltyEntry, proof: Uint8Array[]): boolean {
  let h = royaltyLeaf(epochId, e);
  for (const p of proof) h = pair(h, Buffer.from(p));
  return Buffer.compare(h, Buffer.from(root)) === 0;
}
