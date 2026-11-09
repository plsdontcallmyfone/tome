// Keys for Solana (ed25519) and EVM / Hyperliquid (secp256k1), backed by the wallet's vault.
//
// - Derived accounts: the wallet's BIP-39 phrase, SLIP-0010 ed25519 at
//   m/44'/501'/i'/0' for account index i (same as Phantom, Solflare and
//   the reference wallet), and secp256k1 at m/44'/60'/0'/0/i for the EVM address of
//   the same account (MetaMask's path). The phrase is decrypted here from the wallet's persisted
//   state with the session `encryptionKey` the wallet writes on unlock, exactly as
//   the popup's restoreWalletSession does.
// - Imported accounts: a base58 secret key (64-byte keypair or 32-byte seed) or a
//   JSON byte array, encrypted with AES-256-GCM under
//   SHA-256("tome:imported:v1" || encryptionKey). They lock and unlock
//   with the wallet.
//
// Seeds never leave the service worker: callers outside get addresses only.
import { decryptPhrase } from '@shared/crypto/mnemonic-vault';
import { b58, b64, fromB64, fromHex, hex, utf8 } from '@shared/tome/core/bytes';
import { pubkeyOf, sha256 } from '@shared/tome/core/crypto';
import { evmKeyFromMnemonic, parseSecretKey, seedFromMnemonic } from '@shared/tome/core/vault';
import { evmAddressOf } from '@shared/tome/evm';
import type { PublicAccount } from '@shared/tome/types';

import { type EncryptedImport, getLocal, setLocal } from './store';

const rid = () => hex(crypto.getRandomValues(new Uint8Array(8)));

interface WalletVault {
  encryptedSecretKey: string;
  highestAccountIndex: number;
  currentAccountIndex: number;
}

/** The wallet's persisted wallet: encrypted phrase and account indices. */
export async function walletVault(): Promise<WalletVault | null> {
  const r = await chrome.storage.local.get('persist:root');
  const root = r['persist:root'] as any;
  const key = root?.softwareKeys?.entities?.default;
  if (!key || key.type !== 'software' || !key.encryptedSecretKey) return null;
  const idx = root?.accounts?.default ?? {};
  return {
    encryptedSecretKey: key.encryptedSecretKey,
    highestAccountIndex: Number(idx.highestAccountIndex ?? 0),
    currentAccountIndex: Number(idx.currentAccountIndex ?? 0),
  };
}

async function sessionKey(): Promise<string | null> {
  const r = await chrome.storage.session.get('encryptionKey');
  return (r.encryptionKey as string | undefined) ?? null;
}

// memory caches, valid for one (encrypted phrase, session key) pair
let cacheTag = '';
let cachedPhrase: string | null = null;
const seedCache = new Map<number, Uint8Array>();
const evmCache = new Map<number, Uint8Array>();

function resetCache(tag = '') {
  cacheTag = tag;
  cachedPhrase = null;
  seedCache.clear();
  evmCache.clear();
}

/** Drops the phrase and seeds this service worker holds (called when the session key goes). */
export function lockCaches() {
  resetCache();
}

export async function isInitialized() {
  return !!(await walletVault());
}

export async function isUnlocked() {
  const [v, k] = await Promise.all([walletVault(), sessionKey()]);
  if (!v || !k) {
    resetCache();
    return false;
  }
  return true;
}

async function phrase(): Promise<{ phrase: string; key: string; vault: WalletVault }> {
  const [vault, key] = await Promise.all([walletVault(), sessionKey()]);
  if (!vault) throw new Error('no wallet yet: create or restore one first');
  if (!key) {
    resetCache();
    throw new Error('wallet is locked');
  }
  const tag = hex(sha256(utf8(vault.encryptedSecretKey), utf8(key)));
  if (tag !== cacheTag || !cachedPhrase) {
    resetCache(tag);
    cachedPhrase = await decryptPhrase(vault.encryptedSecretKey, key);
  }
  return { phrase: cachedPhrase, key, vault };
}

function derivedSeed(p: string, index: number) {
  let s = seedCache.get(index);
  if (!s) {
    s = seedFromMnemonic(p, index);
    seedCache.set(index, s);
  }
  return s;
}

function derivedEvmKey(p: string, index: number) {
  let k = evmCache.get(index);
  if (!k) {
    k = evmKeyFromMnemonic(p, index);
    evmCache.set(index, k);
  }
  return k;
}

async function importCipherKey(encryptionKey: string) {
  const raw = sha256(utf8('tome:imported:v1'), utf8(encryptionKey));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function encryptImported(seed: Uint8Array, encryptionKey: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const k = await importCipherKey(encryptionKey);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, seed));
  return { iv: b64(iv), ct: b64(ct) };
}

export async function decryptImported(e: { iv: string; ct: string }, encryptionKey: string) {
  const k = await importCipherKey(encryptionKey);
  try {
    const pt = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromB64(e.iv) },
      k,
      fromB64(e.ct)
    );
    return new Uint8Array(pt);
  } catch {
    throw new Error('imported key cannot be decrypted with this wallet password');
  }
}

