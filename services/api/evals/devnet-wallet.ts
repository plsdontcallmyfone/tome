// A throwaway Solana DEVNET wallet for browser signing checks: `make` funds a new keypair from tome's devnet
// deployer and prints {address, secret} (a JSON byte array, devnet only, never kept); `sweep <secret>` sends what is left back.
//   cd services/api && npx tsx evals/devnet-wallet.ts make [sol]   |   npx tsx evals/devnet-wallet.ts sweep '<json>'
import fs from "node:fs";
import os from "node:os";
import { Connection, Keypair, LAMPORTS_PER_SOL, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";

const conn = new Connection(process.env.TOME_SOL_RPC ?? "https://api.devnet.solana.com", "confirmed");
const deployer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(`${os.homedir()}/.config/tome/devnet-deployer.json`, "utf8"))));
const [cmd, arg] = process.argv.slice(2);
if (cmd === "make") {
  const w = Keypair.generate();
  const sol = Number(arg ?? 0.05);
  await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: w.publicKey, lamports: Math.round(sol * LAMPORTS_PER_SOL) })), [deployer]);
  console.log(JSON.stringify({ address: w.publicKey.toBase58(), secret: JSON.stringify(Array.from(w.secretKey)) }));
} else if (cmd === "sweep" && arg) {
  const w = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(arg)));
  const bal = await conn.getBalance(w.publicKey);
  if (bal > 10_000) await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: w.publicKey, toPubkey: deployer.publicKey, lamports: bal - 5_000 })), [w]);
  console.log(JSON.stringify({ swept: bal }));
} else {
  throw new Error("usage: devnet-wallet.ts make [sol] | sweep <json>");
}
process.exit(0);
