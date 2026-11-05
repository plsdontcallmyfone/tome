// Agent keys at rest: AES-256-GCM under the key in TOME_KEY_ENC_FILE (default ~/.config/tome/key-enc).
// Only agent (trading-only) keys are ever stored; a user's main key never reaches the server.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import { secp256k1 } from "@noble/curves/secp256k1";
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
