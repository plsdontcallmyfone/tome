// Proof that a trading address belongs to the user: they sign a one-time text with it (EIP-191
// personal_sign, e.g. from the tome extension), tome recovers the signer and marks the address proven.
// Only proven addresses count toward the trader rating and tome's shared models.
import crypto from "node:crypto";
import { secp256k1 } from "@noble/curves/secp256k1";
import { keccak_256 } from "@noble/hashes/sha3";
import { q, one, config } from "@tome/db";

const ADDR = /^0x[0-9a-fA-F]{40}$/;
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

/** The address that signed `message` with personal_sign (EIP-191). Signature: 0x r(32) s(32) v(1). */
export function recoverPersonalSign(message: string, signature: string): string {
  const sig = signature.startsWith("0x") ? signature.slice(2) : signature;
  if (!/^[0-9a-fA-F]{130}$/.test(sig)) throw new Error("not a 65-byte signature");
  const msg = Buffer.from(message, "utf8");
  const digest = keccak_256(Buffer.concat([Buffer.from(`\x19Ethereum Signed Message:\n${msg.length}`, "utf8"), msg]));
  let v = parseInt(sig.slice(128), 16);
  if (v >= 27) v -= 27;
  if (v !== 0 && v !== 1) throw new Error("bad recovery byte");
  const pub = secp256k1.Signature.fromCompact(sig.slice(0, 128)).addRecoveryBit(v).recoverPublicKey(digest).toRawBytes(false);
  return "0x" + hex(keccak_256(pub.slice(1)).slice(-20));
}

export function proofMessage(p: { address: string; nonce: string; expiresAt: string }): string {
  return [
    "tome: prove this trading account is yours",
    "",
    `Account: ${p.address.toLowerCase()}`,
    "Signing this moves no funds and approves nothing. It lets your track record on this account count in tome.",
    "",
    `Nonce: ${p.nonce}`,
    `Expires: ${p.expiresAt}`,
  ].join("\n");
}

/** Step 1: the text to sign with the address. */
export async function proveAddressStart(userId: string, address: string): Promise<{ address: string; message: string; nonce: string; expiresAt: string }> {
  if (!ADDR.test(address)) throw new Error("not an EVM address");
  const ttl = Number(await config("coach.proof_ttl_secs"));
  const nonce = crypto.randomBytes(16).toString("hex");
  const expiresAt = new Date(Date.now() + ttl * 1000).toISOString();
  const a = address.toLowerCase();
  const message = proofMessage({ address: a, nonce, expiresAt });
  await q("insert into address_proofs (nonce, user_id, address, message) values ($1,$2,$3,$4)", [nonce, userId, a, message]);
  await q("delete from address_proofs where created_at < now() - interval '1 day'");
  return { address: a, message, nonce, expiresAt };
}

/** Step 2: check the signature against the latest unused message for this user and address. */
export async function proveAddressFinish(userId: string, address: string, signature: string): Promise<{ proven: true; address: string; linked: number }> {
  if (!ADDR.test(address)) throw new Error("not an EVM address");
  const a = address.toLowerCase();
  const ttl = Number(await config("coach.proof_ttl_secs"));
  const p = await one<{ nonce: string; message: string; created_at: Date }>(
    "select nonce, message, created_at from address_proofs where user_id = $1 and address = $2 and used_at is null order by created_at desc limit 1", [userId, a]);
  if (!p) throw new Error("no proof was started for this address; start again");
  if (Date.now() - new Date(p.created_at).getTime() > ttl * 1000) throw new Error("this proof request expired; start again");
  let signer: string;
  try { signer = recoverPersonalSign(p.message, signature); } catch (e) { throw new Error(`signature not accepted: ${(e as Error).message}`); }
  if (signer !== a) throw new Error("the signature was made by a different address");
  const burned = await one("update address_proofs set used_at = now() where nonce = $1 and used_at is null returning nonce", [p.nonce]);
  if (!burned) throw new Error("this proof request was already used");
  return { proven: true, address: a, linked: await markAddressProven(userId, a) };
}

/**
 * Mark every linked row of this address as proven. With `link` (the default) an address that is not
 * linked yet is linked first, on `network` (mainnet by default, where real trading happens). Call it only after the user has shown
 * control of the address: the signed text above, or a key registered as a signer with a signed challenge
 * (services/api/src/trade-keys.ts). Returns how many linked rows are now proven.
 */
export async function markAddressProven(userId: string, address: string, network: "mainnet" | "testnet" = "mainnet", link = true): Promise<number> {
  const a = address.toLowerCase();
  const has = await one("select 1 from linked_addresses where user_id = $1 and address = $2", [userId, a]);
  if (!has && link) await q("insert into linked_addresses (user_id, network, address, proven, proven_at) values ($1,$3,$2,true,now())", [userId, a, network]);
  const rows = await q("update linked_addresses set proven = true, proven_at = coalesce(proven_at, now()) where user_id = $1 and address = $2 returning id", [userId, a]);
  return rows.length;
}
