// window.cadre.dm (Cadre repo docs/API.md "DMs and channels"): keys stay in the background,
// connected sites only, the first open from an origin asks once (per origin, revocable).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { fromHex } from '@shared/cadre/core/bytes';

const v = JSON.parse(
  readFileSync(
    resolve(__dirname, '../../../shared/cadre/__tests__/fixtures/vectors/dm-crypto.json'),
    'utf8'
  )
);
const alice = v.accounts.find((a: any) => a.name === 'alice');
const bob = v.accounts.find((a: any) => a.name === 'bob');
const carol = v.accounts.find((a: any) => a.name === 'carol');
let me = alice;
const popups: string[] = [];

vi.mock('../popup-window', () => ({
  openCadrePopup: async (path: string) => (popups.push(path), popups.length),
}));
vi.mock('../keyring', () => ({
  isUnlocked: async () => true,
  seedFor: async (address: string) => {
    const a = v.accounts.find((x: any) => x.account === address);
    if (!a) throw new Error('account not in this wallet');
    return fromHex(a.seed);
  },
  selectedAccount: async () => ({ id: 'd:0', address: me.account }),
  lockCaches: vi.fn(),
}));
vi.mock('../wallet', () => ({
  bridgeConfig: async () => ({ decimals: 6 }),
  chainParams: async () => ({ blockMs: 60_000 }),
  ctx: async () => ({}),
  prepareChainTx: async () => ({}),
  recordActivity: async () => {},
  sendChainTx: async () => 'x',
  signChainTx: async () => ({}),
}));

function storageArea() {
  let data: Record<string, unknown> = {};
  return {
    async get(k?: string | string[] | null) {
      if (k == null) return { ...data };
      const keys = Array.isArray(k) ? k : [k];
      return Object.fromEntries(keys.filter(x => x in data).map(x => [x, data[x]]));
    },
    async set(x: Record<string, unknown>) {
      data = { ...data, ...x };
    },
    async remove(k: string | string[]) {
      for (const x of Array.isArray(k) ? k : [k]) delete data[x];
    },
  };
}

beforeEach(() => {
  popups.length = 0;
  me = alice;
  (globalThis as any).chrome = {
    runtime: { id: 'ext', getURL: (p: string) => `chrome-extension://ext/${p}` },
    storage: { local: storageArea(), session: storageArea(), onChanged: { addListener: () => {} } },
    windows: { remove: async () => {}, onRemoved: { addListener: () => {} } },
    tabs: { query: async () => [], sendMessage: () => Promise.resolve() },
  };
});

const D = await import('../dapp');
const { setLocal, getLocal } = await import('../store');

async function connect(origin: string, account = me.account) {
  await setLocal({
    permissions: {
      ...((await getLocal('permissions')) ?? {}),
      [origin]: { origin, account, grantedAt: 1, lastUsed: 1, solana: false, cadre: true },
    },
  });
}

/** Runs a request and answers its approval popup (if one opens) with `approve`. */
async function answer<T>(p: Promise<T>, approve: boolean) {
  const r = p.then(
    x => ({ ok: true as const, x }),
    e => ({ ok: false as const, e })
  );
  await vi.waitFor(() => expect(D.pendingCount()).toBe(1));
  const [req] = D.listApprovals();
  expect(req.kind).toBe('cadre-dm-open');
  D.resolveApproval(req.id, approve);
  return r;
}

const SITE = 'https://cadre.test';

