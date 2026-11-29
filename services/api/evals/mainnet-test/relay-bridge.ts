// One-off for the owner's real-money test (2026-11-29): bridge SOL from the test Solana wallet to Arbitrum as native
// USDC plus a little ETH for gas, with Relay (relay.link; Solana depository program 99vQwt...rN2, verified against
// relayprotocol/relay-settlement). The keys are read from ~/.config/tome/mainnet-test (never printed).
//   cd services/api && npx tsx evals/mainnet-test/relay-bridge.ts quote <sol> [gasUsd]
//   cd services/api && npx tsx evals/mainnet-test/relay-bridge.ts send  <sol> [gasUsd]
// `send` refuses above MAX_SOL, re-quotes, checks the instructions only touch the depository program, the system and
// compute-budget programs, signs locally, sends, and waits for Relay's status to be final.
import fs from "node:fs";
import os from "node:os";
import {
  AddressLookupTableAccount, ComputeBudgetProgram, Connection, Keypair, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction,
} from "@solana/web3.js";
import { privateKeyToAccount } from "viem/accounts";

const MAX_SOL = 0.7; // the owner sends about $50 of SOL; this script never moves more than this in one go
const DIR = `${os.homedir()}/.config/tome/mainnet-test`;
const RPC = process.env.TOME_SOL_MAINNET_RPC ?? "https://api.mainnet-beta.solana.com";
const RELAY_PROGRAM = "99vQwtBwYtrqqD9YSXbdum3KBdxPAVxYTaQ3cfnJSrN2";
const ALLOWED_PROGRAMS = new Set([RELAY_PROGRAM, "11111111111111111111111111111111", ComputeBudgetProgram.programId.toBase58(),
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"]);
const USDC_ARB = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";

const sol = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(`${DIR}/solana.json`, "utf8"))));
const evm = privateKeyToAccount(fs.readFileSync(`${DIR}/evm.key`, "utf8").trim() as `0x${string}`).address;
const [cmd, amountArg, gasArg] = process.argv.slice(2);
const amount = Number(amountArg);
if (!["quote", "send"].includes(cmd ?? "") || !(amount > 0)) throw new Error("usage: relay-bridge.ts quote|send <sol> [gasUsd]");
if (amount > MAX_SOL) throw new Error(`refusing to bridge more than ${MAX_SOL} SOL in one go`);
const gasUsd = Number(gasArg ?? 1);

const body = {
  user: sol.publicKey.toBase58(), originChainId: 792703809, destinationChainId: 42161,
  originCurrency: "11111111111111111111111111111111", destinationCurrency: USDC_ARB, recipient: evm,
  tradeType: "EXACT_INPUT", amount: String(Math.round(amount * 1e9)), topupGas: gasUsd > 0, ...(gasUsd > 0 ? { topupGasAmount: String(Math.round(gasUsd * 1e6)) } : {}),
};
const q = await fetch("https://api.relay.link/quote", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
if (!q?.steps) throw new Error(`no quote: ${JSON.stringify(q).slice(0, 300)}`);
const d = q.details ?? {};
console.log(JSON.stringify({
  from: sol.publicKey.toBase58(), to: evm, sol: amount, inUsd: d.currencyIn?.amountUsd,
  usdcOut: Number(d.currencyOut?.amount ?? 0) / 1e6, usdcMin: Number(d.currencyOut?.minimumAmount ?? 0) / 1e6,
  gasTopupUsd: d.currencyGasTopup?.amountUsd ?? null, impactPct: d.totalImpact?.percent, requestId: q.steps?.[0]?.requestId ?? q.requestId ?? null,
}));
if (cmd === "quote") process.exit(0);

const conn = new Connection(RPC, "confirmed");
const item = q.steps[0]?.items?.[0];
if (!item?.data?.instructions) throw new Error("the quote has no Solana instructions");
const ixs: TransactionInstruction[] = item.data.instructions.map((ix: any) => {
  if (!ALLOWED_PROGRAMS.has(ix.programId)) throw new Error(`refusing: the bridge asks to call program ${ix.programId}`);
  return new TransactionInstruction({
    programId: new PublicKey(ix.programId), data: Buffer.from(String(ix.data).replace(/^0x/, ""), "hex"),
    keys: ix.keys.map((k: any) => ({ pubkey: new PublicKey(k.pubkey), isSigner: k.isSigner, isWritable: k.isWritable })),
  });
});
for (const ix of ixs) for (const k of ix.keys) if (k.isSigner && !k.pubkey.equals(sol.publicKey)) throw new Error("refusing: another signer is asked for");
const luts: AddressLookupTableAccount[] = [];
for (const a of item.data.addressLookupTableAddresses ?? []) {
  const r = await conn.getAddressLookupTable(new PublicKey(a));
  if (r.value) luts.push(r.value);
}
const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
const msg = new TransactionMessage({ payerKey: sol.publicKey, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message(luts);
const tx = new VersionedTransaction(msg);
tx.sign([sol]);
const sim = await conn.simulateTransaction(tx, { sigVerify: true });
if (sim.value.err) throw new Error(`simulation failed: ${JSON.stringify(sim.value.err)} ${(sim.value.logs ?? []).slice(-4).join(" | ")}`);
const sig = await conn.sendTransaction(tx, { skipPreflight: true, maxRetries: 3 });
await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
console.log(JSON.stringify({ sent: sig }));
const statusPath = item.check?.endpoint ?? `/intents/status/v3?requestId=${q.steps[0].requestId}`;
for (let i = 0; i < 90; i++) {
  const st = await fetch(`https://api.relay.link${statusPath}`).then((r) => r.json()).catch(() => null);
  if (st?.status === "success" || st?.status === "refund" || st?.status === "failure") { console.log(JSON.stringify({ relay: st.status, txHashes: st.txHashes ?? null })); break; }
  await new Promise((r) => setTimeout(r, 2000));
}
process.exit(0);
