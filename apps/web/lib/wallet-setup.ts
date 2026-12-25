"use client";
// "Make wallets for me" at sign-up (owner 2026-12-23): a recovery phrase made in this browser, its keys put in
// the device vault, then registered with tome on every live venue (mainnet since 2026-12-25: Hyperliquid, Solana,
// Arbitrum, Base, Ethereum; PHRASE_VENUES) so the person can trade at once. Each live trade still needs approval.
//
// Two halves, because registering needs a signed-in user and the keys must be in the vault before sign-in
// (the phrase's EVM key is what signs in when there is no email):
//   keepPhraseKeys   derive, open or create the vault, import one key per venue (no network calls)
//   registerPending  after sign-in: prove each new key to tome (signed challenge) and switch it on
// The phrase itself is never stored, sent or logged; only the vault holds the derived secrets, encrypted.
import { PHRASE_VENUES, importPhrase } from "@tome/vault";
import { register, registered, vault } from "@/lib/vault";

const PENDING = "tome-register-pending";

/** Put the phrase's keys in this browser's vault, locked by `password`. Returns the EVM and Solana addresses. */
export async function keepPhraseKeys(phrase: string, password: string): Promise<{ evm: string; sol: string }> {
  const st = await vault.status();
  if (!st.exists) await vault.create(password);
  else if (!st.unlocked) await vault.unlock(password);
  const { evm, sol } = await importPhrase(vault, phrase);
  try { sessionStorage.setItem(PENDING, JSON.stringify([evm.toLowerCase(), sol])); } catch {}
  return { evm, sol };
}

/** Signed in now: register every phrase key tome does not know yet and switch it on. Safe to call repeatedly. */
export async function registerPending(): Promise<void> {
  let want: string[];
  try { want = JSON.parse(sessionStorage.getItem(PENDING) ?? "null"); } catch { return; }
  if (!Array.isArray(want) || !want.length) return;
  const st = await vault.status();
  if (!st.unlocked) return;
  const have = await registered();
  const known = (network: string, address: string) =>
    have.some((r: any) => r.network === network && String(r.address).toLowerCase() === address.toLowerCase());
  // only the live venues: an older testnet key of the same address is left alone (tome no longer takes new ones)
  const live = (network: string) => PHRASE_VENUES.some((v) => v.network === network);
  for (const k of st.keys) {
    const mine = live(k.network) && want.some((a) => a.toLowerCase() === k.address.toLowerCase());
    if (mine && !known(k.network, k.address)) await register(k.id);
  }
  try { sessionStorage.removeItem(PENDING); } catch {}
}
