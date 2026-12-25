// A recovery phrase made in the browser at sign-up (owner 2026-12-23): twelve BIP-39 words, from which every
// key tome trades with is derived, so the person writes down one thing and can restore all of it in any wallet.
//
//   EVM (Hyperliquid, Sepolia, Base Sepolia)  m/44'/60'/0'/0/0   (MetaMask, Rabby: the first account)
//   Solana                                    m/44'/501'/0'/0'   (Phantom, Solflare: the first account)
//
// Nothing here stores or sends anything. The derived secrets go straight into the device vault (importKey), the
// phrase is shown once for the person to save, and the server only ever sees addresses and signatures.
import { hmac } from "@noble/hashes/hmac";
import { pbkdf2 } from "@noble/hashes/pbkdf2";
import { sha512 } from "@noble/hashes/sha2";
import { ed25519 } from "@noble/curves/ed25519";
import { english, generateMnemonic as viemGenerate, mnemonicToAccount } from "viem/accounts";
import { bytesToHex } from "viem";
import { base58 } from "@scure/base";
import { validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english";

/** Twelve words (128 bits of entropy) from the browser's secure random source. */
export function makeMnemonic(): string {
  return viemGenerate(english, 128);
}

/** Whether these are twelve or twenty-four words from the English list (checksum included). */
export function isMnemonic(phrase: string): boolean {
  return validateMnemonic(normalize(phrase), wordlist);
}

const normalize = (phrase: string) => phrase.trim().toLowerCase().split(/\s+/).join(" ");
const enc = new TextEncoder();

/** BIP-39 seed: PBKDF2-HMAC-SHA512, 2048 rounds, salt "mnemonic" (no passphrase). */
function seedOf(phrase: string): Uint8Array {
  return pbkdf2(sha512, enc.encode(normalize(phrase).normalize("NFKD")), enc.encode("mnemonic"), { c: 2048, dkLen: 64 });
}

/** SLIP-0010 ed25519 derivation (hardened steps only, as ed25519 requires). Returns the 32-byte private seed. */
function slip10Ed25519(seed: Uint8Array, path: number[]): Uint8Array {
  let I = hmac(sha512, enc.encode("ed25519 seed"), seed);
  let key = I.slice(0, 32), chain = I.slice(32);
  for (const index of path) {
    const data = new Uint8Array(37);
    data[0] = 0;
    data.set(key, 1);
    new DataView(data.buffer).setUint32(33, (index | 0x80000000) >>> 0);
    I = hmac(sha512, chain, data);
    key = I.slice(0, 32); chain = I.slice(32);
  }
  return key;
}

export type DerivedKeys = {
  evm: { address: string; secret: string };   // secret: 0x + 64 hex, what vault.importKey takes for evm_pk
  sol: { address: string; secret: string };   // secret: base58 of the 64-byte keypair, what importKey takes for sol_pk
};

/** The EVM and Solana keys of a phrase. Call only in the browser, and hand the secrets straight to the vault. */
export function deriveKeys(phrase: string): DerivedKeys {
  const words = normalize(phrase);
  const acct = mnemonicToAccount(words, { path: "m/44'/60'/0'/0/0" });
  const evmSecret = acct.getHdKey().privateKey;
  if (!evmSecret) throw new Error("Could not derive the EVM key.");
  const solSeed = slip10Ed25519(seedOf(words), [44, 501, 0, 0]);
  const solPub = ed25519.getPublicKey(solSeed);
  const solPair = new Uint8Array(64);
  solPair.set(solSeed, 0); solPair.set(solPub, 32);
  return {
    evm: { address: acct.address, secret: bytesToHex(evmSecret) },
    sol: { address: base58.encode(solPub), secret: base58.encode(solPair) },
  };
}

/** EIP-191 personal_sign of a text with the phrase's EVM key (signing in with the wallet, SIWE). */
export async function signTextWithPhrase(phrase: string, text: string): Promise<{ address: string; signature: string }> {
  const acct = mnemonicToAccount(normalize(phrase), { path: "m/44'/60'/0'/0/0" });
  return { address: acct.address, signature: await acct.signMessage({ message: text }) };
}

/** One key per venue tome trades live on, from a phrase. Live = mainnet (owner 2026-12-25, docs/MAINNET.md): one EVM
 *  address for Hyperliquid and the three EVM chains, one Solana address. Keep in step with keys.allowed_networks. */
export const PHRASE_VENUES = [
  { kind: "evm_pk", network: "hyperliquid:mainnet", label: "Hyperliquid", chain: "evm" },
  { kind: "evm_pk", network: "evm:arbitrum", label: "Arbitrum", chain: "evm" },
  { kind: "evm_pk", network: "evm:base", label: "Base", chain: "evm" },
  { kind: "evm_pk", network: "evm:ethereum", label: "Ethereum", chain: "evm" },
  { kind: "sol_pk", network: "solana:mainnet", label: "Solana", chain: "sol" },
] as const;
