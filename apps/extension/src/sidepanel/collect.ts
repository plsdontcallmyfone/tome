// The companion's collection for the incentives program (docs/INCENTIVES.md, apps/extension/CLAUDE.md).
//
// It runs only when every one of these holds: the panel is open and signed in, the user's "Teach tome"
// consent is in force (GET /api/consent), the program's capture switch is on (GET /api/incentives), the user
// has not paused it here (chrome.storage.local `tome:collect-paused`), and the tab tome sees is on a site the
// user allowed (sites.ts allowedOrigins: "always" sites and this panel's "Allow for now" ones, with Chrome's
// access). Then the page script (shared/tome/page-capture.ts) keeps pointer samples, and every flush the panel
// drains it and sends one batch to POST /api/contributions. Leaving the site, pausing, signing out, the
// consent going away or the panel closing stops it, and whatever was kept unsent is dropped.
import { useCallback, useEffect, useRef, useState } from 'react';

import { api } from '@tome/ui-chat';

import { type CaptureDrain, type CaptureOpts, pageCapture } from '@shared/tome/page-capture';

import { setCaptureTab } from './glow';
import { API_BASE } from './session';
import { allowedOrigins } from './sites';

export const PAUSE_KEY = 'tome:collect-paused';

/** Pairs like BTC/USDC, ETH-USD, SOL-PERP, and cashtags like $SOL. Matched in the page, cleaned here. */
export const PAIR_PATTERN =
  '\\$[A-Z][A-Z0-9]{1,9}\\b|\\b[A-Z][A-Z0-9]{1,9}\\s?[/-]\\s?(?:USDT|USDC|USD|PERP|BTC|ETH|SOL|EUR)\\b';

/** The most frequent pairs first, in one spelling (BASE/QUOTE, BASE-PERP, $TICKER), at most `max`. */
export function rankPairs(matches: string[], max: number): string[] {
  const n = new Map<string, number>();
  for (const raw of matches) {
    const m = raw.replace(/\s+/g, '').toUpperCase();
    let p: string | null = null;
    if (/^\$[A-Z][A-Z0-9]{1,9}$/.test(m)) p = m;
    else {
      const x = /^([A-Z][A-Z0-9]{1,9})[/-](USDT|USDC|USD|PERP|BTC|ETH|SOL|EUR)$/.exec(m);
      if (x && x[1] !== x[2]) p = x[2] === 'PERP' ? `${x[1]}-PERP` : `${x[1]}/${x[2]}`;
    }
    if (p) n.set(p, (n.get(p) ?? 0) + 1);
  }
  return [...n.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, Math.max(0, max))
    .map(([p]) => p);
}

