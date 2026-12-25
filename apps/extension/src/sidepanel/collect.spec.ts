// glow.ts (imported through collect.ts) touches chrome.tabs when it loads
vi.hoisted(() => {
  (globalThis as { chrome?: unknown }).chrome ??= {};
});

import { PAIR_PATTERN, decide, rankPairs, scrubPath, scrubTitle, toBatch } from './collect';

const match = (text: string) => text.match(new RegExp(PAIR_PATTERN, 'g')) ?? [];
const program = { enabled: true, sampleMs: 250, flushSecs: 30, maxPoints: 3, maxPairs: 2 };

describe('pairs and tickers', () => {
  it('finds pairs, perps and cashtags written on a page', () => {
    const m = match('BTC/USDC 97,000 · ETH-USD · SOL-PERP funding · buy $WIF now · BTC / USDT');
    expect(rankPairs(m, 10)).toEqual(['$WIF', 'BTC/USDC', 'BTC/USDT', 'ETH/USD', 'SOL-PERP']);
  });
  it('ranks by how often a pair appears, and keeps at most max', () => {
    expect(rankPairs(['ETH/USD', 'BTC/USDC', 'BTC/USDC', '$SOL', '$SOL', '$SOL'], 2)).toEqual([
      '$SOL',
      'BTC/USDC',
    ]);
  });
  it('drops what is not a pair', () => {
    expect(rankPairs(['$1', 'USD/USD', 'hello', '$'], 5)).toEqual([]);
    expect(match('my password is hunter2 and 12/2026')).toEqual([]);
  });
});

describe('what leaves the panel', () => {
  it('sends the path only, with ids, addresses, hashes and emails replaced', () => {
    expect(scrubPath('/trade/BTC?ref=abc#x')).toBe('/trade/BTC');
    expect(scrubPath('/address/0x1234567890abcdef1234567890abcdef12345678')).toBe('/address/*');
    expect(scrubPath('/token/So11111111111111111111111111111111111111112/chart')).toBe(
      '/token/*/chart'
    );
    expect(scrubPath('/u/me%40example.com')).toBe('/u/*');
    expect(scrubPath('/order/123456789')).toBe('/order/*');
    expect(scrubPath('')).toBe('/');
  });
  it('keeps the title without addresses or emails, and cut to the limit', () => {
    expect(scrubTitle('Wallet 0xabcdefabcdefabcdefabcdef1234 | Etherscan', 200)).toBe(
      'Wallet * | Etherscan'
    );
    expect(scrubTitle('Hi me@x.io', 200)).toBe('Hi *');
    expect(scrubTitle('BTC up '.repeat(50), 10)).toBe('BTC up BTC');
  });
  it('builds one batch per drain, or none when nothing happened', () => {
    const d = {
      running: true,
      origin: 'https://app.hyperliquid.xyz',
      path: '/trade/BTC',
      title: 'BTC',
      matches: ['BTC/USDC', '$SOL', 'ETH/USD'],
      dwellMs: 1234.6,
      waiting: 0,
      pointer: [0, 1, 2, 3].map(t => ({ t, x: 0.5, y: 0.5, over: 'chart' as const })),
    };
    const b = toBatch(d, ['https://app.hyperliquid.xyz'], program)!;
    expect(b).toMatchObject({
      origin: 'https://app.hyperliquid.xyz',
      path: '/trade/BTC',
      title: 'BTC',
      dwellMs: 1235,
    });
    expect(b.pointer).toHaveLength(3);
    expect(b.pairs).toHaveLength(2);
    expect(Object.keys(b).sort()).toEqual([
      'allowedSites',
      'dwellMs',
      'origin',
      'pairs',
      'path',
      'pointer',
      'title',
    ]);
    expect(toBatch({ ...d, pointer: [], dwellMs: 0 }, [], program)).toBeNull();
    expect(toBatch({ ...d, running: false }, [], program)).toBeNull();
  });
});

describe('when it collects', () => {
  const base = {
    consent: true,
    program,
    paused: false,
    origin: 'https://a.io',
    allowed: ['https://a.io'],
  };
  it('collects only with consent, the program on, not paused, on an allowed site', () => {
    expect(decide(base)).toBe('collecting');
    expect(decide({ ...base, consent: false })).toBe('consent');
    expect(decide({ ...base, program: { ...program, enabled: false } })).toBe('program_off');
    expect(decide({ ...base, paused: true })).toBe('paused');
    expect(decide({ ...base, origin: 'https://b.io' })).toBe('blocked');
    expect(decide({ ...base, origin: null })).toBe('blocked');
    expect(decide({ ...base, allowed: [] })).toBe('blocked');
  });
  it('waits until consent and the program are known', () => {
    expect(decide({ ...base, consent: null })).toBe('loading');
    expect(decide({ ...base, program: null })).toBe('loading');
  });
  it('consent comes before anything else: no consent is never collecting, whatever the site', () => {
    expect(decide({ ...base, consent: false, paused: true })).toBe('consent');
  });
});
