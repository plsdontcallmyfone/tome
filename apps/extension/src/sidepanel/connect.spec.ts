import { createHash } from 'node:crypto';

import {
  CONNECT_TTL_MS,
  challengeFor,
  claimConnect,
  connectExpired,
  connectUrl,
  newVerifier,
  startConnect,
} from './connect';

const store: Record<string, unknown> = {};
const area = {
  get: async (k: string) => ({ [k]: store[k] }),
  set: async (v: Record<string, unknown>) => void Object.assign(store, v),
  remove: async (k: string | string[]) => {
    for (const x of [k].flat()) delete store[x];
  },
};
beforeEach(() => {
  for (const k of Object.keys(store)) delete store[k];
  vi.stubGlobal('chrome', { storage: { session: area, local: area } });
});
afterEach(() => vi.unstubAllGlobals());

const reply = (status: number, body: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status }));

describe('connect', () => {
  it('makes a 32-byte base64url verifier, new each time', () => {
    const v = newVerifier();
    expect(v).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newVerifier()).not.toBe(v);
  });

  it('derives the challenge the way the API does: hex sha256 of the verifier text', async () => {
    const v = newVerifier();
    const c = await challengeFor(v);
    expect(c).toMatch(/^[0-9a-f]{64}$/);
    expect(c).toBe(createHash('sha256').update(v).digest('hex'));
  });

  it('builds the connect page address', () => {
    expect(connectUrl('http://127.0.0.1:12200/', 'ab')).toBe('http://127.0.0.1:12200/connect?c=ab');
  });

  it('expires after ten minutes', () => {
    const p = { verifier: 'v', challenge: 'c', code: 'ABC234', startedAt: 1000 };
    expect(connectExpired(p, 1000 + CONNECT_TTL_MS - 1)).toBe(false);
    expect(connectExpired(p, 1000 + CONNECT_TTL_MS)).toBe(true);
  });

  it('start sends only the challenge and remembers the verifier', async () => {
    const f = reply(200, { code: 'ABC234' });
    vi.stubGlobal('fetch', f);
    const p = await startConnect('http://api');
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://api/api/auth/connect/start');
    expect(JSON.parse(String(init.body))).toEqual({ challenge: await challengeFor(p.verifier) });
    expect(p.code).toBe('ABC234');
    expect(store['tome:connect']).toEqual(p);
  });

  it('start surfaces the API error', async () => {
    vi.stubGlobal('fetch', reply(429, { error: 'Too many connect attempts. Wait a few seconds.' }));
    await expect(startConnect('http://api')).rejects.toThrow('Too many connect attempts');
  });

  it('claim: 202 keeps waiting, 200 stores the session, 410 ends the request', async () => {
    const p = { verifier: 'v'.repeat(43), challenge: 'c', code: 'ABC234', startedAt: Date.now() };
    store['tome:connect'] = p;

    vi.stubGlobal('fetch', reply(202, { pending: true }));
    expect(await claimConnect('http://api', p)).toEqual({ status: 'pending' });
    expect(store['tome:connect']).toEqual(p);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('offline');
      })
    );
    expect(await claimConnect('http://api', p)).toEqual({ status: 'pending' });

    vi.stubGlobal('fetch', reply(200, { token: 'tome_abc', who: 'owner' }));
    expect(await claimConnect('http://api', p)).toEqual({
      status: 'ok',
      session: { token: 'tome_abc', who: 'owner' },
    });
    expect(store['tome:session']).toEqual({ token: 'tome_abc', who: 'owner' });
    expect(store['tome:connect']).toBeUndefined();

    store['tome:connect'] = p;
    vi.stubGlobal(
      'fetch',
      reply(410, { error: 'This connect request expired. Press Connect again.' })
    );
    expect(await claimConnect('http://api', p)).toEqual({
      status: 'gone',
      error: 'This connect request expired. Press Connect again.',
    });
    expect(store['tome:connect']).toBeUndefined();
  });
});
