// Keys at rest: AES-256-GCM under the key in TOME_KEY_ENC_FILE (default ~/.config/tome/key-enc).
// What is stored: the keys a user imported on the Keys page (docs/KEYS.md N4: Hyperliquid API keys, EVM and
// Solana private keys), and the agent keys tome made for older connections. The rule that replaced "a
// user's main key never reaches the server": the server holds imported keys sealed, only the fixed trade
// code paths in this package unseal them, there is no transfer or withdraw code path, and the model never
// sees a key or builds a transaction. Never log, print or return what seal() takes or unseal() gives.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import { secp256k1 } from "@noble/curves/secp256k1";
import { Keypair } from "@solana/web3.js";
import { privateKeyToAddress } from "@tome/hl";

function encKey(): Buffer {
  const f = process.env.TOME_KEY_ENC_FILE ?? `${os.homedir()}/.config/tome/key-enc`;
  const k = Buffer.from(fs.readFileSync(f, "utf8").trim(), "base64");
  if (k.length !== 32) throw new Error("key-enc must be 32 bytes base64");
  return k;
}

export function seal(plain: string): Buffer {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", encKey(), iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]);
}

export function unseal(sealed: Buffer): string {
  const iv = sealed.subarray(0, 12), tag = sealed.subarray(12, 28), ct = sealed.subarray(28);
  const d = crypto.createDecipheriv("aes-256-gcm", encKey(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]).toString("utf8");
}

/** A fresh Hyperliquid agent (API wallet) key. Never reuse an agent address (HL replay rule). */
export function newEvmAgent(): { address: string; privateKey: string } {
  const sk = secp256k1.utils.randomPrivateKey();
  const privateKey = "0x" + Buffer.from(sk).toString("hex");
  return { address: privateKeyToAddress(privateKey).toLowerCase(), privateKey };
}

/** A fresh Solana trading key for one user's mandate. The secret is the 64-byte key, base64, sealed at rest. */
export function newSolAgent(): { address: string; secretKey: string } {
  const kp = Keypair.generate();
  return { address: kp.publicKey.toBase58(), secretKey: Buffer.from(kp.secretKey).toString("base64") };
}

export function solAgentFromSealed(sealed: Buffer): Keypair {
  return Keypair.fromSecretKey(Uint8Array.from(Buffer.from(unseal(sealed), "base64")));
}
