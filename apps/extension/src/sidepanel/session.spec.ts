import { API_BASE, looksLikeKey, signInWithKey, tokenRejected, webBaseFor } from './session';

const store: Record<string, unknown> = {};
beforeEach(() => {
  for (const k of Object.keys(store)) delete store[k];
  vi.stubGlobal('chrome', {
    storage: { local: { set: async (v: Record<string, unknown>) => void Object.assign(store, v) } },
  });
});
afterEach(() => vi.unstubAllGlobals());

const KEY = 'tome_' + 'a'.repeat(43);
const reply = (status: number, body: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status }));

describe('session', () => {
  it('takes the API address from the build', () => {
    expect(API_BASE).toBe('http://127.0.0.1:12201');
  });

  it('finds the web app that goes with an API', () => {
    expect(webBaseFor('http://127.0.0.1:12201')).toBe('http://127.0.0.1:12200');
    expect(webBaseFor('https://api.example.com')).toBe('https://example.com');
    expect(webBaseFor('http://127.0.0.1:12227')).toBe('http://127.0.0.1:12227');
  });

  it('knows what an access key looks like', () => {
    expect(looksLikeKey(KEY)).toBe(true);
    expect(looksLikeKey('tome_short')).toBe(false);
    expect(looksLikeKey('sk_' + 'a'.repeat(43))).toBe(false);
  });

  it('refuses a key of the wrong shape without asking the API', async () => {
    const f = reply(200, {});
    vi.stubGlobal('fetch', f);
    await expect(signInWithKey('http://api', 'hunter2')).rejects.toThrow('starts with tome_');
    expect(f).not.toHaveBeenCalled();
  });

  it('checks a key with the API and stores it', async () => {
    const f = reply(200, { user: { id: 'u1', username: 'ada' } });
    vi.stubGlobal('fetch', f);
    expect(await signInWithKey('http://api', ` ${KEY} `)).toEqual({ token: KEY, who: 'ada' });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://api/api/me');
    expect(init.headers).toEqual({ authorization: `Bearer ${KEY}` });
    expect(store['tome:session']).toEqual({ token: KEY, who: 'ada' });
  });

  it('says so when the API refuses the key, and stores nothing', async () => {
    vi.stubGlobal('fetch', reply(401, { error: 'unauthorized' }));
    await expect(signInWithKey('http://api', KEY)).rejects.toThrow('not valid');
    expect(store['tome:session']).toBeUndefined();
  });

  it('only a 401 counts as a rejected token', async () => {
    vi.stubGlobal('fetch', reply(401, {}));
    expect(await tokenRejected('http://api', KEY)).toBe(true);
    vi.stubGlobal('fetch', reply(500, {}));
    expect(await tokenRejected('http://api', KEY)).toBe(false);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('offline');
      })
    );
    expect(await tokenRejected('http://api', KEY)).toBe(false);
  });
});
