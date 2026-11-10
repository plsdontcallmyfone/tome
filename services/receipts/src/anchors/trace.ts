// The Trace anchor (DATA Foundation): the documented webhook at docs.datafdn.org/trace/integration.
//   POST /webhook/v1/data-audit/records:batch            register (seq 0), answers with a data_id per record
//   POST /webhook/v1/data-audit/metadata-updates:batch   updates (seq 1..100), full state each time
//   PUT  /webhook/v1/data-audit/provider-policy          the terms versions in force
// Write access is by invitation: the DATA Foundation whitelists a provider name and issues keys. Until the
// owner has them this anchor is simply not built (traceFromConfig returns null). Staging only: the
// production host is refused here, the same way mainnet is refused elsewhere.
// Reads are public, so nothing but the receipt's own metadata is ever sent.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { q, config } from "@tome/db";
import { openBatch, closeBatch, type Anchor, type AnchorItem, type AnchorRef } from "./types.ts";
import { isoSecs } from "../canonical.ts";
import { activeTerms } from "../consent.ts";

export const TRACE_PRODUCTION_HOST = "api.dataapis.io";

export class TraceError extends Error { constructor(public status: number, message: string) { super(message); } }

export interface TraceOpts {
  base: string;
  provider: string;
  apiKey: string;
  maxBatchBytes?: number;
  maxRecordBytes?: number;
  /** attempts for 502/503/504 and network errors, with the same body and X-Batch-Id */
  retries?: number;
  retryMs?: number;
  /** terms links need a public address; without one the provider policy is not sent */
  publicBase?: string;
  log?: (s: string) => void;
}

type ItemStatus = "accepted" | "duplicate" | "conflict";
interface BatchReply { request_id?: string; items?: { source_record_id?: string; data_id?: string; seq?: number; status?: ItemStatus }[] }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Split into chunks that stay under the batch size; a record over the record size is refused outright. */
export function chunkBySize<T>(rows: T[], maxBatchBytes: number, maxRecordBytes: number): T[][] {
  const out: T[][] = [];
  let cur: T[] = [], size = 2;
  for (const r of rows) {
    const n = Buffer.byteLength(JSON.stringify(r)) + 1;
    if (n > maxRecordBytes) throw new TraceError(413, "a receipt is larger than Trace accepts for one record");
    if (cur.length && size + n > maxBatchBytes) { out.push(cur); cur = []; size = 2; }
    cur.push(r);
    size += n;
  }
  if (cur.length) out.push(cur);
  return out;
}

