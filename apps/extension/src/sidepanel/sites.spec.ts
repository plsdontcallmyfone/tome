import {
  blockedReason,
  ensureAllowed,
  grants,
  mayListTabs,
  resetPanelGrants,
  revokeSeeTabs,
  revokeSite,
  seeTabsGrant,
  tidyHostAccess,
} from './sites';

describe('blockedReason', () => {
  it('allows ordinary web pages', () => {
    expect(blockedReason('https://example.com/a?b=1')).toBeNull();
    expect(blockedReason('http://127.0.0.1:12224/')).toBeNull();
  });

  it('refuses when there is no page or no real address', () => {
    expect(blockedReason(undefined)).toBe('no page is open');
    expect(blockedReason('not a url')).toBe('this is not a web page');
  });

  it('refuses browser, file and extension pages', () => {
    for (const u of ['chrome://extensions', 'file:///etc/hosts', 'chrome-extension://abc/x.html'])
      expect(blockedReason(u)).toMatch(/only works on web pages/);
  });

  it('refuses the Chrome Web Store', () => {
    expect(blockedReason('https://chromewebstore.google.com/detail/x')).toMatch(/Web Store/);
    expect(blockedReason('https://chrome.google.com/webstore/detail/x')).toMatch(/Web Store/);
    expect(blockedReason('https://chrome.google.com/other')).toBeNull();
  });
});

// ---- Chrome host access and the open-tabs ask ----

const store: Record<string, unknown> = {};
let granted: Set<string>;
let events: string[];
let chromeSays: boolean;
const ui = (answer: string) => ({
  note: () => {},
  ask: vi.fn(async () => {
    events.push('ask');
    return answer;
  }),
});

beforeEach(() => {
  for (const k of Object.keys(store)) delete store[k];
  granted = new Set();
  events = [];
  chromeSays = true;
  resetPanelGrants();
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        set: async (v: Record<string, unknown>) => void Object.assign(store, v),
        get: async (k: string) => ({ [k]: store[k] }),
        remove: async (k: string) => void delete store[k],
      },
    },
    permissions: {
      contains: async ({ origins }: { origins: string[] }) => origins.every(o => granted.has(o)),
      request: vi.fn(async ({ origins }: { origins: string[] }) => {
        events.push('request ' + origins.join());
        if (chromeSays) origins.forEach(o => granted.add(o));
        return chromeSays;
      }),
      remove: vi.fn(async ({ origins }: { origins: string[] }) => {
        events.push('remove ' + origins.join());
        origins.forEach(o => granted.delete(o));
        return true;
      }),
      getAll: async () => ({ origins: [...granted], permissions: [] }),
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('site access', () => {
  it('asks Chrome for the one origin right after the user says yes, and remembers "always"', async () => {
    await expect(ensureAllowed('https://example.com/a', ui('always'))).resolves.toBe(
      'https://example.com'
    );
    expect(events).toEqual(['ask', 'request https://example.com/*']);
    expect((await grants()).map(g => g.origin)).toEqual(['https://example.com']);
    // second time: no ask, no request
    events = [];
    const u = ui('always');
    await ensureAllowed('https://example.com/b', u);
    expect(u.ask).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it('a "no" asks Chrome for nothing', async () => {
    await expect(ensureAllowed('https://example.com/', ui('deny'))).rejects.toThrow(
      /did not allow/
    );
    expect(events).toEqual(['ask']);
    expect(await grants()).toEqual([]);
  });

  it('a refused Chrome prompt stores nothing', async () => {
    chromeSays = false;
    await expect(ensureAllowed('https://example.com/', ui('always'))).rejects.toThrow(
      /Chrome did not give tome access/
    );
    expect(await grants()).toEqual([]);
  });

  it('asks again when Chrome access was taken away outside tome', async () => {
    await ensureAllowed('https://example.com/', ui('always'));
    granted.clear();
    events = [];
    await ensureAllowed('https://example.com/', ui('once'));
    expect(events).toEqual(['ask', 'request https://example.com/*']);
    expect(await grants()).toEqual([]); // "for now" is not stored
  });

  it('removing a site gives Chrome access back', async () => {
    await ensureAllowed('https://example.com/', ui('always'));
    await revokeSite('https://example.com');
    expect(granted.size).toBe(0);
    expect(await grants()).toEqual([]);
  });

  it('a new panel gives back access no "always" site holds', async () => {
    await ensureAllowed('https://keep.test/', ui('always'));
    await ensureAllowed('https://once.test/', ui('once'));
    granted.add('*://*/*'); // never touched: not a single origin
    resetPanelGrants(); // the panel that said "for now" is gone
    await tidyHostAccess();
    expect([...granted].sort()).toEqual(['*://*/*', 'https://keep.test/*']);
  });
});

describe('open tabs', () => {
  it('asks once and stores "always"; removable', async () => {
    const u = ui('always');
    expect(await mayListTabs(u)).toBe(true);
    expect(await mayListTabs(u)).toBe(true);
    expect(u.ask).toHaveBeenCalledTimes(1);
    expect(await seeTabsGrant()).not.toBeNull();
    await revokeSeeTabs();
    expect(await seeTabsGrant()).toBeNull();
  });

  it('"only this tab" is remembered for the panel and not stored', async () => {
    const u = ui('deny');
    expect(await mayListTabs(u)).toBe(false);
    expect(await mayListTabs(u)).toBe(false);
    expect(u.ask).toHaveBeenCalledTimes(1);
    expect(await seeTabsGrant()).toBeNull();
  });

  it('"allow for now" lasts for the panel only', async () => {
    const u = ui('once');
    expect(await mayListTabs(u)).toBe(true);
    expect(await mayListTabs(u)).toBe(true);
    expect(u.ask).toHaveBeenCalledTimes(1);
    expect(await seeTabsGrant()).toBeNull();
  });
});