// a path segment that is an id, an address, a hash or an email is replaced: it can point at a person
const ID_SEGMENT =
  /^(0x[0-9a-f]{16,}|[0-9a-f]{24,}|[1-9A-HJ-NP-Za-km-z]{32,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d{6,}|.*@.*)$/i;

/** The path only (never a query or fragment), with id-like segments replaced by `*`. */
export function scrubPath(path: string): string {
  const p = (path || '/').split(/[?#]/)[0];
  const out = p
    .split('/')
    .map(seg => {
      let s = seg;
      try {
        s = decodeURIComponent(seg);
      } catch {
        /* keep it as it is */
      }
      return ID_SEGMENT.test(s) ? '*' : seg.replace(/\s/g, '');
    })
    .join('/');
  return (out.startsWith('/') ? out : `/${out}`).slice(0, 512);
}

/** The title without anything that looks like an address, a hash or an email, cut to `max`. */
export function scrubTitle(title: string, max: number): string {
  return (title || '')
    .replace(/\S+@\S+/g, '*')
    .replace(/0x[0-9a-fA-F]{16,}/g, '*')
    .replace(/\b[0-9a-fA-F]{24,}\b/g, '*')
    .replace(/\b[1-9A-HJ-NP-Za-km-z]{32,}\b/g, '*')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, Math.max(0, max));
}

export interface Program {
  enabled: boolean;
  sampleMs: number;
  flushSecs: number;
  maxPoints: number;
  maxPairs: number;
}

export interface Batch {
  origin: string;
  allowedSites: string[];
  path: string;
  title: string;
  pairs: string[];
  dwellMs: number;
  pointer: CaptureDrain['pointer'];
}

/** The batch sent for one drain, or null when there is nothing in it. */
export function toBatch(
  d: CaptureDrain,
  allowedSites: string[],
  p: Program,
  maxTitle = 200
): Batch | null {
  if (!d.running || (d.pointer.length === 0 && d.dwellMs <= 0)) return null;
  return {
    origin: d.origin,
    allowedSites,
    path: scrubPath(d.path),
    title: scrubTitle(d.title, maxTitle),
    pairs: rankPairs(d.matches, p.maxPairs),
    dwellMs: Math.max(0, Math.min(3_600_000, Math.round(d.dwellMs))),
    pointer: d.pointer.slice(0, p.maxPoints),
  };
}

export type CollectState =
  | { kind: 'loading' }
  | { kind: 'consent' } // Teach tome is not on: nothing is collected
  | { kind: 'program_off' } // the admin switched capture off for everyone
  | { kind: 'paused' } // the user paused it here
  | { kind: 'blocked'; host: string | null } // the tab tome sees is not on a site the user allowed
  | { kind: 'collecting'; host: string; samples: number; batches: number; beat: number };

export function decide(x: {
  consent: boolean | null;
  program: Program | null;
  paused: boolean;
  origin: string | null;
  allowed: string[];
}): 'loading' | 'consent' | 'program_off' | 'paused' | 'blocked' | 'collecting' {
  if (x.consent === null || x.program === null) return 'loading';
  if (!x.consent) return 'consent';
  if (!x.program.enabled) return 'program_off';
  if (x.paused) return 'paused';
  if (!x.origin || !x.allowed.includes(x.origin)) return 'blocked';
  return 'collecting';
}

const optsFor = (p: Program): CaptureOpts => ({
  sampleMs: p.sampleMs,
  maxPoints: p.maxPoints,
  staleMs: Math.max(60_000, p.flushSecs * 3000),
  pairPattern: PAIR_PATTERN,
  maxMatches: 400,
});

async function inTab(
  tabId: number,
  mode: 'start' | 'drain' | 'stop',
  p: Program
): Promise<CaptureDrain | null> {
  try {
    const [r] = await chrome.scripting.executeScript({
      target: { tabId },
      func: pageCapture,
      args: [mode, optsFor(p)],
    });
    return r?.result ?? null;
  } catch {
    return null; // the tab closed, navigated to a page no extension may run in, or access was taken away
  }
}

export async function readPaused(): Promise<boolean> {
  try {
    return (await chrome.storage.local.get(PAUSE_KEY))[PAUSE_KEY] === true;
  } catch {
    return false;
  }
}
export async function setPaused(on: boolean) {
  if (on) await chrome.storage.local.set({ [PAUSE_KEY]: true });
  else await chrome.storage.local.remove(PAUSE_KEY);
}

/** What an unreadable program state counts as: off. */
const OFF: Program = { enabled: false, sampleMs: 1000, flushSecs: 30, maxPoints: 0, maxPairs: 0 };

export interface SeenSite {
  id: number;
  origin: string | null;
  host: string;
}

/**
 * The panel's collection: decides the state, runs the page script in the tab it may run in, and sends a
 * batch every flush. `on` is false while signed out.
 */
export function useCollect(on: boolean, tab: SeenSite | null) {
  const [consent, setConsent] = useState<boolean | null>(null);
  const [program, setProgram] = useState<Program | null>(null);
  const [paused, setPausedState] = useState(false);
  const [allowed, setAllowed] = useState<string[]>([]);
  const [count, setCount] = useState({ samples: 0, batches: 0, beat: 0 });
  const running = useRef<{ tabId: number; origin: string } | null>(null);

  const refresh = useCallback(async () => {
    if (!on) return;
    const [c, p, pa, al] = await Promise.all([
      api<{ consent: { active: boolean } | null }>('/api/consent')
        .then(r => Boolean(r.consent?.active))
        .catch(() => null),
      fetch(`${API_BASE}/api/incentives`)
        .then(r => (r.ok ? r.json() : null))
        .then(j => (j?.capture ? (j.capture as Program) : null))
        .catch(() => null),
      readPaused(),
      allowedOrigins(),
    ]);
    // a failed read keeps nothing running: unknown is treated as no
    setConsent(c ?? false);
    setProgram(p ?? OFF);
    setPausedState(pa);
    setAllowed(al);
  }, [on]);

  // read on start, when the panel is shown again, when sites or the pause change, and every few minutes
  useEffect(() => {
    if (!on) {
      setConsent(null);
      setProgram(null);
      return;
    }
    void refresh();
    const seen = () => document.visibilityState === 'visible' && void refresh();
    const changed = (ch: Record<string, unknown>, area: string) => {
      if (area === 'local' && (PAUSE_KEY in ch || 'tome:agent-sites' in ch)) void refresh();
    };
    document.addEventListener('visibilitychange', seen);
    chrome.storage?.onChanged?.addListener(changed);
    const t = setInterval(() => void refresh(), 180_000);
    return () => {
      document.removeEventListener('visibilitychange', seen);
      chrome.storage?.onChanged?.removeListener(changed);
      clearInterval(t);
    };
  }, [on, refresh]);
  // a site just allowed in the chat (Allow for now has no storage event): read the list when the tab changes
  useEffect(() => {
    if (on) void allowedOrigins().then(setAllowed);
  }, [on, tab?.id, tab?.origin]);

  const kind = on
    ? decide({ consent, program, paused, origin: tab?.origin ?? null, allowed })
    : 'loading';
  const target =
    kind === 'collecting' && tab?.origin ? { tabId: tab.id, origin: tab.origin } : null;

  const send = useCallback(
    async (d: CaptureDrain | null) => {
      if (!d || !program) return;
      const sites = await allowedOrigins();
      // the site may have been removed since the drain began: then nothing is sent
      if (!sites.includes(d.origin)) return;
      const b = toBatch(d, sites, program);
      if (!b) return;
      try {
        await api('/api/contributions', { body: b });
        setCount(c => ({
          samples: c.samples + b.pointer.length,
          batches: c.batches + 1,
          beat: c.beat,
        }));
      } catch (e) {
        const status = (e as { status?: number }).status;
        // consent withdrawn or the program paused: stop at once and read the state again
        if (status === 409 || status === 403) void refresh();
      }
    },
    [program, refresh]
  );

  // start in the target tab, stop (and send what was kept) in the one left behind
  const key = target ? `${target.tabId} ${target.origin}` : '';
  useEffect(() => {
    // signed out, program is null: anything running is still stopped
    const p = program ?? OFF;
    let live = true;
    const prev = running.current;
    void (async () => {
      if (prev && (!target || prev.tabId !== target.tabId || prev.origin !== target.origin)) {
        running.current = null;
        setCaptureTab(null);
        // leaving a site for another allowed one sends its last batch; pausing or losing consent does not
        if (target && kind === 'collecting') await send(await inTab(prev.tabId, 'drain', p));
        await inTab(prev.tabId, 'stop', p);
      }
      if (live && target && program && !running.current) {
        const r = await inTab(target.tabId, 'start', p);
        if (r?.running) {
          running.current = target;
          setCaptureTab(target.tabId);
        }
      }
    })();
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, program?.enabled]);

  // every flush: drain and send; a page reload loses the script, so start it again
  useEffect(() => {
    if (!target || !program) return;
    const every = Math.max(5, program.flushSecs) * 1000;
    // a quick look for the panel's pulse: samples kept in the page right now (nothing is sent by this)
    const look = setInterval(async () => {
      const r = running.current;
      if (!r) return;
      const [x] = await chrome.scripting
        .executeScript({
          target: { tabId: r.tabId },
          func: pageCapture,
          args: ['peek', optsFor(program)],
        })
        .catch(() => [null]);
      const p = x?.result;
      if (p && !p.running) await inTab(r.tabId, 'start', program);
      else if (p && p.waiting > 0) setCount(c => ({ ...c, beat: p.waiting }));
    }, 1500);
    const flush = setInterval(async () => {
      const r = running.current;
      if (!r) return;
      await send(await inTab(r.tabId, 'drain', program));
      setCount(c => ({ ...c, beat: 0 }));
    }, every);
    return () => {
      clearInterval(look);
      clearInterval(flush);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, program, send]);

  const pause = useCallback(async (on: boolean) => {
    setPausedState(on);
    await setPaused(on);
  }, []);

  let state: CollectState;
  if (kind === 'collecting' && tab)
    state = {
      kind: 'collecting',
      host: tab.host,
      samples: count.samples,
      batches: count.batches,
      beat: count.beat,
    };
  else if (kind === 'blocked') state = { kind: 'blocked', host: tab?.host ?? null };
  else state = { kind } as CollectState;
  // whether tome may see the tab's site at all (the panel's Sees dot is grey when not)
  const siteAllowed = Boolean(tab?.origin && allowed.includes(tab.origin));
  return { state, pause, siteAllowed };
}