export function traceClient(o: TraceOpts) {
  const base = o.base.replace(/\/$/, "");
  if (new URL(base).hostname === TRACE_PRODUCTION_HOST) throw new Error("Trace production is refused: receipts go to staging until the owner says otherwise");
  if (!o.provider || !o.apiKey) throw new Error("Trace needs a provider name and an API key");
  const retries = o.retries ?? 3, retryMs = o.retryMs ?? 500;

  async function call(method: "POST" | "PUT", route: string, body: unknown, batchId?: string): Promise<{ status: number; json: BatchReply }> {
    const headers: Record<string, string> = { "content-type": "application/json", "x-api-key": o.apiKey, "x-provider": o.provider };
    // live ingestion: X-Ingestion-Source is left out (only "backlog" is accepted, and only for backlog work)
    if (batchId) headers["x-batch-id"] = batchId;
    const payload = JSON.stringify(body);
    let last: unknown;
    for (let i = 0; i < retries; i++) {
      if (i) await sleep(retryMs * 2 ** (i - 1) * (0.75 + Math.random() / 2));
      let r: Response;
      try { r = await fetch(base + route, { method, headers, body: payload, signal: AbortSignal.timeout(30_000) }); } catch (e) { last = e; continue; }
      if (r.status === 502 || r.status === 503 || r.status === 504) { last = new TraceError(r.status, `Trace is unavailable (${r.status})`); continue; }
      const json = (await r.json().catch(() => ({}))) as BatchReply;
      if (r.status === 403) throw new TraceError(403, "Trace refused the API key for this provider (403)");
      // 409 carries per-item statuses and is handled by the caller; any other 4xx is a request to fix, not to retry
      if (r.status >= 400 && r.status !== 409) throw new TraceError(r.status, `Trace rejected the request (${r.status})`);
      return { status: r.status, json };
    }
    throw last instanceof TraceError ? last : new TraceError(0, `Trace could not be reached: ${(last as Error)?.message ?? "no answer"}`);
  }

  return {
    /** Tell Trace which terms versions are in force. Both objects are required by the endpoint. */
    async putPolicy(p: { tos: PolicyDoc; privacy_policy: PolicyDoc }): Promise<void> {
      await call("PUT", "/webhook/v1/data-audit/provider-policy", p);
    },
    /** Register records. Answers one status per source_record_id, with the data_id Trace assigned. */
    async register(batchId: string, items: AnchorItem[]): Promise<Map<string, { dataId: string; status: ItemStatus; requestId?: string }>> {
      const out = new Map<string, { dataId: string; status: ItemStatus; requestId?: string }>();
      const rows = items.map((i) => ({ source_record_id: i.sourceRecordId, initial_metadata_root: i.metadataRoot, initial_metadata_json: i.metadata, occurred_at: isoSecs(i.occurredAt) }));
      const chunks = chunkBySize(rows, o.maxBatchBytes ?? 25 * 1024 * 1024, o.maxRecordBytes ?? 350 * 1024);
      for (let n = 0; n < chunks.length; n++) {
        const { json } = await call("POST", "/webhook/v1/data-audit/records:batch", chunks[n], chunks.length > 1 ? `${batchId}-${n + 1}` : batchId);
        for (const it of json.items ?? []) {
          if (it.source_record_id && it.data_id && it.status) out.set(it.source_record_id, { dataId: it.data_id, status: it.status, requestId: json.request_id });
        }
      }
      return out;
    },
    /**
     * Submit updates. The page documents the request and the conflict rule but not the reply body, so: an
     * `items` list with statuses is used when it is there; otherwise 2xx means every item was taken and 409
     * means none can be counted as taken.
     */
    async update(batchId: string, items: (AnchorItem & { dataId: string })[]): Promise<Map<string, ItemStatus>> {
      const out = new Map<string, ItemStatus>();
      const rows = items.map((i) => ({ data_id: i.dataId, seq: i.seq, prev_metadata_root: i.prevMetadataRoot, metadata_root: i.metadataRoot, metadata_json: i.metadata, occurred_at: isoSecs(i.occurredAt) }));
      const chunks = chunkBySize(rows, o.maxBatchBytes ?? 25 * 1024 * 1024, o.maxRecordBytes ?? 350 * 1024);
      for (let n = 0; n < chunks.length; n++) {
        const { status, json } = await call("POST", "/webhook/v1/data-audit/metadata-updates:batch", chunks[n], chunks.length > 1 ? `${batchId}-${n + 1}` : batchId);
        const listed = (json.items ?? []).filter((it) => it.data_id && it.seq !== undefined && it.status);
        if (listed.length) for (const it of listed) out.set(`${it.data_id}:${it.seq}`, it.status!);
        else for (const r of chunks[n]!) out.set(`${r.data_id}:${r.seq}`, status === 409 ? "conflict" : "accepted");
      }
      return out;
    },
  };
}

export interface PolicyDoc { version: string; hash: string; uri: string; effective_at?: string }

