// The anchoring loop, started inside the API like the other loops (TOME_RECEIPTS=0 turns it off): every
// receipts.batch_secs, each enabled anchor gets the receipt states it has not seen yet.
import { q, config } from "@tome/db";
import type { Anchor, AnchorItem, AnchorName } from "./anchors/types.ts";
import { solanaAnchor } from "./anchors/solana.ts";
import { traceFromConfig } from "./anchors/trace.ts";
import { reconcileWithdrawals } from "./consent.ts";

type Log = (s: string) => void;
const said = new Set<string>();
const once = (log: Log, s: string) => { if (!said.has(s)) { said.add(s); log(s); } };

/** The anchors named in receipts.anchors that can run now. Trace also needs its key file; without it, it is skipped and that is logged once. */
export async function enabledAnchors(log: Log = () => {}): Promise<Anchor[]> {
  const names = await config<string[]>("receipts.anchors");
  const out: Anchor[] = [];
  for (const n of Array.isArray(names) ? names : []) {
    if (n === "solana") out.push(solanaAnchor());
    else if (n === "trace") {
      const t = await traceFromConfig(log);
      if ("off" in t) once(log, `trace anchor skipped: ${t.off}`); else out.push(t);
    } else once(log, `unknown anchor "${n}" in receipts.anchors`);
  }
  return out;
}

/** Receipt states this anchor has not written yet, oldest first. `only` narrows it to some receipts (tests). */
export async function pendingFor(anchor: AnchorName, limit: number, only?: string[]): Promise<AnchorItem[]> {
  const rows = await q<any>(
    `select e.receipt_id, e.seq, e.prev_metadata_root, e.metadata_root, e.metadata, e.occurred_at, r.source_record_id
       from receipt_events e
       join data_receipts r on r.id = e.receipt_id
       left join receipt_anchors a on a.receipt_id = e.receipt_id and a.seq = e.seq and a.anchor = $1
      where a.receipt_id is null and ($3::uuid[] is null or e.receipt_id = any($3))
      order by e.occurred_at, e.receipt_id, e.seq limit $2`, [anchor, limit, only ?? null]);
  return rows.map((r) => ({ receiptId: r.receipt_id, seq: r.seq, sourceRecordId: r.source_record_id, prevMetadataRoot: r.prev_metadata_root, metadataRoot: r.metadata_root, metadata: r.metadata, occurredAt: new Date(r.occurred_at) }));
}

export interface AnchorRun { anchor: AnchorName; pending: number; anchored: number; batch: string | null; ref: string | null; error?: string }

/** One pass: each anchor writes one batch of what it is missing. One anchor failing does not stop the other. */
export async function anchorPending(anchors?: Anchor[], log: Log = () => {}, only?: string[]): Promise<AnchorRun[]> {
  const list = anchors ?? await enabledAnchors(log);
  const max = Math.max(1, Number(await config("receipts.batch_max")));
  const out: AnchorRun[] = [];
  for (const a of list) {
    const items = await pendingFor(a.name, max, only);
    if (items.length === 0) continue;
    try {
      const refs = await a.anchor(items);
      for (const r of refs) {
        await q("insert into receipt_anchors (receipt_id, seq, anchor, ref, batch, proof) values ($1,$2,$3,$4,$5,$6) on conflict (receipt_id, seq, anchor) do nothing",
          [r.receiptId, r.seq, a.name, r.ref, r.batch, r.proof ? JSON.stringify(r.proof) : null]);
      }
      out.push({ anchor: a.name, pending: items.length, anchored: refs.length, batch: refs[0]?.batch ?? null, ref: refs[0]?.ref ?? null });
    } catch (e) {
      out.push({ anchor: a.name, pending: items.length, anchored: 0, batch: null, ref: null, error: (e as Error).message });
      log(`${a.name}: ${(e as Error).message}`);
    }
  }
  return out;
}

export function startReceiptLoops(log: Log = (s) => console.log(`[receipts] ${s}`)) {
  let busy = false, stopped = false;
  const tick = async () => {
    if (stopped) return;
    if (!busy) {
      busy = true;
      try {
        const marked = await reconcileWithdrawals();
        if (marked) log(`marked ${marked} receipt(s) of withdrawn consents`);
        for (const r of await anchorPending(undefined, log)) if (r.anchored) log(`${r.anchor}: anchored ${r.anchored} receipt state(s) in batch ${r.batch}${r.anchor === "solana" ? `: ${r.ref}` : ""}`);
      } catch (e) { log((e as Error).message); } finally { busy = false; }
    }
    let secs = 60;
    try { secs = Number(await config("receipts.batch_secs")); } catch { /* keep the last cadence */ }
    setTimeout(tick, Math.max(5, secs) * 1000).unref();
  };
  setTimeout(tick, 4_000).unref();
  return () => { stopped = true; };
}
