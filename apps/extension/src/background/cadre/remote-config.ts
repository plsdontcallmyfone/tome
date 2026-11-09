// Signed remote wallet config in the service worker (docs/REMOTE-CONFIG.md): fetched at start
// and on an alarm, from the build's fixed URLs in order, verified against the build's keys,
// cached in chrome.storage.local, and re-verified on every read so an expired cache falls back
// to the bundled defaults. The popup re-reads it when the cache key changes (live apply).
import {
  CONFIG_URLS,
  TRUSTED_CONFIG_KEYS,
  type TrustedConfigKey,
} from '@shared/cadre/remote-config/keys';
import {
  BUNDLED_CONFIG,
  ConfigRefusal,
  type EffectiveConfig,
} from '@shared/cadre/remote-config/schema';
import { type Verified, verifyConfig } from '@shared/cadre/remote-config/verify';

import { type RemoteConfigStatus, getLocal, setLocal } from './store';

export const REMOTE_CONFIG_ALARM = 'cadre-remote-config';
/** Fetch period. The signed `expires` bounds how long a served config stays in force. */
export const REMOTE_CONFIG_FETCH_MINUTES = 60;
/** A wallet config is a few KB; anything far bigger is not one. */
const MAX_BYTES = 64 * 1024;
const FETCH_TIMEOUT_MS = 10_000;

export interface RemoteConfigDeps {
  fetch: typeof fetch;
  /** unix seconds */
  now(): number;
  urls: readonly string[];
  keys: readonly TrustedConfigKey[];
}

const defaults = (): RemoteConfigDeps => ({
  fetch: (...a) => fetch(...a),
  now: () => Math.floor(Date.now() / 1000),
  urls: CONFIG_URLS,
  keys: TRUSTED_CONFIG_KEYS,
});
let deps: RemoteConfigDeps = defaults();

/** Tests swap the network, the clock, the URLs and the trusted keys. */
export function setRemoteConfigDeps(d: Partial<RemoteConfigDeps> | null) {
  deps = d ? { ...defaults(), ...d } : defaults();
  memo = null;
}

let memo: { hash: string; v: Verified } | null = null;

/** The cached document if it still verifies now (signature, validity window), else null. */
async function cachedVerified(): Promise<{ v: Verified; from: string } | null> {
  const c = await getLocal('remoteConfig');
  if (!c) return null;
  try {
    // the cached seq is the accepted one: check everything except "newer than itself"
    const v =
      memo?.hash === c.hash
        ? memo.v
        : verifyConfig(c.doc, { keys: deps.keys, now: deps.now(), lastSeq: c.doc.seq - 1 });
    const n = deps.now();
    if (n < v.doc.not_before || n >= v.doc.expires) return null;
    memo = { hash: c.hash, v };
    return { v, from: c.fetchedFrom };
  } catch {
    return null;
  }
}

/** The config in force: the last good signed one while it is valid, else the bundled defaults. */
export async function effectiveConfig(): Promise<EffectiveConfig> {
  const c = await cachedVerified();
  if (!c) return BUNDLED_CONFIG;
  return {
    ...c.v.payload,
    source: 'remote',
    seq: c.v.doc.seq,
    expires: c.v.doc.expires,
    fetchedFrom: c.from,
  };
}

async function fetchJson(url: string): Promise<unknown> {
  const r = await deps.fetch(url, {
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
  const text = await r.text();
  if (text.length > MAX_BYTES) throw new Error('larger than a wallet config can be');
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('not JSON');
  }
}

let inflight: Promise<RemoteConfigStatus> | null = null;

/**
 * One fetch round: each URL in order until one serves a valid document newer than the accepted
 * seq (applied) or the same document again (unchanged). Failures are recorded, never thrown.
 */
export function refreshRemoteConfig(): Promise<RemoteConfigStatus> {
  inflight ??= (async (): Promise<RemoteConfigStatus> => {
    const errors: { url: string; reason: string }[] = [];
    const cached = await getLocal('remoteConfig');
    const lastSeq = Math.max((await getLocal('remoteConfigSeq')) ?? 0, cached?.doc.seq ?? 0);
    for (const url of deps.urls) {
      try {
        const raw = await fetchJson(url);
        let v: Verified;
        try {
          v = verifyConfig(raw, { keys: deps.keys, now: deps.now(), lastSeq });
        } catch (e) {
          // the document already in force, served again: nothing to do
          if (e instanceof ConfigRefusal && e.code === 'rollback' && cached) {
            const again = (() => {
              try {
                return verifyConfig(raw, {
                  keys: deps.keys,
                  now: deps.now(),
                  lastSeq: cached.doc.seq - 1,
                });
              } catch {
                return null;
              }
            })();
            if (again?.hash === cached.hash) {
              const status = { at: Date.now(), result: 'unchanged' as const, from: url, errors };
              await setLocal({ remoteConfigStatus: status });
              return status;
            }
          }
          throw e;
        }
        await setLocal({
          remoteConfig: { doc: v.doc, hash: v.hash, fetchedFrom: url, fetchedAt: Date.now() },
          remoteConfigSeq: v.doc.seq,
        });
        memo = { hash: v.hash, v };
        const status = {
          at: Date.now(),
          result: 'applied' as const,
          from: url,
          errors,
          ignored: v.ignored,
        };
        await setLocal({ remoteConfigStatus: status });
        return status;
      } catch (e) {
        const reason =
          e instanceof ConfigRefusal ? `refused (${e.code}): ${e.message}` : (e as Error).message;
        errors.push({ url, reason });
      }
    }
    const status = { at: Date.now(), result: 'none' as const, errors };
    await setLocal({ remoteConfigStatus: status });
    return status;
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}

export async function remoteConfigStatus() {
  return {
    config: await effectiveConfig(),
    status: (await getLocal('remoteConfigStatus')) ?? null,
  };
}

export function initRemoteConfig() {
  chrome.alarms?.onAlarm.addListener(a => {
    if (a.name === REMOTE_CONFIG_ALARM) void refreshRemoteConfig();
  });
  void chrome.alarms?.create(REMOTE_CONFIG_ALARM, {
    periodInMinutes: REMOTE_CONFIG_FETCH_MINUTES,
  });
  void refreshRemoteConfig();
}
