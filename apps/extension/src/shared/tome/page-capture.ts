// The companion's capture in the page (docs/INCENTIVES.md). Runs inside a page the user allowed tome to see,
// through chrome.scripting, only while the side panel is open, signed in, the user's "Teach tome" consent is in
// force and collection is not paused. The function must be self-contained: no imports, no outer variables.
//
// What it keeps, in memory in the extension's isolated world, until the panel drains it:
//   pointer samples: at most one per `sampleMs`, the position as a share of the viewport (0..1, 3 decimals),
//     the time since the batch began, and the kind of thing under the pointer (price, chart, order_form,
//     button, link, text, other), decided here and never sent as text
//   page research (read at drain time): the path, the title, the trading pairs or tickers written on the page
//     (pattern matches only), and how long the page was visible
// What it never reads: keystrokes, the value of any field, password or private fields, cookies, storage. The
// page's text is matched against the pair pattern here and only the matches leave this function.
//   start: install the listeners (again: nothing happens)
//   drain: return what was kept and start a new batch
//   stop:  remove the listeners and forget what was kept
//   peek:  whether capture is running, and how many samples wait (the checks use it)
// A capture nobody drained for `staleMs` (the panel went away without stopping it) stops itself.
export type CaptureMode = 'start' | 'drain' | 'stop' | 'peek';
export type OverKind = 'price' | 'chart' | 'order_form' | 'button' | 'link' | 'text' | 'other';
export interface CapturePoint {
  t: number;
  x: number;
  y: number;
  over: OverKind;
}
export interface CaptureOpts {
  sampleMs: number;
  maxPoints: number;
  staleMs: number;
  /** a RegExp source with the g flag implied: pairs and tickers, matched in the page */
  pairPattern: string;
  /** the most pattern matches handed back per drain */
  maxMatches: number;
}
export interface CaptureDrain {
  running: boolean;
  origin: string;
  path: string;
  title: string;
  matches: string[];
  dwellMs: number;
  pointer: CapturePoint[];
  waiting: number;
}

