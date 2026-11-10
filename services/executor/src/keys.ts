// There are no keys here (docs/VAULT.md V2).
//
// tome's server never receives, stores or uses a user's private key. Keys live in a password-locked vault
// on the user's device (packages/vault). The server prepares an order, the device signs it when the user
// approves, and the server relays the signed order after checking that the registered key signed exactly
// what was prepared (sign.ts). The sealing code that used to live in this file (AES-256-GCM under
// ~/.config/tome/key-enc) is gone, together with the Hyperliquid agent keys and Solana vault trading keys
// tome used to make; migration 0018 wiped what was stored and dropped the columns. tome's own keys (the
// attestor, the receipts signer) are files under ~/.config/tome and never came through here.
//
// What remains is the guard every route that takes a body about keys runs: nothing that looks like a
// private key is accepted, whatever field it arrives in. Never log or echo what this function inspects.

export const NO_KEYS = "tome never accepts private keys. Keep the key in your device vault.";

const SECRET_FIELD = /^(secret|secretkey|secret_key|privatekey|private_key|key|mnemonic|seed|seedphrase|seed_phrase)$/i;
const HEX_KEY = /^(?:0x)?[0-9a-fA-F]{64}$/;
const B58_KEY = /^[1-9A-HJ-NP-Za-km-z]{87,88}$/;

/**
 * True when a request body carries something that is, or is named like, a private key: a field called
 * secret / privateKey / key (and their spellings), a 64 hex character string (an EVM key), an 87 or 88
 * character base58 string (a Solana secret key), or a list of 64 bytes (a Solana key file). Looks at every
 * value, however deep.
 */
export function hasKeyMaterial(v: unknown, depth = 0): boolean {
  if (depth > 8) return true; // nothing tome accepts is nested this deep
  if (typeof v === "string") { const s = v.trim(); return HEX_KEY.test(s) || B58_KEY.test(s) || (s.startsWith("[") && byteList(s)); }
  if (Array.isArray(v)) return (v.length === 64 && v.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) || v.some((x) => hasKeyMaterial(x, depth + 1));
  if (v && typeof v === "object") return Object.entries(v as Record<string, unknown>).some(([k, x]) => SECRET_FIELD.test(k) || hasKeyMaterial(x, depth + 1));
  return false;
}

function byteList(s: string): boolean {
  try { const a: unknown = JSON.parse(s); return Array.isArray(a) && a.length === 64 && a.every((n) => Number.isInteger(n) && n >= 0 && n <= 255); } catch { return false; }
}