export function traceAnchor(o: TraceOpts): Anchor {
  const client = traceClient(o);
  const log = o.log ?? (() => {});
  let policySent = "";

  /** The provider policy is sent when the terms in force change (and once per process). */
  async function syncPolicy() {
    const t = await activeTerms();
    const key = `${t.tos.hash}|${t.privacy.hash}`;
    if (key === policySent) return;
    if (!o.publicBase) { policySent = key; log("receipts.public_base is not set, so the provider policy (it needs public links to the terms) was not sent to Trace"); return; }
    const doc = (x: typeof t.tos): PolicyDoc => ({ version: x.version, hash: x.hash, uri: o.publicBase!.replace(/\/$/, "") + x.uri, effective_at: isoSecs(new Date(x.effective_at)) });
    await client.putPolicy({ tos: doc(t.tos), privacy_policy: doc(t.privacy) });
    policySent = key;
  }

  return {
    name: "trace",
    async anchor(items: AnchorItem[]): Promise<AnchorRef[]> {
      if (items.length === 0) return [];
      await syncPolicy();
      const batch = await openBatch("trace", null, items.map((i) => `${i.sourceRecordId}:${i.seq}`), new URL(o.base).hostname);
      const refs: AnchorRef[] = [];
      try {
        const regs = items.filter((i) => i.seq === 0);
        const dataIds = new Map<string, string>();
        let requestId: string | undefined;
        if (regs.length) {
          const res = await client.register(`tome-records-${batch}`, regs);
          for (const it of regs) {
            const r = res.get(it.sourceRecordId);
            if (!r) continue;
            requestId ??= r.requestId;
            dataIds.set(it.receiptId, r.dataId);
            // a conflict is recorded too (with its status), so it is seen on the verify page and not retried forever
            refs.push({ receiptId: it.receiptId, seq: 0, ref: r.dataId, batch, proof: { status: r.status } });
            if (r.status === "conflict") log(`Trace reports a conflict for ${it.sourceRecordId}: it holds different initial metadata for this record`);
          }
        }
        const ups = items.filter((i) => i.seq > 0);
        if (ups.length) {
          // an update needs the data_id its registration was given: from this batch, or from an earlier one
          const need = [...new Set(ups.map((u) => u.receiptId).filter((id) => !dataIds.has(id)))];
          if (need.length) for (const r of await q<{ receipt_id: string; ref: string }>("select receipt_id, ref from receipt_anchors where anchor = 'trace' and seq = 0 and receipt_id = any($1)", [need])) dataIds.set(r.receipt_id, r.ref);
          const ready = ups.filter((u) => dataIds.has(u.receiptId)).map((u) => ({ ...u, dataId: dataIds.get(u.receiptId)! }));
          if (ready.length) {
            const res = await client.update(`tome-metadata-${batch}`, ready);
            for (const it of ready) {
              const status = res.get(`${it.dataId}:${it.seq}`);
              if (!status) continue;
              refs.push({ receiptId: it.receiptId, seq: it.seq, ref: it.dataId, batch, proof: { status } });
              if (status === "conflict") log(`Trace reports a conflict for update ${it.seq} of ${it.sourceRecordId}`);
            }
          }
        }
        await closeBatch(batch, { ref: requestId ?? `tome-${batch}` });
        return refs;
      } catch (e) {
        await closeBatch(batch, { error: (e as Error).message });
        throw e;
      }
    },
  };
}

/** Where the provider key lives: a line `TRACE_API_KEY=...` in ~/.config/tome/trace.env (TOME_TRACE_ENV overrides). Never printed. */
export function traceKeyFile(): string {
  return process.env.TOME_TRACE_ENV ?? path.join(os.homedir(), ".config/tome/trace.env");
}
function readKey(): string | null {
  const f = traceKeyFile();
  if (!fs.existsSync(f)) return null;
  for (const l of fs.readFileSync(f, "utf8").split("\n")) {
    const m = l.match(/^\s*TRACE_API_KEY\s*=\s*["']?([^"'\s]+)/);
    if (m) return m[1]!;
  }
  return null;
}

/** The Trace anchor from config and the key file, or the reason it cannot run yet. */
export async function traceFromConfig(log?: (s: string) => void): Promise<Anchor | { off: string }> {
  const apiKey = readKey();
  if (!apiKey) return { off: `no Trace key file (${traceKeyFile().replace(os.homedir(), "~")}); the owner has to ask the DATA Foundation for provider keys` };
  const [base, provider, maxBatch, maxRecord, publicBase] = await Promise.all([
    config<string>("receipts.trace_base"), config<string>("receipts.trace_provider"), config<number>("receipts.trace_max_batch_bytes"), config<number>("receipts.trace_max_record_bytes"), config<string>("receipts.public_base"),
  ]);
  if (!provider) return { off: "receipts.trace_provider is empty (the DATA Foundation assigns the provider name)" };
  try {
    return traceAnchor({ base: String(base), provider: String(provider), apiKey, maxBatchBytes: Number(maxBatch), maxRecordBytes: Number(maxRecord), publicBase: publicBase ? String(publicBase) : undefined, log });
  } catch (e) { return { off: (e as Error).message }; }
}