export function pageCapture(mode: CaptureMode, opts: CaptureOpts): CaptureDrain {
  interface State {
    points: CapturePoint[];
    t0: number;
    last: number;
    drained: number;
    dwell: number;
    since: number | null;
    move(e: MouseEvent): void;
    vis(): void;
  }
  const w = window as unknown as { __tomeCapture?: State | null };
  const now = () => Date.now();
  const empty = (running: boolean, waiting = 0): CaptureDrain => ({
    running,
    origin: location.origin,
    path: location.pathname,
    title: '',
    matches: [],
    dwellMs: 0,
    pointer: [],
    waiting,
  });
  const halt = () => {
    const s = w.__tomeCapture;
    if (!s) return;
    window.removeEventListener('mousemove', s.move, true);
    document.removeEventListener('visibilitychange', s.vis, true);
    w.__tomeCapture = null;
  };

  // the kind of thing under the pointer; reads tags, roles and class names, never a field's value
  const kindOf = (start: Element | null): OverKind => {
    const hintOf = (n: Element) =>
      [
        n.id,
        typeof (n as HTMLElement).className === 'string' ? (n as HTMLElement).className : '',
        n.getAttribute('aria-label') ?? '',
        n.getAttribute('data-testid') ?? '',
        n.getAttribute('role') ?? '',
      ]
        .join(' ')
        .toLowerCase();
    const ORDER = /order|ticket|trade-?form|place|buy|sell|swap|long|short|leverage/;
    const CHART = /chart|tradingview|candle|kline|price-?graph/;
    const PRICE = /^[$€£]?\s?\d{1,3}(,\d{3})*(\.\d+)?\s?%?$|^[$€£]?\s?\d+(\.\d+)?\s?%?$/;
    if (!start) return 'other';
    const tag = start.tagName.toLowerCase();
    const field = tag === 'input' || tag === 'textarea' || tag === 'select';
    if (field) {
      const type = ((start as HTMLInputElement).type || '').toLowerCase();
      if (type === 'password' || type === 'hidden') return 'other';
    }
    let up: Element | null = start;
    for (let i = 0; up && i < 8; i++, up = up.parentElement) {
      const t = up.tagName.toLowerCase();
      const hint = hintOf(up);
      if (t === 'canvas' || CHART.test(hint)) return 'chart';
      if (t === 'svg' && up.getBoundingClientRect().width >= 200) return 'chart';
      if (t === 'form' || ORDER.test(hint)) return 'order_form';
    }
    if (field) return 'other';
    if (tag === 'button' || start.getAttribute('role') === 'button') return 'button';
    if (start.closest('a[href]')) return 'link';
    // the element's own text only (not its children), matched and dropped
    let own = '';
    start.childNodes.forEach(c => {
      if (c.nodeType === 3) own += c.textContent ?? '';
    });
    own = own.trim();
    if (own && own.length <= 24 && PRICE.test(own)) return 'price';
    return own ? 'text' : 'other';
  };

  if (mode === 'peek') return empty(Boolean(w.__tomeCapture), w.__tomeCapture?.points.length ?? 0);
  if (mode === 'stop') {
    halt();
    return empty(false);
  }
  if (mode === 'start') {
    if (w.__tomeCapture) return empty(true, w.__tomeCapture.points.length);
    const visible = () => document.visibilityState === 'visible';
    const s: State = {
      points: [],
      t0: now(),
      last: 0,
      drained: now(),
      dwell: 0,
      since: visible() ? now() : null,
      move: () => {},
      vis: () => {},
    };
    s.move = (e: MouseEvent) => {
      const at = now();
      if (at - s.drained > opts.staleMs) return halt();
      if (at - s.last < opts.sampleMs || s.points.length >= opts.maxPoints) return;
      s.last = at;
      const r3 = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000;
      s.points.push({
        t: at - s.t0,
        x: r3(e.clientX / Math.max(1, innerWidth)),
        y: r3(e.clientY / Math.max(1, innerHeight)),
        over: kindOf(document.elementFromPoint(e.clientX, e.clientY)),
      });
    };
    s.vis = () => {
      if (visible()) s.since = s.since ?? now();
      else if (s.since !== null) {
        s.dwell += now() - s.since;
        s.since = null;
      }
    };
    window.addEventListener('mousemove', s.move, { capture: true, passive: true });
    document.addEventListener('visibilitychange', s.vis, true);
    w.__tomeCapture = s;
    return empty(true);
  }

  // drain
  const s = w.__tomeCapture;
  if (!s) return empty(false);
  const at = now();
  const dwellMs = s.dwell + (s.since !== null ? at - s.since : 0);
  const pointer = s.points;
  s.points = [];
  s.t0 = at;
  s.dwell = 0;
  s.since = document.visibilityState === 'visible' ? at : null;
  s.drained = at;

  // pairs and tickers: the title, the address path and the page's visible text nodes (never fields)
  const re = new RegExp(opts.pairPattern, 'g');
  const matches: string[] = [];
  const take = (text: string) => {
    re.lastIndex = 0;
    for (let m = re.exec(text); m && matches.length < opts.maxMatches; m = re.exec(text))
      matches.push(m[0]);
  };
  take(document.title);
  let path = location.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    // a malformed escape: match the raw path
  }
  // segments apart, so /trade/BTC is not read as the pair TRADE/BTC; BTC-USDC or BTC_USDC still counts
  take(path.toUpperCase().replace(/_/g, '-').replace(/\//g, ' '));
  const SKIP = /^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA|INPUT|SELECT|OPTION|TEMPLATE|IFRAME)$/;
  const walker = document.createTreeWalker(document.body ?? document.documentElement, 4, {
    acceptNode: n => {
      const p = n.parentElement;
      if (!p || SKIP.test(p.tagName) || p.closest('[contenteditable=""],[contenteditable="true"]'))
        return 2;
      return 1;
    },
  });
  let budget = 300_000;
  for (
    let n = walker.nextNode();
    n && budget > 0 && matches.length < opts.maxMatches;
    n = walker.nextNode()
  ) {
    const t = n.textContent ?? '';
    budget -= t.length;
    take(t);
  }
  return {
    running: true,
    origin: location.origin,
    path: location.pathname,
    title: document.title,
    matches,
    dwellMs,
    pointer,
    waiting: 0,
  };
}
