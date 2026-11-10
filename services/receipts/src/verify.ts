// Reading receipts: the public check ("is there a receipt for this hash, under which terms, anchored
// where") and a signed-in user's own list. The public answer is built only from what the receipt itself
// holds, which is public by design: never a user id, a name, an address, an amount or content.
import { q, one, config } from "@tome/db";
import { normalizeHash } from "./canonical.ts";
import { explorerTx } from "./memo.ts";

export interface PublicEvent { seq: number; reason: string; occurred_at: Date; metadata_root: string }
export interface PublicAnchor { seq: number; anchor: string; ref: string; batch: string | null; explorer_url: string | null; proof: unknown; anchored_at: Date }
export interface PublicReceipt {
  kind: string; anon_id: string; content_sha256: string; metadata_root: string;
  consent: { tos_version: string; tos_hash: string; privacy_policy_version: string; privacy_policy_hash: string };
  created_at: Date; withdrawn: boolean; metadata: unknown; events: PublicEvent[]; anchors: PublicAnchor[];
}
export interface VerifyResult { hash: string; found: boolean; matched: "content" | "metadata_root" | null; error?: string; receipts: PublicReceipt[] }

async function anchorUrl(anchor: string, ref: string, traceBase: string): Promise<string | null> {
  if (anchor === "solana") return explorerTx(ref);
  if (anchor === "trace") return `${traceBase.replace(/\/$/, "")}/api/v1/data-audit/data-ids/${ref}`;
  return null;
}

async function publicReceipts(ids: string[]): Promise<Map<string, PublicReceipt>> {
  const out = new Map<string, PublicReceipt>();
  if (ids.length === 0) return out;
  const traceBase = String(await config("receipts.trace_base"));
  const [rows, events, anchors] = await Promise.all([
    q<any>("select id, kind, content_sha256, metadata, metadata_root, created_at from data_receipts where id = any($1)", [ids]),
    q<any>("select receipt_id, seq, reason, occurred_at, metadata_root from receipt_events where receipt_id = any($1) order by seq", [ids]),
    q<any>("select receipt_id, seq, anchor, ref, batch, proof, anchored_at from receipt_anchors where receipt_id = any($1) order by seq, anchor", [ids]),
  ]);
  for (const r of rows) {
    const c = r.metadata?.contributor?.consent ?? {};
    out.set(r.id, {
      kind: r.kind, anon_id: r.metadata?.contributor?.anon_id, content_sha256: r.content_sha256, metadata_root: r.metadata_root,
      consent: { tos_version: c.tos_version, tos_hash: c.tos_hash, privacy_policy_version: c.privacy_policy_version, privacy_policy_hash: c.privacy_policy_hash },
      created_at: r.created_at, withdrawn: Boolean(r.metadata?.provider_payload?.consent_withdrawn_at), metadata: r.metadata, events: [], anchors: [],
    });
  }
  for (const e of events) out.get(e.receipt_id)?.events.push({ seq: e.seq, reason: e.reason, occurred_at: e.occurred_at, metadata_root: e.metadata_root });
  for (const a of anchors) out.get(a.receipt_id)?.anchors.push({ seq: a.seq, anchor: a.anchor, ref: a.ref, batch: a.batch, explorer_url: await anchorUrl(a.anchor, a.ref, traceBase), proof: a.proof, anchored_at: a.anchored_at });
  return out;
}

