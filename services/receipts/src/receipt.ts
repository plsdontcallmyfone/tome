// Receipts: the public record of one contribution, in the trace-v1.0 shape (docs.datafdn.org/trace/integration).
// A receipt says "this fingerprint was registered at this time by this pseudonymous contributor under these
// terms". It never holds content, amounts, addresses or names: reads of an anchor are public.
// Nothing is issued for a user without a consent in force.
import { one, db, config } from "@tome/db";
import { metadataRoot, normalizeHash, isoSecs } from "./canonical.ts";
import { anonId, sourceRecordId } from "./secret.ts";

export type ReceiptKind = "idea" | "trade" | "decision" | "feedback" | "activity";
export type UpdateReason = "payment_credited" | "consent_withdrawn" | "corrected";
export type Metadata = Record<string, any>;

/** Trace's own limit on updates per record. receipts.max_updates can lower it, never raise it. */
export const TRACE_MAX_UPDATES = 100;
export async function maxUpdates(): Promise<number> {
  return Math.max(0, Math.min(TRACE_MAX_UPDATES, Number(await config("receipts.max_updates"))));
}

export class ReceiptCapError extends Error {}

/**
 * The only provider_payload fields a receipt may carry besides kind and schema, per kind. Anything else is
 * refused, so a caller cannot put content, an amount, a market or an address in a public record by accident.
 */
const PUBLIC_FIELDS: Record<ReceiptKind, readonly string[]> = {
  idea: ["source", "model_version"],
  trade: ["venue", "network"],
  decision: ["outcome"],
  feedback: [],
  // a batch of companion activity (docs/INCENTIVES.md): which parts it had, never a URL, a pair or a coordinate
  activity: ["source", "pointer", "research"],
};

function publicPayload(kind: ReceiptKind, payload: Record<string, unknown> | undefined): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(payload ?? {})) {
    if (v === undefined || v === null) continue;
    if (!PUBLIC_FIELDS[kind].includes(k)) throw new Error(`"${k}" is not a public field of a ${kind} receipt`);
    if (!["string", "number", "boolean"].includes(typeof v) || String(v).length > 64) throw new Error(`receipt field "${k}" must be a short plain value`);
    out[k] = v as string | number | boolean;
  }
  return out;
}

export interface BuildInput {
  kind: ReceiptKind;
  /** the public record id (sourceRecordId()), never an internal id */
  sourceRecordId: string;
  /** fingerprint of the canonical record, 64 hex */
  contentSha256: string;
  /** bytes of the canonical record that was hashed */
  sizeBytes: number;
  userId: string;
  /** when the receipt is registered */
  occurredAt: Date;
  payload?: Record<string, unknown>;
}

/** The trace-v1.0 metadata of a new receipt, or null when the user has no consent in force. */
export async function buildReceipt(x: BuildInput): Promise<Metadata | null> {
  const c = await one<{ tos_version: string; privacy_version: string; tos_hash: string; tos_uri: string; pp_hash: string; pp_uri: string }>(
    `select c.tos_version, c.privacy_version, t.hash as tos_hash, t.uri as tos_uri, p.hash as pp_hash, p.uri as pp_uri
       from consents c
       join terms_versions t on t.kind = 'tos' and t.version = c.tos_version
       join terms_versions p on p.kind = 'privacy' and p.version = c.privacy_version
      where c.user_id = $1 and c.withdrawn_at is null`, [x.userId]);
  if (!c) return null;
  const hash = normalizeHash(x.contentSha256);
  if (!hash) throw new Error("a receipt needs a sha256 content hash");
  if (Buffer.byteLength(x.sourceRecordId) > 512 || /[\x00-\x1f]/.test(x.sourceRecordId)) throw new Error("source_record_id must be at most 512 bytes with no control characters");
  const [platform, legal, base] = await Promise.all([config<string>("receipts.platform_name"), config<string>("receipts.legal_entity"), config<string>("receipts.public_base")]);
  const at = isoSecs(x.occurredAt);
  const link = (uri: string) => (base ? String(base).replace(/\/$/, "") + uri : undefined);
  return {
    schema_version: "trace-v1.0",
    file: { content_sha256: `sha256:${hash}`, mime_type: "application/json", media_category: "document", size_bytes: Math.max(0, Math.round(x.sizeBytes)) },
    contributor: {
      anon_id: anonId(x.userId),
      consent: {
        tos_version: c.tos_version, tos_hash: c.tos_hash, tos_uri: link(c.tos_uri),
        privacy_policy_version: c.privacy_version, privacy_policy_hash: c.pp_hash, privacy_policy_uri: link(c.pp_uri),
      },
    },
    app: { platform_name: String(platform), legal_entity: legal ? String(legal) : undefined },
    // Trace: originated_at equals the registration's occurred_at and never changes afterwards. When the
    // record itself came to be is left out on purpose: an exact trade or post time can point at a person.
    timestamps: { originated_at: at, uploaded_at: at },
    provider_payload: { kind: x.kind, schema: `tome-${x.kind}-v1`, ...publicPayload(x.kind, x.payload) },
  };
}

export interface IssueInput {
  kind: ReceiptKind;
  /** tome's internal id of the record (an idea id, a round trip key); only its keyed hash is stored */
  recordId: string;
  contentSha256: string;
  sizeBytes: number;
  userId: string;
  payload?: Record<string, unknown>;
  occurredAt?: Date;
}
export interface Issued { id: string; sourceRecordId: string; metadataRoot: string; created: boolean }

