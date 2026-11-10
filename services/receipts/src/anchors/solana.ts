// The Solana anchor: the metadata roots of a batch become the leaves of a merkle tree and the root goes
// into a devnet memo, `tome-receipts:<batch>:<root>`. Each receipt keeps its own merkle path, so anyone
// holding the public receipt can recompute its root, walk the path and compare with the memo on chain.
import { merkleRoot, merkleProof, verifyProof } from "@tome/model";
import { assertDevnet, sendMemo } from "../memo.ts";
import { openBatch, closeBatch, type Anchor, type AnchorItem, type AnchorRef } from "./types.ts";

export const MEMO_PREFIX = "tome-receipts";
const leafOf = (root: string) => root.replace(/^sha256:/, "");

export interface SolanaProof { leaf: string; index: number; path: string[]; root: string; memo: string }

/** The merkle side of a batch, without touching the chain. */
export function buildBatch(items: Pick<AnchorItem, "metadataRoot">[]): { root: string; leaves: string[]; proofs: Omit<SolanaProof, "memo">[] } {
  const leaves = items.map((i) => leafOf(i.metadataRoot));
  const root = merkleRoot(leaves);
  return { root, leaves, proofs: leaves.map((leaf, index) => ({ leaf, index, path: merkleProof(leaves, index), root })) };
}

/** Does this metadata root sit under the memo's root by this path? */
export function verifySolanaProof(metadataRoot: string, p: Pick<SolanaProof, "path" | "root">): boolean {
  return verifyProof(leafOf(metadataRoot), p.path, p.root);
}

export function solanaAnchor(send: typeof sendMemo = sendMemo): Anchor {
  return {
    name: "solana",
    async anchor(items: AnchorItem[]): Promise<AnchorRef[]> {
      if (items.length === 0) return [];
      const network = await assertDevnet("receipt anchors");
      const b = buildBatch(items);
      const batch = await openBatch("solana", b.root, b.leaves, network);
      const memo = `${MEMO_PREFIX}:${batch}:${b.root}`;
      let sent: { tx: string; slot: number | null };
      try { sent = await send(memo); } catch (e) {
        await closeBatch(batch, { error: (e as Error).message });
        throw e;
      }
      await closeBatch(batch, { ref: sent.tx, slot: sent.slot });
      return items.map((it, i) => ({ receiptId: it.receiptId, seq: it.seq, ref: sent.tx, batch, proof: { ...b.proofs[i]!, memo } }));
    },
  };
}
