// An anchor is somewhere public a receipt is written so that it can be checked later. Two exist: a merkle
// root in a Solana devnet memo, and the DATA Foundation's Trace. Both can run at once; receipt_anchors
// records where each state of each receipt went.
import { one, q } from "@tome/db";
import type { Metadata } from "../receipt.ts";

export type AnchorName = "solana" | "trace";

/** One state of one receipt: seq 0 is the registration, 1..N the updates. */
export interface AnchorItem {
  receiptId: string;
  seq: number;
  sourceRecordId: string;
  prevMetadataRoot: string | null;
  metadataRoot: string;
  metadata: Metadata;
  occurredAt: Date;
}

export interface AnchorRef {
  receiptId: string;
  seq: number;
  /** transaction signature (solana) or data_id (trace) */
  ref: string;
  batch: string;
  proof?: Record<string, unknown>;
}

export interface Anchor {
  name: AnchorName;
  /** Write a batch. Returns a ref for every item that is now anchored; items left out are tried again later. */
  anchor(items: AnchorItem[]): Promise<AnchorRef[]>;
}

/** Open a batch row. Failed batches of the same anchor from earlier rounds are cleared first (their items were retried). */
export async function openBatch(anchor: AnchorName, root: string | null, leaves: string[], network: string | null): Promise<string> {
  await q("delete from receipt_batches where anchor = $1 and ref is null and error is not null", [anchor]);
  const b = await one<{ batch: string }>("insert into receipt_batches (anchor, root, leaves, network) values ($1,$2,$3,$4) returning batch", [anchor, root, JSON.stringify(leaves), network]);
  return String(b!.batch);
}

export async function closeBatch(batch: string, r: { ref: string; slot?: number | null } | { error: string }): Promise<void> {
  if ("error" in r) await q("update receipt_batches set error = $2 where batch = $1", [batch, r.error.slice(0, 300)]);
  else await q("update receipt_batches set ref = $2, slot = $3, error = null where batch = $1", [batch, r.ref, r.slot ?? null]);
}