/** Register a receipt (seq 0). Returns the existing one for a record already registered; null without consent. */
export async function issueReceipt(x: IssueInput): Promise<Issued | null> {
  const sid = sourceRecordId(x.kind, x.recordId);
  const had = await one<{ id: string; metadata_root: string }>("select id, metadata_root from data_receipts where source_record_id = $1", [sid]);
  if (had) return { id: had.id, sourceRecordId: sid, metadataRoot: had.metadata_root, created: false };
  const at = x.occurredAt ?? new Date();
  const metadata = await buildReceipt({ kind: x.kind, sourceRecordId: sid, contentSha256: x.contentSha256, sizeBytes: x.sizeBytes, userId: x.userId, occurredAt: at, payload: x.payload });
  if (!metadata) return null;
  const root = metadataRoot(metadata);
  const json = JSON.stringify(metadata);
  const c = await db().connect();
  try {
    await c.query("begin");
    const row = (await c.query(
      `insert into data_receipts (user_id, kind, source_record_id, content_sha256, metadata, metadata_root, created_at, updated_at)
       values ($1,$2,$3,$4,$5,$6,$7,$7) on conflict (source_record_id) do nothing returning id`,
      [x.userId, x.kind, sid, normalizeHash(x.contentSha256), json, root, at])).rows[0];
    if (!row) {
      await c.query("rollback");
      const other = await one<{ id: string; metadata_root: string }>("select id, metadata_root from data_receipts where source_record_id = $1", [sid]);
      return { id: other!.id, sourceRecordId: sid, metadataRoot: other!.metadata_root, created: false };
    }
    await c.query("insert into receipt_events (receipt_id, seq, prev_metadata_root, metadata_root, metadata, reason, occurred_at) values ($1, 0, null, $2, $3, 'registered', $4)", [row.id, root, json, at]);
    await c.query("commit");
    return { id: row.id, sourceRecordId: sid, metadataRoot: root, created: true };
  } catch (e) { await c.query("rollback").catch(() => {}); throw e; } finally { c.release(); }
}

export interface UpdateOpts {
  at?: Date;
  /** for "corrected": the new fingerprint, size or public fields */
  patch?: { contentSha256?: string; sizeBytes?: number; payload?: Record<string, unknown> };
}

/**
 * Append one update to a receipt: the full new state, chained to the root before it. Returns the new seq,
 * or null when nothing changed. Throws ReceiptCapError once the receipt has had its last allowed update.
 */
export async function updateReceipt(receiptId: string, reason: UpdateReason, opts: UpdateOpts = {}): Promise<{ seq: number; metadataRoot: string } | null> {
  const cap = await maxUpdates();
  const at = opts.at ?? new Date();
  const c = await db().connect();
  try {
    await c.query("begin");
    const r = (await c.query("select kind, metadata, metadata_root, seq, content_sha256 from data_receipts where id = $1 for update", [receiptId])).rows[0];
    if (!r) throw new Error("no such receipt");
    if (r.seq >= cap) throw new ReceiptCapError(`this receipt has had its ${cap} updates`);
    const next: Metadata = structuredClone(r.metadata);
    let contentHash: string = r.content_sha256;
    if (reason === "payment_credited") next.timestamps = { ...next.timestamps, payment_credited_at: isoSecs(at) };
    else if (reason === "consent_withdrawn") next.provider_payload = { ...next.provider_payload, consent_withdrawn_at: isoSecs(at) };
    else {
      const p = opts.patch ?? {};
      if (p.contentSha256 !== undefined) {
        const h = normalizeHash(p.contentSha256);
        if (!h) throw new Error("a receipt needs a sha256 content hash");
        contentHash = h;
        next.file = { ...next.file, content_sha256: `sha256:${h}` };
      }
      if (p.sizeBytes !== undefined) next.file = { ...next.file, size_bytes: Math.max(0, Math.round(p.sizeBytes)) };
      if (p.payload) next.provider_payload = { ...next.provider_payload, ...publicPayload(r.kind, p.payload) };
    }
    const before = metadataRoot(next);
    if (before === r.metadata_root) { await c.query("rollback"); return null; }
    next.provider_payload = { ...next.provider_payload, reason };
    const root = metadataRoot(next);
    const seq = r.seq + 1;
    const json = JSON.stringify(next);
    await c.query("insert into receipt_events (receipt_id, seq, prev_metadata_root, metadata_root, metadata, reason, occurred_at) values ($1,$2,$3,$4,$5,$6,$7)", [receiptId, seq, r.metadata_root, root, json, reason, at]);
    await c.query("update data_receipts set metadata = $2, metadata_root = $3, seq = $4, content_sha256 = $5, updated_at = $6 where id = $1", [receiptId, json, root, seq, contentHash, at]);
    await c.query("commit");
    return { seq, metadataRoot: root };
  } catch (e) { await c.query("rollback").catch(() => {}); throw e; } finally { c.release(); }
}

/**
 * A royalty or reward was credited for this record: stamp timestamps.payment_credited_at (the time only,
 * never an amount). Only the first credit is recorded; later ones would spend the receipt's 100 updates.
 */
export async function creditPayment(kind: ReceiptKind, recordId: string, userId: string, at: Date = new Date()): Promise<boolean> {
  const r = await one<{ id: string; credited: string | null }>(
    "select id, metadata->'timestamps'->>'payment_credited_at' as credited from data_receipts where source_record_id = $1 and user_id = $2", [sourceRecordId(kind, recordId), userId]);
  if (!r || r.credited) return false;
  try { return (await updateReceipt(r.id, "payment_credited", { at })) !== null; } catch (e) { if (e instanceof ReceiptCapError) return false; throw e; }
}
