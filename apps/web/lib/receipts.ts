// Checks a browser can make on a public receipt without trusting tome: recompute the receipt's root
// from its own text, and walk the merkle path from that root to the root written in the Solana memo.
// Same rules as services/receipts (sorted keys, compact JSON, attestation left out; sorted-pair sha256).

export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map((x) => canonicalJson(x === undefined ? null : x)).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b as ArrayBuffer)].map((x) => x.toString(16).padStart(2, "0")).join("");
const bytes = (h: string) => new Uint8Array((h.match(/../g) ?? []).map((x) => parseInt(x, 16)));

/** False when this page cannot hash (crypto.subtle needs https or localhost). */
export const canHash = () => typeof crypto !== "undefined" && !!crypto.subtle;

export async function sha256Hex(data: ArrayBuffer | Uint8Array | string): Promise<string> {
  const buf = typeof data === "string" ? new TextEncoder().encode(data) : data;
  return hex(await crypto.subtle.digest("SHA-256", buf as BufferSource));
}

export async function metadataRoot(metadata: Record<string, unknown>): Promise<string> {
  const { attestation: _signedOver, ...rest } = metadata;
  return `sha256:${await sha256Hex(canonicalJson(rest))}`;
}

/** Walk a merkle path (each step hashes the two values in sorted order) and compare with the root. */
export async function pathLeadsTo(leafHex: string, path: string[], rootHex: string): Promise<boolean> {
  let x = bytes(leafHex);
  for (const p of path) {
    const s = bytes(p);
    let cmp = 0;
    for (let i = 0; i < x.length && cmp === 0; i++) cmp = x[i]! - s[i]!;
    const both = new Uint8Array(x.length + s.length);
    if (cmp <= 0) { both.set(x); both.set(s, x.length); } else { both.set(s); both.set(x, s.length); }
    x = new Uint8Array(await crypto.subtle.digest("SHA-256", both));
  }
  return hex(x) === rootHex;
}

export const HASH = /^(sha256:|0x1220|0x)?[0-9a-fA-F]{64}$/;
export const shortHash = (h: string) => { const x = h.replace(/^sha256:/, ""); return x.length > 20 ? `${x.slice(0, 10)}...${x.slice(-8)}` : x; };
export const KIND_LABEL: Record<string, string> = { idea: "Idea", trade: "Trade", decision: "Decision", feedback: "Feedback" };
export const REASON_LABEL: Record<string, string> = { registered: "Registered", payment_credited: "Payment credited", consent_withdrawn: "Consent withdrawn", corrected: "Corrected" };
/** A shorter time for table cells: no year. */
export const whenShort = (s: string | null | undefined) => (s ? new Date(s).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
export const when = (s: string | null | undefined) => (s ? new Date(s).toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
