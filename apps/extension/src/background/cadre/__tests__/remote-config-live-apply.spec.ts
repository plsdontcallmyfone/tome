// Live apply in the popup: the background writes an accepted config to this storage key, and
// useRemoteConfig re-reads on that change. Keeps the key in step with store.ts.
import { describe, expect, it } from 'vitest';

import {
  REMOTE_CONFIG_STORAGE_KEY,
  remoteConfigChanged,
} from '@shared/cadre/remote-config/effective';

describe('useRemoteConfig storage trigger', () => {
  it('matches the key the background store writes', async () => {
    const written: Record<string, unknown> = {};
    (globalThis as any).chrome = {
      storage: {
        local: {
          get: async () => ({}),
          set: async (v: Record<string, unknown>) => Object.assign(written, v),
          remove: async () => {},
        },
      },
    };
    const { setLocal } = await import('../store');
    await setLocal({ remoteConfigSeq: 1, remoteConfig: undefined });
    expect(Object.keys(written)).toContain(REMOTE_CONFIG_STORAGE_KEY);
  });
  it('fires on the config key in local storage only', () => {
    expect(remoteConfigChanged({ [REMOTE_CONFIG_STORAGE_KEY]: {} }, 'local')).toBe(true);
    expect(remoteConfigChanged({ [REMOTE_CONFIG_STORAGE_KEY]: {} }, 'session')).toBe(false);
    expect(remoteConfigChanged({ 'cadre:activity': {} }, 'local')).toBe(false);
  });
});
