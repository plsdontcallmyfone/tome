// Writing a memo on Solana devnet: the signer, the connection and the devnet check shared by every
// commit (tome-ideas, tome-trades in services/ideas/src/commit.ts, tome-receipts here). Devnet only.
import fs from "node:fs";
import os from "node:os";
import { Connection, Keypair, PublicKey, Transaction, TransactionInstruction, sendAndConfirmTransaction } from "@solana/web3.js";
import { config } from "@tome/db";

export const MEMO_PROGRAM = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const keyFile = () => process.env.TOME_COMMIT_KEY ?? `${os.homedir()}/.config/tome/devnet-deployer.json`;
const rpc = () => process.env.TOME_SOL_RPC ?? "https://api.devnet.solana.com";

/**
 * Refuses anything but devnet: the configured network, and an RPC address that names mainnet. Returns the network.
 * Read from sol.services_network (tome's own Solana services), not sol.network, which is where users' live trades
 * go (mainnet since 2026-12-25).
 */
export async function assertDevnet(what = "commits"): Promise<string> {
  const network = await config<string>("sol.services_network").catch(() => "devnet");
  if (network !== "devnet") throw new Error(`${what} run on devnet only (sol.services_network is ${network})`);
  if (/mainnet/i.test(rpc())) throw new Error(`${what} run on devnet only (the RPC address is a mainnet one)`);
  return network;
}

/** True when the devnet key that pays for memos is on this machine. */
export const commitKeyAvailable = (): boolean => fs.existsSync(keyFile());

/** The devnet key that pays for memos. Never printed. */
export function commitSigner(): Keypair {
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(keyFile(), "utf8"))));
}

export function commitConnection(): Connection {
  return new Connection(rpc(), "confirmed");
}

/** Write one memo and wait for it to confirm. */
export async function sendMemo(text: string): Promise<{ tx: string; slot: number | null }> {
  const payer = commitSigner();
  const conn = commitConnection();
  const ix = new TransactionInstruction({ programId: MEMO_PROGRAM, keys: [], data: Buffer.from(text) });
  const tx = await sendAndConfirmTransaction(conn, new Transaction().add(ix), [payer], { commitment: "confirmed" });
  const st = await conn.getSignatureStatus(tx);
  return { tx, slot: st.value?.slot ?? null };
}

export const explorerTx = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