/** Look up content hashes or metadata roots. One result per hash asked, in the same order. */
export async function verifyHashes(hashes: string[]): Promise<VerifyResult[]> {
  const norm = hashes.map((h) => normalizeHash(h));
  const wanted = [...new Set(norm.filter((h): h is string => h !== null))];
  const byContent = await q<{ id: string; content_sha256: string }>("select id, content_sha256 from data_receipts where content_sha256 = any($1) order by created_at", [wanted]);
  const byRoot = await q<{ receipt_id: string; metadata_root: string }>("select distinct receipt_id, metadata_root from receipt_events where metadata_root = any($1)", [wanted.map((h) => `sha256:${h}`)]);
  const receipts = await publicReceipts([...new Set([...byContent.map((r) => r.id), ...byRoot.map((r) => r.receipt_id)])]);
  return hashes.map((raw, i) => {
    const h = norm[i];
    if (!h) return { hash: raw.slice(0, 100), found: false, matched: null, error: "not a sha256 hash (64 hex characters)", receipts: [] };
    const c = byContent.filter((r) => r.content_sha256 === h).map((r) => r.id);
    const ids = c.length ? c : byRoot.filter((r) => r.metadata_root === `sha256:${h}`).map((r) => r.receipt_id);
    const list = ids.map((id) => receipts.get(id)).filter((x): x is PublicReceipt => !!x);
    return { hash: h, found: list.length > 0, matched: list.length === 0 ? null : c.length ? "content" : "metadata_root", receipts: list };
  });
}

/** The signed-in user's own receipts, newest first, with where each was anchored and its last event. */
export async function listReceipts(userId: string, opts: { before?: string | null; limit?: number } = {}) {
  const size = Math.max(1, Math.min(200, opts.limit ?? Number(await config("receipts.page_size"))));
  const before = opts.before && !Number.isNaN(Date.parse(opts.before)) ? new Date(opts.before) : null;
  const rows = await q<any>(
    `select r.id, r.kind, r.content_sha256, r.metadata_root, r.seq, r.created_at, r.updated_at,
            (r.metadata->'provider_payload'->>'consent_withdrawn_at') is not null as withdrawn,
            r.metadata->'contributor'->'consent'->>'tos_version' as tos_version,
            (select e.reason from receipt_events e where e.receipt_id = r.id order by e.seq desc limit 1) as last_reason,
            (select e.occurred_at from receipt_events e where e.receipt_id = r.id order by e.seq desc limit 1) as last_at
       from data_receipts r where r.user_id = $1 and ($2::timestamptz is null or r.created_at < $2)
      order by r.created_at desc, r.id limit $3`, [userId, before, size + 1]);
  const page = rows.slice(0, size);
  const traceBase = String(await config("receipts.trace_base"));
  const anchors = await q<any>("select receipt_id, seq, anchor, ref, batch, anchored_at from receipt_anchors where receipt_id = any($1) order by seq desc", [page.map((r) => r.id)]);
  const counts = await q<{ kind: string; n: number }>("select kind, count(*)::int as n from data_receipts where user_id = $1 group by kind", [userId]);
  const total = await one<{ n: number; pending: number }>(
    `select count(*)::int as n, count(*) filter (where not exists (select 1 from receipt_anchors a where a.receipt_id = r.id))::int as pending from data_receipts r where r.user_id = $1`, [userId]);
  const receipts = [];
  for (const r of page) {
    const mine = anchors.filter((a) => a.receipt_id === r.id);
    // per anchor, the newest state written there
    const latest = [...new Map(mine.slice().reverse().map((a) => [a.anchor, a])).values()];
    receipts.push({
      id: r.id, kind: r.kind, content_sha256: r.content_sha256, metadata_root: r.metadata_root, seq: r.seq, created_at: r.created_at, withdrawn: r.withdrawn, tos_version: r.tos_version,
      last_event: { reason: r.last_reason, occurred_at: r.last_at },
      anchors: await Promise.all(latest.map(async (a) => ({ anchor: a.anchor, seq: a.seq, ref: a.ref, batch: a.batch, anchored_at: a.anchored_at, explorer_url: await anchorUrl(a.anchor, a.ref, traceBase), current: a.seq === r.seq }))),
    });
  }
  return {
    receipts, next: rows.length > size ? page.at(-1)!.created_at : null,
    counts: Object.fromEntries(counts.map((c) => [c.kind, c.n])), total: total?.n ?? 0, waiting: total?.pending ?? 0,
  };
}
