// Security pass (Cadre repo docs/SECURITY-REVIEW.md, wallet findings W-n), background side:
// approval spam cap, cadre-auth key requests from foreign sites, top-frame-only dApp channel,
// account events only to the top frame, the auto-lock and its settings migration.
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { b64, utf8 } from '@shared/cadre/core/bytes';
import { sha256 } from '@shared/cadre/core/crypto';
import { LOCALNET } from '@shared/cadre/networks';

const ME = 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk';
const popups: string[] = [];
let locked = false;

vi.mock('../popup-window', () => ({
  openCadrePopup: async (path: string) => (popups.push(path), popups.length),
}));
vi.mock('../keyring', () => ({
  isUnlocked: async () => !locked,
  seedFor: async () => new Uint8Array(32).fill(1),
  selectedAccount: async () => ({ id: 'd:0', address: ME }),
  lockCaches: vi.fn(),
}));
vi.mock('../wallet', () => ({
  bridgeConfig: async () => ({ decimals: 6 }),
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
    async set(v: Record<string, unknown>) {
      data = { ...data, ...v };
    },
    async remove(k: string | string[]) {
      for (const x of Array.isArray(k) ? k : [k]) delete data[x];
    },
  };
}

const sentToTabs: { tabId: number; msg: any; opts: any }[] = [];
const idleListeners: ((s: string) => void)[] = [];
let detection = 0;
beforeEach(() => {
  popups.length = 0;
  sentToTabs.length = 0;
  idleListeners.length = 0;
  locked = false;
  (globalThis as any).chrome = {
    runtime: { id: 'ext', getURL: (p: string) => `chrome-extension://ext/${p}` },
    storage: {
      local: storageArea(),
      session: storageArea(),
      onChanged: { addListener: () => {} },
    },
    windows: { remove: async () => {}, onRemoved: { addListener: () => {} } },
    tabs: {
      query: async () => [{ id: 7, url: 'https://app.test/page' }],
      sendMessage: (tabId: number, msg: any, opts: any) => (
        sentToTabs.push({ tabId, msg, opts }), Promise.resolve()
      ),
    },
    idle: {
      onStateChanged: { addListener: (f: (s: string) => void) => idleListeners.push(f) },
      setDetectionInterval: (s: number) => {
        detection = s;
      },
    },
  };
});

const D = await import('../dapp');
const { handleCadreMessage } = await import('../router');
const { initAutoLock } = await import('../autolock');
const { settings, setLocal } = await import('../store');
const K = await import('../keyring');

async function connect(origin: string) {
  const { getLocal } = await import('../store');
  await setLocal({
    permissions: {
      ...((await getLocal('permissions')) ?? {}),
      [origin]: { origin, account: ME, grantedAt: 1, lastUsed: 1, solana: true, cadre: true },
    },
  });
}

describe('W-8 approval windows per origin are capped', () => {
  it(`refuses the ${D.MAX_PENDING_PER_ORIGIN + 1}th pending request from one site, not from another`, async () => {
    await connect('https://spam.test');
    await connect('https://other.test');
    const msg = { message: b64(utf8('hello')) };
    const pending = Array.from({ length: D.MAX_PENDING_PER_ORIGIN }, () =>
      D.handleDapp('https://spam.test', 'solana:signMessage', msg).catch(e => e)
    );
    await vi.waitFor(() => expect(D.pendingCount()).toBe(D.MAX_PENDING_PER_ORIGIN));
    await expect(D.handleDapp('https://spam.test', 'solana:signMessage', msg)).rejects.toThrow(
      /already has 3 requests waiting/
    );
    expect(popups.length).toBe(D.MAX_PENDING_PER_ORIGIN);
    const other = D.handleDapp('https://other.test', 'solana:signMessage', msg).catch(e => e);
    await vi.waitFor(() => expect(D.pendingCount()).toBe(D.MAX_PENDING_PER_ORIGIN + 1));
    for (const r of D.listApprovals()) D.resolveApproval(r.id, false);
    await Promise.all([...pending, other]);
    expect(D.pendingCount()).toBe(0);
  });
});

describe('W-2 a foreign site cannot get an AI gateway API key signed', () => {
  it('refuses POST /v1/keys from a site that is not the network Cadre site, before any popup', async () => {
    await connect('https://evil.test');
    const text = `cadre-auth-v1\nPOST\n/v1/keys\n${Date.now()}\n${Buffer.from(sha256(utf8('{}'))).toString('hex')}`;
    await expect(
      D.handleDapp('https://evil.test', 'solana:signMessage', { message: b64(utf8(text)) })
    ).rejects.toThrow(/refused: evil.test asked for an AI gateway API key/);
    expect(popups.length).toBe(0);
  });
  it('the localnet Cadre API origin may ask (the wallet network preset)', async () => {
    const origin = new URL(LOCALNET.cadreApi!).origin;
    await setLocal({
      settings: { networkId: 'localnet', autoLockMinutes: 15, autoLockV: 1, theme: 'system' },
    });
    await connect(origin);
    const text = `cadre-auth-v1\nPOST\n/v1/keys\n${Date.now()}\n${'0'.repeat(64)}`;
    const p = D.handleDapp(origin, 'solana:signMessage', { message: b64(utf8(text)) }).catch(
      e => e
    );
    await vi.waitFor(() => expect(popups.length).toBe(1));
    D.resolveApproval(D.listApprovals()[0].id, false);
    expect(String(await p)).toMatch(/user rejected/);
  });
});

describe('W-6 dApp channel and events are top-frame only', () => {
  const call = (frameId: number) =>
    new Promise<any>(resolve =>
      handleCadreMessage(
        { channel: 'cadre-wallet:dapp', method: 'accounts' },
        { id: 'ext', tab: { id: 7 } as any, frameId, origin: 'https://app.test' } as any,
        resolve
      )
    );
  it('refuses requests from an embedded frame', async () => {
    expect(await call(3)).toMatchObject({ ok: false, error: /top frame only/ });
    expect(await call(0)).toMatchObject({ ok: true });
  });
  it('account events go to frame 0 of a connected tab', async () => {
    await connect('https://app.test');
    await D.broadcast({ event: 'accountChanged' });
    expect(sentToTabs).toHaveLength(1);
    expect(sentToTabs[0].opts).toEqual({ frameId: 0 });
    expect(sentToTabs[0].msg.address).toBe(ME);
  });
});

describe('W-7 auto-lock', () => {
  it('settings saved before the auto-lock existed get the 15 minute default', async () => {
    await setLocal({
      settings: { networkId: 'devnet', autoLockMinutes: 0, theme: 'system' } as any,
    });
    expect((await settings()).autoLockMinutes).toBe(15);
    await setLocal({
      settings: { networkId: 'devnet', autoLockMinutes: 0, autoLockV: 1, theme: 'system' },
    });
    expect((await settings()).autoLockMinutes).toBe(0); // an explicit "never" stays
  });
  it('locks on idle and on screen lock, removing the session key and the seed caches', async () => {
    await chrome.storage.session.set({ encryptionKey: 'k' });
    initAutoLock();
    await vi.waitFor(() => expect(detection).toBe(900));
    idleListeners[0]('locked');
    await vi.waitFor(async () =>
      expect((await chrome.storage.session.get('encryptionKey')).encryptionKey).toBeUndefined()
    );
    expect(K.lockCaches).toHaveBeenCalled();
  });
  it('never locks with 0 minutes and ignores "active"', async () => {
    await setLocal({
      settings: { networkId: 'devnet', autoLockMinutes: 0, autoLockV: 1, theme: 'system' },
    });
    await chrome.storage.session.set({ encryptionKey: 'k' });
    initAutoLock();
    idleListeners[0]('idle');
    idleListeners[0]('locked');
    await new Promise(r => setTimeout(r, 20));
    expect((await chrome.storage.session.get('encryptionKey')).encryptionKey).toBe('k');
    await setLocal({
      settings: { networkId: 'devnet', autoLockMinutes: 15, autoLockV: 1, theme: 'system' },
    });
    idleListeners[0]('active');
    await new Promise(r => setTimeout(r, 20));
    expect((await chrome.storage.session.get('encryptionKey')).encryptionKey).toBe('k');
  });
});