/** Refresh the public address caches of derived accounts (needs the wallet unlocked). */
export async function syncDerived(): Promise<void> {
  if (!(await isUnlocked())) return;
  const { phrase: p, vault } = await phrase();
  const [cached, cachedEvm] = await Promise.all([getLocal('derived'), getLocal('derivedEvm')]);
  const n = vault.highestAccountIndex + 1;
  const ok = (l: { index: number }[] | undefined) =>
    !!l && l.length === n && l.every((c, i) => c.index === i);
  if (ok(cached) && ok(cachedEvm)) return;
  const sol: { index: number; address: string }[] = [];
  const evm: { index: number; address: string }[] = [];
  for (let i = 0; i < n; i++) {
    sol.push(
      cached?.find(c => c.index === i) ?? { index: i, address: b58(pubkeyOf(derivedSeed(p, i))) }
    );
    evm.push(
      cachedEvm?.find(c => c.index === i) ?? {
        index: i,
        address: evmAddressOf(derivedEvmKey(p, i)),
      }
    );
  }
  await setLocal({ derived: sol, derivedEvm: evm });
}

export async function publicAccounts(): Promise<PublicAccount[]> {
  const [vault, derived, derivedEvm, imported, names] = await Promise.all([
    walletVault(),
    getLocal('derived'),
    getLocal('derivedEvm'),
    getLocal('imported'),
    getLocal('names'),
  ]);
  const out: PublicAccount[] = [];
  if (vault) {
    for (const d of derived ?? []) {
      if (d.index > vault.highestAccountIndex) continue;
      const id = `d:${d.index}`;
      out.push({
        id,
        name: names?.[id] ?? `Account ${d.index + 1}`,
        address: d.address,
        evmAddress: derivedEvm?.find(e => e.index === d.index)?.address,
        source: 'mnemonic',
        index: d.index,
      });
    }
  }
  for (const i of imported ?? []) {
    const id = `i:${i.id}`;
    out.push({ id, name: names?.[id] ?? i.name, address: i.address, source: 'imported' });
  }
  return out;
}

export async function selectedAccount(): Promise<PublicAccount | null> {
  const [accts, sel, vault] = await Promise.all([
    publicAccounts(),
    getLocal('selected'),
    walletVault(),
  ]);
  const fallback = vault ? `d:${vault.currentAccountIndex}` : '';
  return accts.find(a => a.id === sel) ?? accts.find(a => a.id === fallback) ?? accts[0] ?? null;
}

export async function selectAccount(id: string) {
  const accts = await publicAccounts();
  if (!accts.some(a => a.id === id)) throw new Error('no such account');
  await setLocal({ selected: id });
}

export async function renameAccount(id: string, name: string) {
  const names = (await getLocal('names')) ?? {};
  const t = name.trim().slice(0, 32);
  if (t) names[id] = t;
  else delete names[id];
  await setLocal({ names });
}

/** Adds an imported key (wallet must be unlocked). Selects it. */
export async function importKey(secret: string, name?: string): Promise<PublicAccount> {
  const key = await sessionKey();
  if (!key || !(await walletVault())) throw new Error('unlock the wallet first');
  const seed = parseSecretKey(secret);
  return storeImported(seed, key, name);
}

async function storeImported(seed: Uint8Array, key: string, name?: string) {
  const address = b58(pubkeyOf(seed));
  const all = await publicAccounts();
  const dup = all.find(a => a.address === address);
  if (dup) {
    await setLocal({ selected: dup.id });
    return dup;
  }
  const list = (await getLocal('imported')) ?? [];
  const enc = await encryptImported(seed, key);
  const item: EncryptedImport = {
    id: rid(),
    name: name?.trim() || `Imported ${list.length + 1}`,
    address,
    createdAt: Date.now(),
    ...enc,
  };
  list.push(item);
  await setLocal({ imported: list, selected: `i:${item.id}` });
  return (await publicAccounts()).find(a => a.id === `i:${item.id}`)!;
}

export async function removeImported(id: string) {
  const list = ((await getLocal('imported')) ?? []).filter(i => `i:${i.id}` !== id);
  await setLocal({ imported: list });
  if ((await getLocal('selected')) === id) await setLocal({ selected: undefined });
}

// ---------------------------------------------------------------- onboarding import

// A base58 key entered during onboarding waits here until the wallet has set the
// password (the session encryptionKey appears), then it is encrypted and
// selected. chrome.storage.session is memory only and limited to extension pages
// and this worker, so a worker restart in between does not lose it.
const STAGED = 'tome:stagedImport';

export async function stageImport(secret: string, name?: string) {
  const seed = parseSecretKey(secret);
  await chrome.storage.session.set({ [STAGED]: { seed: hex(seed), name: name ?? '' } });
  return { address: b58(pubkeyOf(seed)) };
}

let finishing: Promise<PublicAccount | null> | null = null;

