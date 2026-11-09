// Signed remote config in the service worker (docs/REMOTE-CONFIG.md): sources tried in order,
// the last good config cached, rollback refused across fetches, fallback to the bundled
// defaults, live apply in approvals, and the build's fund-moving values untouched.
import { ed25519 } from '@noble/curves/ed25519';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { b64, fromB58, utf8 } from '@shared/cadre/core/bytes';
import { PRESETS } from '@shared/cadre/networks';
import {
  BUILT_IN_MAX_PENDING_PER_ORIGIN,
  BUNDLED_CONFIG,
} from '@shared/cadre/remote-config/schema';
import { type UnsignedConfig, signingBytes } from '@shared/cadre/remote-config/verify';
import { cadreOriginsOf } from '@shared/cadre/summary';

const ME = 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk';
const popups: string[] = [];

vi.mock('../popup-window', () => ({
  openCadrePopup: async (path: string) => (popups.push(path), popups.length),
}));
vi.mock('../keyring', () => ({
  isUnlocked: async () => true,
  seedFor: async () => new Uint8Array(32).fill(1),
  selectedAccount: async () => ({ id: 'd:0', address: ME }),
  lockCaches: vi.fn(),
}));
vi.mock('../wallet', () => ({
  bridgeConfig: async () => ({ decimals: 6 }),
  ctx: async () => ({
    chain: { chainInfo: async () => ({ chain_id: 1, height: 1 }) },
  }),
  chainParams: async () => ({}),
  contractSummaryContext: async () => undefined,
  prepareChainTx: async (account: string, body: any) => ({
    chainId: 1,
    from: fromB58(account),
    nonce: 0n,
    fee: 1000n,
    body,
  }),
  recordActivity: async () => {},
  sendChainTx: async () => 'x',
  signChainTx: async () => ({ bytes: new Uint8Array(1), hash: new Uint8Array(32) }),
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

const seed = new Uint8Array(32).fill(3);
const seed2 = new Uint8Array(32).fill(4);
const KEYS = [
  { id: 't1', publicKeyHex: Buffer.from(ed25519.getPublicKey(seed)).toString('hex') },
  { id: 't2', publicKeyHex: Buffer.from(ed25519.getPublicKey(seed2)).toString('hex') },
];
const T0 = 2_000_000_000;
let now = T0;

function signed(
  seq: number,
  payload: unknown,
  over: Partial<UnsignedConfig> = {},
  s = seed,
  id = 't1'
) {
  const d: UnsignedConfig = {
    schema: 1,
    seq,
    not_before: T0 - 60,
    expires: T0 + 3600,
    payload,
    ...over,
  };
  return {
    ...d,
    signature: {
      key_id: id,
      ed25519: Buffer.from(ed25519.sign(signingBytes(d), s)).toString('base64'),
    },
  };
}

/** url -> what it serves (a document, an HTTP status, or a network failure) */
let served: Record<string, unknown>;
const fetched: string[] = [];
const fakeFetch = (async (url: string) => {
  fetched.push(url);
  const v = served[url];
  if (v === undefined || v === 'down') throw new TypeError('fetch failed');
  if (typeof v === 'number') return new Response('nope', { status: v });
  return new Response(typeof v === 'string' ? v : JSON.stringify(v), { status: 200 });
}) as typeof fetch;

const A = 'https://a.example/v1/wallet/config';
const B = 'https://b.example/wallet-config.json';

beforeEach(() => {
  popups.length = 0;
  fetched.length = 0;
  served = {};
  now = T0;
  (globalThis as any).chrome = {
    runtime: { id: 'ext', getURL: (p: string) => `chrome-extension://ext/${p}` },
    storage: { local: storageArea(), session: storageArea(), onChanged: { addListener: () => {} } },
    windows: { remove: async () => {}, onRemoved: { addListener: () => {} } },
    tabs: { query: async () => [], sendMessage: async () => {} },
  };
  R.setRemoteConfigDeps({ fetch: fakeFetch, now: () => now, urls: [A, B], keys: KEYS });
});

const R = await import('../remote-config');
const D = await import('../dapp');
const S = await import('../store');

async function connect(origin: string) {
  await S.setLocal({
    permissions: {
      ...((await S.getLocal('permissions')) ?? {}),
      [origin]: { origin, account: ME, grantedAt: 1, lastUsed: 1, solana: true, cadre: true },
    },
  });
}

describe('fetch, cache and fallback', () => {
  it('uses the bundled defaults when nothing valid exists', async () => {
    served = { [A]: 'down', [B]: 404 };
    const st = await R.refreshRemoteConfig();
    expect(st.result).toBe('none');
    expect(st.errors.map(e => e.url)).toEqual([A, B]);
    expect(await R.effectiveConfig()).toBe(BUNDLED_CONFIG);
  });

  it('tries the URLs in order and takes the first valid one', async () => {
    served = { [A]: 'down', [B]: signed(1, { flags: { swapBuy: false } }) };
    const st = await R.refreshRemoteConfig();
    expect(st).toMatchObject({ result: 'applied', from: B });
    expect(fetched).toEqual([A, B]);
    const c = await R.effectiveConfig();
    expect(c).toMatchObject({ source: 'remote', seq: 1, fetchedFrom: B });
    expect(c.flags.swapBuy).toBe(false);
  });

  it('skips a source serving a refused document and uses the next', async () => {
    served = { [A]: { ...signed(2, {}), seq: 3 }, [B]: signed(2, { flags: { swapSell: false } }) };
    const st = await R.refreshRemoteConfig();
    expect(st.errors[0].reason).toMatch(/refused \(bad-signature\)/);
    expect((await R.effectiveConfig()).flags.swapSell).toBe(false);
  });

  it('refuses unsigned, garbage and oversized bodies', async () => {
    const { signature: _s, ...unsigned } = signed(1, {});
    served = { [A]: unsigned, [B]: 'x'.repeat(70 * 1024) };
    const st = await R.refreshRemoteConfig();
    expect(st.errors.map(e => e.reason)).toEqual([
      expect.stringMatching(/refused \(unsigned\)/),
      expect.stringMatching(/larger than/),
    ]);
    expect(await R.effectiveConfig()).toBe(BUNDLED_CONFIG);
  });

  it('keeps the cached config when every source is down, then falls back once it expires', async () => {
    served = { [A]: signed(1, { flags: { swapBuy: false } }) };
    await R.refreshRemoteConfig();
    served = {};
    expect((await R.refreshRemoteConfig()).result).toBe('none');
    expect((await R.effectiveConfig()).flags.swapBuy).toBe(false);
    now = T0 + 3600;
    expect(await R.effectiveConfig()).toBe(BUNDLED_CONFIG);
  });

  it('a config not yet valid is not applied', async () => {
    served = { [A]: signed(1, {}, { not_before: T0 + 10 }) };
    const st = await R.refreshRemoteConfig();
    expect(st.errors[0].reason).toMatch(/not-yet-valid/);
    expect(await R.effectiveConfig()).toBe(BUNDLED_CONFIG);
  });

  it('accepts the rotation key', async () => {
    served = { [A]: signed(1, { flags: { swapBuy: false } }, {}, seed2, 't2') };
    expect((await R.refreshRemoteConfig()).result).toBe('applied');
  });
});

describe('rollback', () => {
  it('refuses an older or equal seq after a newer one, even when validly signed', async () => {
    served = { [A]: signed(5, { flags: { swapBuy: false } }) };
    await R.refreshRemoteConfig();
    served = { [A]: signed(4, { flags: { swapBuy: true } }), [B]: signed(5, { notices: [] }) };
    const st = await R.refreshRemoteConfig();
    expect(st.result).toBe('none');
    expect(st.errors.map(e => e.reason)).toEqual([
      expect.stringMatching(/refused \(rollback\)/),
      expect.stringMatching(/refused \(rollback\)/),
    ]);
    expect((await R.effectiveConfig()).flags.swapBuy).toBe(false);
  });

  it('the same document served again is unchanged, not an error', async () => {
    const d = signed(5, {});
    served = { [A]: d };
    await R.refreshRemoteConfig();
    expect(await R.refreshRemoteConfig()).toMatchObject({ result: 'unchanged', errors: [] });
  });

  it('the accepted seq outlives the cached config (an expired seq 5 still blocks seq 4)', async () => {
    served = { [A]: signed(5, {}) };
    await R.refreshRemoteConfig();
    await S.setLocal({ remoteConfig: undefined });
    served = { [A]: signed(4, { flags: { swapBuy: false } }) };
    expect((await R.refreshRemoteConfig()).errors[0].reason).toMatch(/rollback/);
  });

  it('a tampered cache is not applied', async () => {
    served = { [A]: signed(1, { flags: { swapBuy: false } }) };
    await R.refreshRemoteConfig();
    const c = (await S.getLocal('remoteConfig'))!;
    R.setRemoteConfigDeps({ fetch: fakeFetch, now: () => now, urls: [A, B], keys: KEYS });
    await S.setLocal({
      remoteConfig: { ...c, hash: 'x', doc: { ...c.doc, payload: { flags: { swapSell: false } } } },
    });
    expect(await R.effectiveConfig()).toBe(BUNDLED_CONFIG);
  });
});

describe('live apply in approvals (no reload)', () => {
  it('a lower approval cap applies to the next request at once', async () => {
    await connect('https://site.test');
    const msg = { message: b64(utf8('hello')) };
    served = { [A]: signed(1, { limits: { maxPendingApprovalsPerOrigin: 1 } }) };
    await R.refreshRemoteConfig();
    const first = D.handleDapp('https://site.test', 'solana:signMessage', msg).catch(e => e);
    await vi.waitFor(() => expect(D.pendingCount()).toBe(1));
    await expect(D.handleDapp('https://site.test', 'solana:signMessage', msg)).rejects.toThrow(
      /already has 1 requests waiting/
    );
    for (const r of D.listApprovals()) D.resolveApproval(r.id, false);
    await first;
    expect(BUILT_IN_MAX_PENDING_PER_ORIGIN).toBe(D.MAX_PENDING_PER_ORIGIN);
  });

  it('labels a listed Cadre site and adds the large transfer warning', async () => {
    const site = 'https://cadre.example';
    await connect(site);
    const to = 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk';
    const req = { transaction: { kind: 'Transfer', to, amount: '5000000000' } };
    const pendingBefore = D.handleDapp(site, 'cadre:signTransaction', req).catch(e => e);
    await vi.waitFor(() => expect(D.pendingCount()).toBe(1));
    const before = D.listApprovals()[0];
    expect(before.cadreSite).toBe(false);
    expect(before.summary!.warnings.join(' ')).not.toMatch(/Large transfer/);
    D.resolveApproval(before.id, false);
    await pendingBefore;

    served = {
      [A]: signed(1, {
        cadreSites: [site],
        limits: { largeCadreTransferWarn: '5000000000' },
      }),
    };
    await R.refreshRemoteConfig();
    const p = D.handleDapp(site, 'cadre:signTransaction', req).catch(e => e);
    await vi.waitFor(() => expect(D.pendingCount()).toBe(1));
    const after = D.listApprovals()[0];
    expect(after.cadreSite).toBe(true);
    expect(after.summary!.warnings[0]).toMatch(/Large transfer: this sends 5 CADRE/);
    D.resolveApproval(after.id, false);
    await p;
  });
});

describe('fund-moving values stay as built', () => {
  it('a signed config naming program ids, RPCs, the builder API or fee recipients is refused whole', async () => {
    served = {
      [A]: signed(1, {
        flags: { swapBuy: false },
        networks: {
          devnet: {
            cadreApiRead: 'https://read.example',
            programs: { bridge: '11111111111111111111111111111111' },
            chainRpc: 'https://evil.example',
          },
        },
      }),
      [B]: signed(1, { fee_recipient: '11111111111111111111111111111111' }),
    };
    const st = await R.refreshRemoteConfig();
    expect(st.errors.map(e => e.reason)).toEqual([
      expect.stringMatching(/forbidden-field.*programs/),
      expect.stringMatching(/forbidden-field.*fee_recipient/),
    ]);
    // nothing from it applies, not even the allowed parts
    expect(await R.effectiveConfig()).toBe(BUNDLED_CONFIG);
  });

  it('a valid config leaves every network, program id, RPC, builder API and the auth gate as built', async () => {
    const built = JSON.parse(JSON.stringify(await S.networks()));
    const builtOrigins = (await S.networks()).map(n => cadreOriginsOf(n));
    served = {
      [A]: signed(1, {
        networks: {
          devnet: {
            cadreApiRead: 'https://read.example',
            links: { miningGuide: 'https://guide.example' },
          },
        },
        cadreSites: ['https://lookalike.example'],
      }),
    };
    expect((await R.refreshRemoteConfig()).result).toBe('applied');
    expect(JSON.parse(JSON.stringify(await S.networks()))).toEqual(built);
    expect(JSON.parse(JSON.stringify(await S.networks()))).toEqual(
      JSON.parse(JSON.stringify(PRESETS))
    );
    expect((await S.networks()).map(n => cadreOriginsOf(n))).toEqual(builtOrigins);
    expect((await R.effectiveConfig()).networks.devnet.cadreApiRead).toBe('https://read.example');
  });

  it('a listed site gets no key-request rights (cadre-auth gate still refuses)', async () => {
    const site = 'https://listed.example';
    await connect(site);
    served = { [A]: signed(1, { cadreSites: [site] }) };
    await R.refreshRemoteConfig();
    const text = `cadre-auth-v1\nPOST\n/v1/keys\n${Date.now()}\n${'00'.repeat(32)}`;
    await expect(
      D.handleDapp(site, 'solana:signMessage', { message: b64(utf8(text)) })
    ).rejects.toThrow(/refused: listed.example asked for an AI gateway API key/);
    expect(popups.length).toBe(0);
  });
});
