// Which account a live trade goes through (docs/KEYS.md N4).
//
// A user's keys are imported on the web dashboard (trade_keys) and each has an on/off switch. An account
// row that belongs to an imported key is only used while that key is on. Rows from before imported keys
// (a Hyperliquid agent key tome made, a Solana vault) have no trade key and keep working as they did.
// The practice bookkeeping row (address 'practice') is never a live account.
import { one, q } from "@tome/db";

export const KEY_OFF = "This key is switched off. Turn it on in Keys.";
export const KEY_GONE = "The key for this account was removed. Import one in Keys.";
export const noKeyMessage = (venue: "hyperliquid" | "solana") =>
  venue === "hyperliquid" ? "Import a Hyperliquid key in Keys and switch it on before trading live." : "Import a Solana key in Keys and switch it on before trading live.";

/** A refusal the user can fix on the Keys page. */
export class KeyError extends Error {}

const SELECT = `select a.*, k.kind as key_kind, k.label as key_label, k.enabled as key_enabled, k.key_enc as key_enc, k.removed_at as key_removed_at, k.created_at as key_created_at
  from accounts a left join trade_keys k on k.id = a.trade_key_id`;

/** 'on': an imported key that may sign. 'off': an imported key the user switched off. 'none': no imported key on this row. */
export function keyState(a: any): "on" | "off" | "none" {
  if (!a?.trade_key_id) return "none";
  return a.key_enabled === true && !a.key_removed_at && a.key_enc ? "on" : "off";
}

const legacyUsable = (a: any) =>
  keyState(a) === "none" && Boolean(a.agent_key_enc) && (a.venue !== "solana" || (Boolean(a.mandate) && Boolean(a.mandate_opened_at)));

/**
 * The account live trades use for a venue: the newest imported key that is switched on, else an older
 * connection without an imported key. Throws KeyError when keys exist but every one is off. Null when the
 * user has nothing to trade with.
 */
export async function liveAccount(userId: string, venue: "hyperliquid" | "solana", network: string): Promise<any | null> {
  const rows = await q<any>(`${SELECT} where a.user_id = $1 and a.venue = $2 and a.network = $3 and a.address <> 'practice' order by a.created_at desc`, [userId, venue, network]);
  const on = rows.filter((a) => keyState(a) === "on").sort((x, y) => new Date(y.key_created_at).getTime() - new Date(x.key_created_at).getTime());
  if (on[0]) return on[0];
  const legacy = rows.find(legacyUsable);
  if (legacy) return legacy;
  if (rows.some((a) => keyState(a) === "off")) throw new KeyError(KEY_OFF);
  return null;
}

/** The account a position sits on, with its key state, for a close. */
export async function accountWithKey(accountId: string): Promise<any | null> {
  return one<any>(`${SELECT} where a.id = $1`, [accountId]);
}

/** Why this account may not sign right now, or null when it may. */
export function signRefusal(a: any): string | null {
  if (!a) return KEY_GONE;
  if (keyState(a) === "off") return KEY_OFF;
  if (keyState(a) === "none" && !a.agent_key_enc) return KEY_GONE;
  return null;
}

/** Note that an imported key just signed something. */
export async function markKeyUsed(a: any): Promise<void> {
  if (a?.trade_key_id) await q("update trade_keys set last_used_at = now() where id = $1", [a.trade_key_id]);
}
