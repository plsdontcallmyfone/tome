// Wallet state in chrome.storage.local under "tome:*" keys (public data only: networks,
// selection, permissions, activity, caches) plus the encrypted imported keys. Sign out
// clears chrome.storage.local, which removes all of it. Unlocked seeds are never stored:
// keyring.ts derives them on demand from the vault.
import { DEFAULT_NETWORK_ID, type Network, PRESETS } from '@shared/tome/networks';
import type { ActivityItem, Permission, Settings } from '@shared/tome/types';

export interface EncryptedImport {
  id: string;
  name: string;
  address: string;
  iv: string;
  ct: string;
  createdAt: number;
  /** the ciphertext under the previous session key while a password change finishes */
  prev?: { iv: string; ct: string };
}

interface LocalState {
  /** public address cache of derived accounts, by account index */
  derived?: { index: number; address: string }[];
  imported?: EncryptedImport[];
  /** "d:<index>" (account index) or "i:<import id>" */
  selected?: string;
  names?: Record<string, string>;
  settings?: Settings;
  networks?: Network[];
  permissions?: Record<string, Permission>;
  activity?: ActivityItem[];
  /** public EVM address cache of derived accounts, by account index */
  derivedEvm?: { index: number; address: string }[];
}

const PREFIX = 'tome:';

export async function getLocal<K extends keyof LocalState>(k: K): Promise<LocalState[K]> {
  const key = PREFIX + k;
  const r = await chrome.storage.local.get(key);
  return r[key] as LocalState[K];
}

export async function setLocal(patch: Partial<LocalState>) {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) out[PREFIX + k] = v;
  await chrome.storage.local.set(out);
}

/** Minutes of system idle before the wallet locks itself (security pass 2026-10-21; was never). */
const DEFAULT_AUTO_LOCK_MINUTES = 15;

const defaultSettings = (): Settings => ({
  networkId: DEFAULT_NETWORK_ID,
  autoLockMinutes: DEFAULT_AUTO_LOCK_MINUTES,
  autoLockV: 1,
  theme: 'system',
});

export async function settings(): Promise<Settings> {
  const saved: Partial<Settings> = (await getLocal('settings')) ?? {};
  const s = { ...defaultSettings(), ...saved };
  // settings saved before the auto-lock existed carry autoLockMinutes 0 without a user choice
  if (saved.autoLockV !== 1) {
    s.autoLockMinutes = DEFAULT_AUTO_LOCK_MINUTES;
    s.autoLockV = 1;
  }
  return s;
}

export async function networks(): Promise<Network[]> {
  const saved = (await getLocal('networks')) ?? [];
  const ids = new Set(saved.map(n => n.id));
  return [...PRESETS.filter(p => !ids.has(p.id)), ...saved];
}

export async function activeNetwork(): Promise<Network> {
  const [s, all] = await Promise.all([settings(), networks()]);
  return all.find(n => n.id === s.networkId) ?? all[0];
}
