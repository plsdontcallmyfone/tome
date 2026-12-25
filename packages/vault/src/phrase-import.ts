// Put a recovery phrase's keys into an unlocked vault, one per venue (PHRASE_VENUES). Used by sign-up in the
// web app and by "Add from a recovery phrase" in Keys (web and extension), so both hold the same keys.
import { VaultError } from "./errors";
import { PHRASE_VENUES, deriveKeys } from "./mnemonic";
import type { Vault } from "./vault";

/** Imports what is missing (a key already in the vault is skipped) and returns the ids of the phrase's keys. */
export async function importPhrase(vault: Vault, phrase: string): Promise<{ ids: string[]; evm: string; sol: string }> {
  const keys = deriveKeys(phrase);
  for (const v of PHRASE_VENUES) {
    try { await vault.importKey({ kind: v.kind, label: v.label, network: v.network, secret: keys[v.chain].secret }); }
    catch (e) { if (!(e instanceof VaultError && e.code === "duplicate")) throw e; }
  }
  const st = await vault.status();
  const mine = (a: string) => a.toLowerCase() === keys.evm.address.toLowerCase() || a === keys.sol.address;
  // only the phrase's keys on today's venues: an older testnet key of the same address stays in the vault, unlisted here
  const live = (n: string) => PHRASE_VENUES.some((v) => v.network === n);
  return { ids: st.keys.filter((k) => mine(k.address) && live(k.network)).map((k) => k.id), evm: keys.evm.address, sol: keys.sol.address };
}
