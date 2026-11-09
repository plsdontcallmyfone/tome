// The one-time move of wallet state from the earlier key prefix (builds before 2026-10-22):
// an upgraded wallet keeps its networks, selection, sites and history, with the chain field
// renamed, and the old keys are gone.
import { beforeEach, describe, expect, it, vi } from 'vitest';

function storageArea(initial: Record<string, unknown> = {}) {
  let data: Record<string, unknown> = { ...initial };
  return {
    async get(k?: string | string[] | null) {
      if (k == null) return { ...data };
      const keys = Array.isArray(k) ? k : [k];
      return Object.fromEntries(keys.filter(x => x in data).map(x => [x, data[x]]));
    },
    async set(v: Record<string, unknown>) {
      data = { ...data, ...v };
    },
    async remove(k: string | string[]) {
      for (const x of Array.isArray(k) ? k : [k]) delete data[x];
    },
    dump: () => ({ ...data }),
  };
}

const LEGACY = 'pearl:'; // the earlier storage prefix this migration moves from

describe('legacy storage migration', () => {
  beforeEach(() => vi.resetModules());

  it('moves every key, renames the chain field, removes the old keys', async () => {
    const local = storageArea({
      [`${LEGACY}selected`]: 'd:0',
      [`${LEGACY}names`]: { 'd:0': 'Main' },
      [`${LEGACY}permissions`]: {
        'https://cadre.example': {
          origin: 'https://cadre.example',
          solana: true,
          [LEGACY.slice(0, -1)]: true,
          account: 'A',
          grantedAt: 1,
          lastUsed: 2,
        },
      },
      [`${LEGACY}activity`]: [
        {
          id: '1',
          chain: LEGACY.slice(0, -1),
          kind: 'send',
          title: 't',
          ref: 'r',
          status: 'final',
          at: 1,
        },
        { id: '2', chain: 'solana', kind: 'send', title: 't', ref: 'r', status: 'final', at: 2 },
      ],
      'persist:root': { untouched: true },
    });
    (globalThis as any).chrome = { storage: { local, session: storageArea() } };
    const S = await import('../store');

    expect(await S.getLocal('selected')).toBe('d:0');
    expect(await S.getLocal('names')).toEqual({ 'd:0': 'Main' });
    const perm = (await S.getLocal('permissions'))!['https://cadre.example'] as any;
    expect(perm.cadre).toBe(true);
    expect(perm.solana).toBe(true);
    expect(Object.keys(perm)).not.toContain(LEGACY.slice(0, -1));
    const act = (await S.getLocal('activity'))!;
    expect(act.map(a => a.chain)).toEqual(['cadre', 'solana']);
    const keys = Object.keys(local.dump());
    expect(keys.some(k => k.startsWith(LEGACY))).toBe(false);
    expect(keys).toContain('persist:root');
  });

  it('keeps state already under the new prefix', async () => {
    const local = storageArea({ [`${LEGACY}selected`]: 'd:0', 'cadre:selected': 'd:1' });
    (globalThis as any).chrome = { storage: { local, session: storageArea() } };
    const S = await import('../store');
    expect(await S.getLocal('selected')).toBe('d:1');
  });
});
