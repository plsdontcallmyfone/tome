"use client";
// "Make wallets for me" at sign-up (owner 2026-12-23): a recovery phrase made in this browser, its keys put in
// the device vault, then registered with tome on every testnet venue so the person can trade at once.
//
// Two halves, because registering needs a signed-in user and the keys must be in the vault before sign-in
// (the phrase's EVM key is what signs in when there is no email):
//   keepPhraseKeys   derive, open or create the vault, import one key per venue (no network calls)
//   registerPending  after sign-in: prove each new key to tome (signed challenge) and switch it on
// The phrase itself is never stored, sent or logged; only the vault holds the derived secrets, encrypted.
import { deriveKeys, VaultError, type KeyKind } from "@tome/vault";
import { register, registered, vault } from "@/lib/vault";

/** One key per venue tome trades on (testnets; mainnet stays behind its own switches and caps). */
const VENUES: { kind: KeyKind; network: string; label: string; chain: "evm" | "sol" }[] = [
  { kind: "evm_pk", network: "hyperliquid:testnet", label: "Hyperliquid", chain: "evm" },
  { kind: "evm_pk", network: "evm:sepolia", label: "Sepolia", chain: "evm" },
  { kind: "evm_pk", network: "evm:base-sepolia", label: "Base Sepolia", chain: "evm" },
  { kind: "sol_pk", network: "solana:devnet", label: "Solana", chain: "sol" },
];
const PENDING = "tome-register-pending";

/** Put the phrase's keys in this browser's vault, locked by `password`. Returns the EVM and Solana addresses. */
export async function keepPhraseKeys(phrase: string, password: string): Promise<{ evm: string; sol: string }> {
  const keys = deriveKeys(phrase);
  const st = await vault.status();
  if (!st.exists) await vault.create(password);
  else if (!st.unlocked) await vault.unlock(password);
  for (const v of VENUES) {
    try { await vault.importKey({ kind: v.kind, label: v.label, network: v.network, secret: keys[v.chain].secret }); }
    catch (e) { if (!(e instanceof VaultError && e.code === "duplicate")) throw e; }
  }
  try { sessionStorage.setItem(PENDING, JSON.stringify([keys.evm.address.toLowerCase(), keys.sol.address])); } catch {}
  return { evm: keys.evm.address, sol: keys.sol.address };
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
  for (const k of st.keys) {
    const mine = want.some((a) => a.toLowerCase() === k.address.toLowerCase());
    if (mine && !known(k.network, k.address)) await register(k.id);
  }
  try { sessionStorage.removeItem(PENDING); } catch {}
}
