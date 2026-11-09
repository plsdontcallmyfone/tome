// Cadre wallet state in chrome.storage.local under "cadre:*" keys (public data
// only: networks, selection, permissions, activity, pending bridge transfers,
// caches) plus the encrypted imported keys. the wallet's sign out clears
// chrome.storage.local, which removes all of it. Unlocked seeds are never stored:
// keyring.ts derives them on demand from the wallet's vault.
import { DEFAULT_NETWORK_ID, type Network, PRESETS } from '@shared/cadre/networks';
import type { SignedConfig } from '@shared/cadre/remote-config/verify';
import type { ActivityItem, PendingTransfer, Permission, Settings } from '@shared/cadre/types';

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

interface RewardCacheEntry {
  network: string;
  scannedTo: number;
  scannedFrom: number;
  blocks: {
    height: number;
    hash: string;
    fees: string;
    subsidy?: string;
    reward?: string;
    jobBlock: boolean;
  }[];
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
  pending?: PendingTransfer[];
  rewardCache?: Record<string, RewardCacheEntry>;
  chainNonces?: Record<string, { nonce: number; at: number }>;
  /** AI gateway API keys this wallet created, by "<network>:<address>" (ids only, never the key) */
  aiKeys?: Record<string, { keyId: string; createdAt: number; label?: string }[]>;
  /** bridge Config account (base64) + mint decimals for the balance view, by network key */
  bridgeCache?: Record<string, { at: number; data: string; decimals: number }>;
  /** last good signed wallet config (remote-config.ts; data only, re-verified on every read) */
  remoteConfig?: { doc: SignedConfig; hash: string; fetchedFrom: string; fetchedAt: number };
  /** highest config seq ever accepted: an older or equal one is a rollback */
  remoteConfigSeq?: number;
  /** last fetch round: when, and why each source was not used */
  remoteConfigStatus?: RemoteConfigStatus;
}

export interface RemoteConfigStatus {
  at: number;
  result: 'applied' | 'unchanged' | 'none';
  from?: string;
  errors: { url: string; reason: string }[];
  ignored?: string[];
}

const PREFIX = 'cadre:';

// Builds before 2026-10-22 kept this state under the project's earlier code name. On the
// first start of a newer build it moves to PREFIX once (permissions and activity rename
// their chain field), so an upgraded wallet keeps its accounts, sites and history.
const LEGACY_PREFIX = 'pearl:';
const LEGACY_CHAIN = 'pearl';
const LEGACY_POPUP_CACHE = 'pearl-ui:balances';

async function migrateLegacyStorage(): Promise<void> {
  const all = await chrome.storage.local.get(null);
  const legacy = Object.keys(all).filter(k => k.startsWith(LEGACY_PREFIX));
  if (!legacy.length && !(LEGACY_POPUP_CACHE in all)) return;
  const out: Record<string, unknown> = {};
  for (const k of legacy) {
    const key = PREFIX + k.slice(LEGACY_PREFIX.length);
    if (key in all) continue;
    let v = all[k];
    if (key === PREFIX + 'permissions' && v && typeof v === 'object') {
      v = Object.fromEntries(
        Object.entries(v as Record<string, Record<string, unknown>>).map(([origin, p]) => {
          const { [LEGACY_CHAIN]: flag, ...rest } = p;
          return [origin, { ...rest, cadre: Boolean(rest.cadre ?? flag) }];
        })
      );
    }
    if (key === PREFIX + 'activity' && Array.isArray(v)) {
      v = v.map(a => (a && a.chain === LEGACY_CHAIN ? { ...a, chain: 'cadre' } : a));
    }
    out[key] = v;
  }
  if (Object.keys(out).length) await chrome.storage.local.set(out);
  await chrome.storage.local.remove([...legacy, LEGACY_POPUP_CACHE]);
}

/** Every read and write waits for the one-time move above. */
const migrated = migrateLegacyStorage().catch(() => {});

export async function getLocal<K extends keyof LocalState>(k: K): Promise<LocalState[K]> {
  await migrated;
  const key = PREFIX + k;
  const r = await chrome.storage.local.get(key);
  return r[key] as LocalState[K];
}

export async function setLocal(patch: Partial<LocalState>) {
  await migrated;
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
