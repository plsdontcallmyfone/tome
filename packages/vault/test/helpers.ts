import { secp256k1 } from "@noble/curves/secp256k1";
import { Keypair } from "@solana/web3.js";
import { base58 } from "@scure/base";
import { privateKeyToAddress } from "@tome/hl";
import { createVault, memoryStorage, STORAGE_KEY, type VaultOptions } from "../src/index";

export const PASSWORD = "correct horse battery";
export const MAIN = "0x1719884eb866cb12b2287399b15f7db5e7d775ea";

/** A fresh EVM key, made at run time. `address` comes from packages/hl, not from the vault. */
export function newEvmKey() {
  const bytes = secp256k1.utils.randomPrivateKey();
  const hex = Buffer.from(bytes).toString("hex");
  return { bytes, hex, hex0x: `0x${hex}`, address: privateKeyToAddress(hex) };
}

/** A fresh Solana key. `address` comes from @solana/web3.js, not from the vault. */
export function newSolKey() {
  const keypair = Keypair.generate();
  return {
    keypair,
    bytes: keypair.secretKey,
    base58: base58.encode(keypair.secretKey),
    json: JSON.stringify(Array.from(keypair.secretKey)),
    address: keypair.publicKey.toBase58(),
  };
}

export async function newVault(opts: VaultOptions = {}) {
  const storage = memoryStorage();
  const vault = createVault(storage, opts);
  await vault.create(PASSWORD);
  return { storage, vault };
}

export function readStored(storage: { dump(): Record<string, string> }): any {
  return JSON.parse(storage.dump()[STORAGE_KEY]!);
}

export async function writeStored(storage: { set(k: string, v: string): Promise<void> }, stored: unknown) {
  await storage.set(STORAGE_KEY, JSON.stringify(stored));
}

/** Flip one bit in the middle of a base64 field. */
export function flip(b64: string): string {
  const b = Buffer.from(b64, "base64");
  const i = Math.floor(b.length / 2);
  b[i] = b[i]! ^ 0x01;
  return b.toString("base64");
}

export async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return (e as { code?: string }).code ?? `not a VaultError: ${String(e)}`;
  }
  return "resolved";
}
