// Priority proof: new hashes are batched into a merkle root and written to a Solana memo (devnet).
// The batch's slot is the timestamp; the leaves are stored so anyone can rebuild the proof. Two kinds
// share the code: idea hashes (tome-ideas) and fingerprints of real round trips (tome-trades).
import fs from "node:fs";
import os from "node:os";
import { Connection, Keypair, PublicKey, Transaction, TransactionInstruction, sendAndConfirmTransaction } from "@solana/web3.js";
import { q, one, config } from "@tome/db";
import { merkleRoot } from "@tome/model";

const MEMO = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const KEY = process.env.TOME_COMMIT_KEY ?? `${os.homedir()}/.config/tome/devnet-deployer.json`;
const RPC = process.env.TOME_SOL_RPC ?? "https://api.devnet.solana.com";

export interface CommitResult { batch: string; root: string; tx: string | null; n: number }

/** What a kind of commit needs: where its pending hashes come from and where the batch is recorded. */
export interface CommitSource {
  /** memo prefix: the memo reads `<prefix>:<batch>:<root>` */
  prefix: string;
  /** up to 256 hashes not committed yet, oldest first */
  pending(): Promise<{ id: string; hash: string }[]>;
  /** store the batch (root + leaves) and mark the rows; returns the batch number */
  open(root: string, hashes: string[], network: string, ids: string[]): Promise<string>;
  /** record the memo's signature and slot, or the error */
  close(batch: string, r: { tx: string; slot: number | null } | { error: string }): Promise<void>;
}

/** Batch pending hashes into a merkle root and write it to a devnet memo. Null when nothing is pending. */
export async function commitHashes(src: CommitSource): Promise<CommitResult | null> {
  const network = await config<string>("sol.network");
  if (network !== "devnet") throw new Error(`commits run on devnet only (sol.network is ${network})`);
  const pending = await src.pending();
  if (pending.length === 0) return null;
  const hashes = pending.map((p) => p.hash);
  const root = merkleRoot(hashes);
  const batch = await src.open(root, hashes, network, pending.map((p) => p.id));
  try {
    const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(KEY, "utf8"))));
    const conn = new Connection(RPC, "confirmed");
    const ix = new TransactionInstruction({ programId: MEMO, keys: [], data: Buffer.from(`${src.prefix}:${batch}:${root}`) });
    const sig = await sendAndConfirmTransaction(conn, new Transaction().add(ix), [payer], { commitment: "confirmed" });
    const st = await conn.getSignatureStatus(sig);
    await src.close(batch, { tx: sig, slot: st.value?.slot ?? null });
    return { batch, root, tx: sig, n: hashes.length };
  } catch (e) {
    await src.close(batch, { error: (e as Error).message.slice(0, 300) });
    return { batch, root, tx: null, n: hashes.length };
  }
}

const IDEAS: CommitSource = {
  prefix: "tome-ideas",
  pending: async () => (await q<{ id: string; content_hash: string }>("select id, content_hash from ideas where commit_batch is null order by created_at limit 256")).map((p) => ({ id: p.id, hash: p.content_hash })),
  open: async (root, hashes, network, ids) => {
    const b = await one<{ batch: string }>("insert into idea_commits (root, hashes, network) values ($1,$2,$3) returning batch", [root, JSON.stringify(hashes), network]);
    await q("update ideas set commit_batch = $1 where id = any($2)", [b!.batch, ids]);
    return String(b!.batch);
  },
  close: async (batch, r) => {
    if ("error" in r) await q("update idea_commits set error = $2 where batch = $1", [batch, r.error]);
    else await q("update idea_commits set tx = $2, slot = $3 where batch = $1", [batch, r.tx, r.slot]);
  },
};

/** Fingerprints of closed real round trips (coach, teach-opted users): memo `tome-trades:<batch>:<root>`. */
const TRADES: CommitSource = {
  prefix: "tome-trades",
  pending: async () => (await q<{ linked_id: string; trip_key: string; hash: string }>(
    "select linked_id, trip_key, hash from trade_fingerprints where commit_batch is null order by created_at, trip_key limit 256")).map((p) => ({ id: `${p.linked_id}|${p.trip_key}`, hash: p.hash })),
  open: async (root, hashes, network, ids) => {
    const b = await one<{ batch: string }>(
      "insert into trade_commits (batch, root, hashes, network) select coalesce(max(batch), 0) + 1, $1, $2, $3 from trade_commits returning batch", [root, JSON.stringify(hashes), network]);
    for (const id of ids) {
      const at = id.indexOf("|");
      await q("update trade_fingerprints set commit_batch = $1 where linked_id = $2 and trip_key = $3", [b!.batch, id.slice(0, at), id.slice(at + 1)]);
    }
    return String(b!.batch);
  },
  close: async (batch, r) => {
    if ("error" in r) await q("update trade_commits set error = $2 where batch = $1", [batch, r.error]);
    else await q("update trade_commits set tx = $2, slot = $3 where batch = $1", [batch, r.tx, r.slot]);
  },
};

/** Idea hashes: memo `tome-ideas:<batch>:<root>`. */
export async function commitBatch(): Promise<CommitResult | null> { return commitHashes(IDEAS); }

/** Trade fingerprints: memo `tome-trades:<batch>:<root>`. */
export async function commitTradeBatch(): Promise<CommitResult | null> { return commitHashes(TRADES); }
