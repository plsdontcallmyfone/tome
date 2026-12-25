// Which tabs are glowing. The glow means "tome is on and watching this page": while the panel is open
// and signed in, the tab tome sees glows (glowWatch follows it from tab to tab). The background worker
// holds the same list over a port, so closing the panel turns the glow off (white blink, red, gone).
//
// The glow is a script in the page, so it needs Chrome's access to the site: it shows on sites the user
// allowed (or the tab tome was opened on, through activeTab) and nowhere else. On other pages the
// injection is refused and nothing happens.
import { GLOW_PORT, type GlowMode, pageGlow } from '@shared/tome/page-glow';

const lit = new Set<number>();
// the tab the companion's capture runs in (collect.ts); the worker stops it if the panel closes
let capturing: number | null = null;
let port: chrome.runtime.Port | null = null;

function tell() {
  try {
    if (!port) {
      port = chrome.runtime.connect({ name: GLOW_PORT });
      port.onDisconnect.addListener(() => {
        port = null;
        if (lit.size > 0 || capturing !== null) tell();
      });
    }
    port.postMessage({ tabs: [...lit], capture: capturing === null ? [] : [capturing] });
  } catch {
    port = null;
  }
}

async function run(tabId: number, mode: GlowMode) {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, func: pageGlow, args: [mode] });
  } catch {
    // a site the user has not allowed, or a page no extension may run in (browser pages, the web
    // store): no glow there
  }
}

/** Tell the worker which tab captures now (null: none), so closing the panel stops it there. */
export function setCaptureTab(tabId: number | null) {
  if (capturing === tabId) return;
  capturing = tabId;
  tell();
}

/** Mark a tab as watched: a white blink and two green pulses the first time, nothing if already watched. */
export async function glowOn(tabId: number) {
  const first = !lit.has(tabId);
  lit.add(tabId);
  if (first) tell();
  await run(tabId, first ? 'on' : 'steady');
}

const acted = new Set<number>();
/** tome reads or acts on this tab: one short green pulse, once per run and tab. */
export async function glowAct(tabId: number) {
  if (!lit.has(tabId)) {
    acted.add(tabId);
    return glowOn(tabId);
  }
  if (acted.has(tabId)) return run(tabId, 'steady');
  acted.add(tabId);
  await run(tabId, 'pulse');
}
/** The run ended: the next one pulses again. */
export function glowRunEnded() {
  acted.clear();
}

let moving: Promise<void> = Promise.resolve();
/**
 * The tab tome sees changed (or there is none: null). The tab left behind loses the glow quietly, the
 * new one blinks white then green. Calls are applied in order.
 */
export function glowWatch(tabId: number | null): Promise<void> {
  moving = moving.then(async () => {
    const left = [...lit].filter(t => t !== tabId);
    for (const t of left) lit.delete(t);
    if (left.length > 0) tell();
    await Promise.all(left.map(t => run(t, 'clear')));
    if (tabId !== null) await glowOn(tabId);
  });
  return moving;
}

/** The user signed out: every lit tab blinks white, turns red and fades. */
export async function glowOffAll() {
  const tabs = [...lit];
  if (tabs.length === 0) return;
  lit.clear();
  tell();
  await Promise.all(tabs.map(t => run(t, 'off')));
}

export const glowHide = (tabId: number) =>
  lit.has(tabId) ? run(tabId, 'hide') : Promise.resolve();
export const glowShow = (tabId: number) =>
  lit.has(tabId) ? run(tabId, 'show') : Promise.resolve();

// A lit tab that loads a new page loses the glow with the old document: put it back, without the blink.
chrome.tabs?.onUpdated?.addListener((id, info) => {
  if (info.status === 'complete' && lit.has(id)) void run(id, 'steady');
});
chrome.tabs?.onRemoved?.addListener(id => {
  if (lit.delete(id)) tell();
});