describe('window.cadre.dm', () => {
  it('refuses a site that is not connected', async () => {
    await expect(D.handleDapp(SITE, 'cadre:dm.encKey', {})).rejects.toThrow(/not connected/);
  });

  it('encKey is the vector enc_key, derived from the seed', async () => {
    await connect(SITE);
    expect(await D.handleDapp(SITE, 'cadre:dm.encKey', {})).toEqual({ enc_key: alice.enc_key });
  });

  it('seal needs no prompt; open asks once per origin, and again after revoke', async () => {
    await connect(SITE);
    const { body_hex } = (await D.handleDapp(SITE, 'cadre:dm.seal', {
      to: bob.account,
      to_enc_key: bob.enc_key,
      text: 'hello bob',
    })) as any;
    expect(popups.length).toBe(0);
    // the sender opens its own self copy, after one approval
    const first = await answer(
      D.handleDapp(SITE, 'cadre:dm.open', { from: alice.account, to: bob.account, body_hex }),
      true
    );
    expect(first).toEqual({ ok: true, x: { text: 'hello bob' } });
    expect(
      await D.handleDapp(SITE, 'cadre:dm.open', { from: alice.account, to: bob.account, body_hex })
    ).toEqual({ text: 'hello bob' });
    expect(popups.length).toBe(1);
    // another origin is asked separately
    await connect('https://other.test');
    const denied = await answer(
      D.handleDapp('https://other.test', 'cadre:dm.open', {
        from: alice.account,
        to: bob.account,
        body_hex,
      }),
      false
    );
    expect(denied.ok).toBe(false);
    await D.revokeDmOpen(SITE);
    const again = await answer(
      D.handleDapp(SITE, 'cadre:dm.open', { from: alice.account, to: bob.account, body_hex }),
      true
    );
    expect(again.ok).toBe(true);
    // the recipient opens envelope 0
    me = bob;
    await connect(SITE, bob.account);
    const asBob = await answer(
      D.handleDapp(SITE, 'cadre:dm.open', { from: alice.account, to: bob.account, body_hex }),
      true
    );
    expect(asBob).toEqual({ ok: true, x: { text: 'hello bob' } });
  });

  it('open refuses a message this account is not part of, and the vector body for carol', async () => {
    me = carol;
    await connect(SITE, carol.account);
    const r = await answer(
      D.handleDapp(SITE, 'cadre:dm.open', {
        from: alice.account,
        to: bob.account,
        body_hex: v.sealed_dm.body_hex,
      }),
      true
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(String(r.e.message)).toMatch(/neither the sender nor the recipient/);
  });

  it('channel keys, seal and open; re-sharing a key needs the open permission', async () => {
    const c = v.sealed_channel;
    await connect(SITE);
    const { envelopes } = (await D.handleDapp(SITE, 'cadre:dm.channelKeys', {
      channel: c.channel_id,
      epoch: 1,
      members: [
        { account: alice.account, enc_key: alice.enc_key },
        { account: carol.account, enc_key: carol.enc_key },
      ],
    })) as any;
    expect(envelopes).toHaveLength(2);
    expect(popups.length).toBe(0);
    const mine = envelopes.find((e: any) => e.member === alice.account).envelope_hex;
    const { body_hex } = (await D.handleDapp(SITE, 'cadre:dm.channelSeal', {
      channel: c.channel_id,
      epoch: 1,
      envelope_hex: mine,
      text: 'desk opens at nine',
    })) as any;
    const opened = await answer(
      D.handleDapp(SITE, 'cadre:dm.channelOpen', {
        channel: c.channel_id,
        epoch: 1,
        envelope_hex: mine,
        from: alice.account,
        body_hex,
      }),
      true
    );
    expect(opened).toEqual({ ok: true, x: { text: 'desk opens at nine' } });
    // re-share to bob with the existing key (permission now granted, no new prompt)
    const re = (await D.handleDapp(SITE, 'cadre:dm.channelKeys', {
      channel: c.channel_id,
      epoch: 1,
      members: [{ account: bob.account, enc_key: bob.enc_key }],
      envelope_hex: mine,
    })) as any;
    expect(re.envelopes[0].member).toBe(bob.account);
    expect(popups.length).toBe(1);
    // the published vector envelope for alice opens the published channel message
    const vec = await D.handleDapp(SITE, 'cadre:dm.channelOpen', {
      channel: c.channel_id,
      epoch: 1,
      envelope_hex: c.envelopes[0].envelope_hex,
      from: c.message.from,
      body_hex: c.message.body_hex,
    });
    expect(vec).toEqual({ text: c.message.plaintext });
    // a body for another epoch is refused
    await expect(
      D.handleDapp(SITE, 'cadre:dm.channelOpen', {
        channel: c.channel_id,
        epoch: 2,
        envelope_hex: c.envelopes[0].envelope_hex,
        from: c.message.from,
        body_hex: c.message.body_hex,
      })
    ).rejects.toThrow(/another key epoch/);
  });
});
