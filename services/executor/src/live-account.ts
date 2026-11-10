// Which account a live trade goes through (docs/VAULT.md V2).
//
// A user's keys live on their device. What the server knows is the public signer registry (trade_keys):
// address, kind, network, label, where the key lives, and an on/off switch. An account row belongs to a
// registered signer and is only used while that signer is on. The server holds nothing that can sign: a
// live order is prepared here and signed on the device (sign.ts). Rows from before the registry (a
// Hyperliquid agent key tome made, a Solana vault with tome's trading key) have no signer and cannot trade;
// their keys were wiped by migration 0018. The practice row (address 'practice') is never a live account.
import { one, q } from "@tome/db";

export const KEY_OFF = "This key is switched off. Turn it on in Keys.";
export const KEY_GONE = "The key for this account was removed. Add it to your device vault again in Keys.";
export const noKeyMessage = (venue: "hyperliquid" | "solana") =>
  venue === "hyperliquid" ? "Add a Hyperliquid key to your device vault and switch it on before trading live." : "Add a Solana key to your device vault and switch it on before trading live.";
export const NEEDS_DEVICE = "it needs a signature from a device that holds the key";

/** A refusal the user can fix on the Keys page. */
export class KeyError extends Error {}

const SELECT = `select a.*, k.kind as key_kind, k.label as key_label, k.enabled as key_enabled, k.address as key_address, k.main_address as key_main_address,
         k.location as key_location, k.removed_at as key_removed_at, k.created_at as key_created_at
  from accounts a left join trade_keys k on k.id = a.trade_key_id`;

/** 'on': a registered signer that may be asked to sign. 'off': one the user switched off or removed. 'none': no signer on this row. */
export function keyState(a: any): "on" | "off" | "none" {
  if (!a?.trade_key_id) return "none";
  return a.key_enabled === true && !a.key_removed_at && a.key_address ? "on" : "off";
}

/**
 * The account live trades use for a venue: the newest registered signer that is switched on. Throws
 * KeyError when signers exist but every one is off. Null when the user has nothing to trade with.
 */
export async function liveAccount(userId: string, venue: "hyperliquid" | "solana", network: string): Promise<any | null> {
  const rows = await q<any>(`${SELECT} where a.user_id = $1 and a.venue = $2 and a.network = $3 and a.address <> 'practice' order by a.created_at desc`, [userId, venue, network]);
  const on = rows.filter((a) => keyState(a) === "on").sort((x, y) => new Date(y.key_created_at).getTime() - new Date(x.key_created_at).getTime());
  if (on[0]) return on[0];
  if (rows.some((a) => keyState(a) === "off")) throw new KeyError(KEY_OFF);
  return null;
}

/** The account a position sits on, with its signer's state. */
export async function accountWithKey(accountId: string): Promise<any | null> {
  return one<any>(`${SELECT} where a.id = $1`, [accountId]);
}

/** Why this account's signer may not be asked to sign right now, or null when it may. */
export function signRefusal(a: any): string | null {
  if (!a) return KEY_GONE;
  if (keyState(a) === "off") return KEY_OFF;
  if (keyState(a) === "none") return KEY_GONE;
  return null;
}

/** Note that a registered signer just signed something tome relayed. */
export async function markKeyUsed(a: any): Promise<void> {
  if (a?.trade_key_id) await q("update trade_keys set last_used_at = now() where id = $1", [a.trade_key_id]);
}
