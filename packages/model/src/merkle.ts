// sha256 merkle root over sorted pairs (same construction as the mandate program's royalty claims).
import crypto from "node:crypto";

const h = (...b: Buffer[]) => crypto.createHash("sha256").update(Buffer.concat(b)).digest();

export function ideaHash(body: unknown): string {
  return crypto.createHash("sha256").update(canonical(body)).digest("hex");
}

/** Stable JSON: keys sorted at every level, so the same idea always hashes the same. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().filter((k) => (v as any)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical((v as any)[k])}`).join(",")}}`;
  return JSON.stringify(v);
}

export function merkleRoot(hexLeaves: string[]): string {
  if (hexLeaves.length === 0) throw new Error("no leaves");
  let level: Buffer[] = hexLeaves.map((x) => Buffer.from(x, "hex"));
  while (level.length > 1) {
    const next: Buffer[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const a = level[i]!, b = level[i + 1];
      if (!b) { next.push(a); continue; }
      next.push(Buffer.compare(a, b) <= 0 ? h(a, b) : h(b, a));
    }
    level = next;
  }
  return level[0]!.toString("hex");
}

export function merkleProof(hexLeaves: string[], index: number): string[] {
  let level: Buffer[] = hexLeaves.map((x) => Buffer.from(x, "hex"));
  const proof: string[] = [];
  let i = index;
  while (level.length > 1) {
    const sib = i ^ 1;
    if (sib < level.length) proof.push(level[sib]!.toString("hex"));
    const next: Buffer[] = [];
    for (let j = 0; j < level.length; j += 2) {
      const a = level[j]!, b = level[j + 1];
      next.push(!b ? a : Buffer.compare(a, b) <= 0 ? h(a, b) : h(b, a));
    }
    level = next;
    i = Math.floor(i / 2);
  }
  return proof;
}

export function verifyProof(leafHex: string, proof: string[], rootHex: string): boolean {
  let x: Buffer = Buffer.from(leafHex, "hex");
  for (const p of proof) {
    const s = Buffer.from(p, "hex");
    x = Buffer.compare(x, s) <= 0 ? h(x, s) : h(s, x);
  }
  return x.toString("hex") === rootHex;
}