/** Runs once at a time: the session-key and persist:root listeners can both fire. */
export function finishStagedImport(): Promise<PublicAccount | null> {
  if (!finishing)
    finishing = finishStagedImportOnce().finally(() => {
      finishing = null;
    });
  return finishing;
}

async function finishStagedImportOnce(): Promise<PublicAccount | null> {
  const r = await chrome.storage.session.get(STAGED);
  const staged = r[STAGED] as { seed: string; name: string } | undefined;
  if (!staged) return null;
  const key = await sessionKey();
  if (!key || !(await walletVault())) return null;
  await chrome.storage.session.remove(STAGED);
  await syncDerived();
  return storeImported(fromHex(staged.seed), key, staged.name || undefined);
}

/** Seed for an address. Internal to the background. */
export async function seedFor(address: string): Promise<Uint8Array> {
  const { phrase: p, key, vault } = await phrase();
  for (let i = 0; i <= vault.highestAccountIndex; i++) {
    const s = derivedSeed(p, i);
    if (b58(pubkeyOf(s)) === address) return s;
  }
  for (const imp of (await getLocal('imported')) ?? []) {
    if (imp.address !== address) continue;
    const s = await decryptImportedAny(imp, key);
    if (b58(pubkeyOf(s)) !== address) throw new Error('imported key does not match its address');
    return s;
  }
  throw new Error('account not in this wallet');
}

/** secp256k1 private key for an EVM address of a derived account. Internal to the background. */
export async function evmKeyFor(evmAddress: string): Promise<Uint8Array> {
  const { phrase: p, vault } = await phrase();
  const want = evmAddress.toLowerCase();
  for (let i = 0; i <= vault.highestAccountIndex; i++) {
    const k = derivedEvmKey(p, i);
    if (evmAddressOf(k).toLowerCase() === want) return k;
  }
  throw new Error('EVM account not in this wallet (imported keys have no EVM address)');
}

/** Main ciphertext first; during a password change the previous one (`prev`) as well. */
async function decryptImportedAny(imp: EncryptedImport, key: string) {
  try {
    return await decryptImported(imp, key);
  } catch (e) {
    if (imp.prev) return decryptImported(imp.prev, key);
    throw e;
  }
}

// ---------------------------------------------------------------- password change

/**
 * Step 1 of a password change (Settings, Change password): re-encrypt every imported key under
 * the new session key, keeping the current ciphertext as `prev`, so the keys open with either
 * key until the change finishes. The phrase vault itself is the wallet's and is re-encrypted by
 * the popup.
 */
export async function rekeyImportedBegin(newKey: string) {
  const key = await sessionKey();
  if (!key || !(await walletVault())) throw new Error('unlock the wallet first');
  if (!/^[0-9a-f]{16,}$/i.test(newKey)) throw new Error('bad encryption key');
  const list = (await getLocal('imported')) ?? [];
  const out: EncryptedImport[] = [];
  for (const imp of list) {
    const seed = await decryptImportedAny(imp, key);
    const enc = await encryptImported(seed, newKey);
    out.push({ ...imp, ...enc, prev: { iv: imp.iv, ct: imp.ct } });
  }
  await setLocal({ imported: out });
  return { imported: out.length };
}

/**
 * Step 2, once the wallet holds the new session key: keep whichever ciphertext opens with it and
 * drop the other. Runs again on every session key change, so an interrupted change settles.
 */
export async function rekeyImportedCommit() {
  const key = await sessionKey();
  if (!key) return { settled: 0 };
  const list = (await getLocal('imported')) ?? [];
  if (!list.some(i => i.prev)) return { settled: 0 };
  let settled = 0;
  const out: EncryptedImport[] = [];
  for (const imp of list) {
    if (!imp.prev) {
      out.push(imp);
      continue;
    }
    const { prev, ...rest } = imp;
    const mainOk = await decryptImported(rest, key).then(
      () => true,
      () => false
    );
    if (mainOk) out.push(rest);
    else {
      const prevOk = await decryptImported(prev, key).then(
        () => true,
        () => false
      );
      // neither opens with this key: keep both until the matching key appears
      out.push(prevOk ? { ...rest, ...prev } : imp);
      if (!prevOk) continue;
    }
    settled++;
  }
  await setLocal({ imported: out });
  return { settled };
}

// ---------------------------------------------------------------- export

/**
 * The 64-byte base58 secret key (seed || public key, the Phantom / Solana CLI form) of one
 * account, for Settings, Export private key. The popup proves the password by deriving the
 * encryption key from it; only a key equal to the live session key is accepted.
 */
export async function exportSecretKey(id: string, encryptionKey: string) {
  const key = await sessionKey();
  if (!key) throw new Error('wallet is locked');
  if (encryptionKey !== key) throw new Error('The password you entered is invalid');
  const acct = (await publicAccounts()).find(a => a.id === id);
  if (!acct) throw new Error('no such account');
  const seed = await seedFor(acct.address);
  const pub = pubkeyOf(seed);
  const out = new Uint8Array(64);
  out.set(seed, 0);
  out.set(pub, 32);
  return { address: acct.address, name: acct.name, secretKey: b58(out) };
}
