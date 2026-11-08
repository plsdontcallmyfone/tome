// Priority proof: new idea hashes are batched into a merkle root and written to a Solana memo (devnet).
// The batch's slot is the idea's timestamp; the leaves are stored so anyone can rebuild the proof.
import fs from "node:fs";
import os from "node:os";
import { Connection, Keypair, PublicKey, Transaction, TransactionInstruction, sendAndConfirmTransaction } from "@solana/web3.js";
import { q, one, config } from "@tome/db";
import { merkleRoot } from "@tome/model";

const MEMO = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const KEY = process.env.TOME_COMMIT_KEY ?? `${os.homedir()}/.config/tome/devnet-deployer.json`;
const RPC = process.env.TOME_SOL_RPC ?? "https://api.devnet.solana.com";

export async function commitBatch(): Promise<{ batch: string; root: string; tx: string | null; n: number } | null> {
  const network = await config<string>("sol.network");
  if (network !== "devnet") throw new Error(`commits run on devnet only (sol.network is ${network})`);
  const pending = await q<{ id: string; content_hash: string }>("select id, content_hash from ideas where commit_batch is null order by created_at limit 256");
  if (pending.length === 0) return null;
  const hashes = pending.map((p) => p.content_hash);
  const root = merkleRoot(hashes);
  const b = await one<{ batch: string }>("insert into idea_commits (root, hashes, network) values ($1,$2,$3) returning batch", [root, JSON.stringify(hashes), network]);
  await q("update ideas set commit_batch = $1 where id = any($2)", [b!.batch, pending.map((p) => p.id)]);
  try {
    const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(KEY, "utf8"))));
    const conn = new Connection(RPC, "confirmed");
    const ix = new TransactionInstruction({ programId: MEMO, keys: [], data: Buffer.from(`tome-ideas:${b!.batch}:${root}`) });
    const sig = await sendAndConfirmTransaction(conn, new Transaction().add(ix), [payer], { commitment: "confirmed" });
    const st = await conn.getSignatureStatus(sig);
    await q("update idea_commits set tx = $2, slot = $3 where batch = $1", [b!.batch, sig, st.value?.slot ?? null]);
    return { batch: b!.batch, root, tx: sig, n: hashes.length };
  } catch (e) {
    await q("update idea_commits set error = $2 where batch = $1", [b!.batch, (e as Error).message.slice(0, 300)]);
    return { batch: b!.batch, root, tx: null, n: hashes.length };
  }
}
