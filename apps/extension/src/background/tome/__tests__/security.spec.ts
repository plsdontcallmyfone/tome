// Security checks (wallet findings W-n from the fork's security pass), background side:
// approval spam cap, the EVM provider (connect, typed data, refusals), top-frame-only site
// channel, account events only to the top frame, the auto-lock and its settings migration.
import { hexToBytes, recoverTypedDataAddress } from 'viem';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { b64, utf8 } from '@shared/tome/core/bytes';

const ME = 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk';
// the well-known test key of "test test ... junk" account 0 (never holds funds)
const EVM = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const EVM_KEY = hexToBytes('0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80');
const popups: string[] = [];
let locked = false;

// approvals are announced to the side panel (no popup windows); `popups` counts those announcements
vi.mock('../panel-notify', () => ({
  announceApproval: async (id: string) => void popups.push(`/approve/${id}`),
  announceResolved: () => {},
}));
vi.mock('../keyring', () => ({
  isUnlocked: async () => !locked,
  seedFor: async () => new Uint8Array(32).fill(1),
  evmKeyFor: async (a: string) => {
    if (a.toLowerCase() !== EVM.toLowerCase()) throw new Error('not in wallet');
    return EVM_KEY;
  },
  selectedAccount: async () => ({ id: 'd:0', address: ME, evmAddress: EVM }),
  lockCaches: vi.fn(),
}));
vi.mock('../wallet', () => ({
  ctx: async () => ({}),
  recordActivity: async () => {},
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
const { handleWalletMessage } = await import('../router');
const { initAutoLock } = await import('../autolock');
const { settings, setLocal } = await import('../store');
const K = await import('../keyring');

async function connect(origin: string) {
  const { getLocal } = await import('../store');
  await setLocal({
    permissions: {
      ...((await getLocal('permissions')) ?? {}),
      [origin]: { origin, account: ME, grantedAt: 1, lastUsed: 1, solana: true, evm: true },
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

// Hyperliquid approveAgent, as tome's API issues it (@tome/hl userSignedTypedData)
const approveAgent = {
  domain: {
    name: 'HyperliquidSignTransaction',
    version: '1',
    chainId: 421614,
    verifyingContract: '0x0000000000000000000000000000000000000000',
  },
  types: {
    EIP712Domain: [
      { name: 'name', type: 'string' },
      { name: 'version', type: 'string' },
      { name: 'chainId', type: 'uint256' },
      { name: 'verifyingContract', type: 'address' },
    ],
    'HyperliquidTransaction:ApproveAgent': [
      { name: 'hyperliquidChain', type: 'string' },
      { name: 'agentAddress', type: 'address' },
      { name: 'agentName', type: 'string' },
      { name: 'nonce', type: 'uint64' },
    ],
  },
  primaryType: 'HyperliquidTransaction:ApproveAgent',
  message: {
    hyperliquidChain: 'Testnet',
    agentAddress: '0x1111111111111111111111111111111111111111',
    agentName: 'tome valid_until 1767225600000',
    nonce: 1762700000000,
  },
};

describe('EVM provider (window.ethereum)', () => {
  it('eth_requestAccounts asks once, then eth_accounts answers without a window', async () => {
    expect(await D.handleDapp('https://hl.test', 'eth_accounts', [])).toEqual([]);
    const p = D.handleDapp('https://hl.test', 'eth_requestAccounts', []);
    await vi.waitFor(() => expect(popups.length).toBe(1));
    expect(D.listApprovals()[0]).toMatchObject({ kind: 'connect', chains: ['evm'] });
    D.resolveApproval(D.listApprovals()[0].id, true);
    expect(await p).toEqual([EVM]);
    expect(await D.handleDapp('https://hl.test', 'eth_accounts', [])).toEqual([EVM]);
    expect(await D.handleDapp('https://hl.test', 'eth_chainId', [])).toBe('0x66eee');
  });
  it('signs Hyperliquid approveAgent after the approval, decoded in plain words', async () => {
    await connect('https://hl.test');
    const p = D.handleDapp('https://hl.test', 'eth_signTypedData_v4', [
      EVM,
      JSON.stringify(approveAgent),
    ]);
    await vi.waitFor(() => expect(D.listApprovals()).toHaveLength(1));
    const req = D.listApprovals()[0];
    expect(req.kind).toBe('evm-typed-data');
    expect(JSON.stringify(req.summary)).toMatch(
      /Lets tome trade for this account\. It cannot withdraw\. Valid until/
    );
    D.resolveApproval(req.id, true);
    const sig = (await p) as `0x${string}`;
    const { EIP712Domain: _d, ...types } = approveAgent.types;
    const who = await recoverTypedDataAddress({
      ...(approveAgent as any),
      types,
      signature: sig,
    });
    expect(who).toBe(EVM);
  });
  it('refuses another address, unconnected sites and transactions, before any window', async () => {
    await connect('https://hl.test');
    await expect(
      D.handleDapp('https://hl.test', 'personal_sign', ['0x68656c6c6f', '0x' + '22'.repeat(20)])
    ).rejects.toThrow(/not the connected account/);
    await expect(
      D.handleDapp('https://nope.test', 'eth_signTypedData_v4', [EVM, approveAgent])
    ).rejects.toThrow(/not connected/);
    await expect(D.handleDapp('https://hl.test', 'eth_sendTransaction', [{}])).rejects.toThrow(
      /only signs messages/
    );
    expect(popups.length).toBe(0);
  });
});

describe('W-6 dApp channel and events are top-frame only', () => {
  const call = (frameId: number) =>
    new Promise<any>(resolve =>
      handleWalletMessage(
        { channel: 'tome:dapp', method: 'accounts' },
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
      settings: { networkId: 'testnet', autoLockMinutes: 0, theme: 'system' } as any,
    });
    expect((await settings()).autoLockMinutes).toBe(15);
    await setLocal({
      settings: { networkId: 'testnet', autoLockMinutes: 0, autoLockV: 1, theme: 'system' },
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
      settings: { networkId: 'testnet', autoLockMinutes: 0, autoLockV: 1, theme: 'system' },
    });
    await chrome.storage.session.set({ encryptionKey: 'k' });
    initAutoLock();
    idleListeners[0]('idle');
    idleListeners[0]('locked');
    await new Promise(r => setTimeout(r, 20));
    expect((await chrome.storage.session.get('encryptionKey')).encryptionKey).toBe('k');
    await setLocal({
      settings: { networkId: 'testnet', autoLockMinutes: 15, autoLockV: 1, theme: 'system' },
    });
    idleListeners[0]('active');
    await new Promise(r => setTimeout(r, 20));
    expect((await chrome.storage.session.get('encryptionKey')).encryptionKey).toBe('k');
  });
});
