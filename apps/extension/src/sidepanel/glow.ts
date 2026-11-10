// Which tabs are glowing. The panel lights a tab the first time tome touches it in a run and turns every
// lit tab off when the run ends. The background worker holds the same list over a port, so closing the
// panel mid-run also turns the glow off.
import { GLOW_PORT, type GlowMode, pageGlow } from '@shared/tome/page-glow';

const lit = new Set<number>();
let port: chrome.runtime.Port | null = null;

function tell() {
  try {
    if (!port) {
      port = chrome.runtime.connect({ name: GLOW_PORT });
      port.onDisconnect.addListener(() => {
        port = null;
        if (lit.size > 0) tell();
      });
    }
    port.postMessage({ tabs: [...lit] });
  } catch {
    port = null;
  }
}

async function run(tabId: number, mode: GlowMode) {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, func: pageGlow, args: [mode] });
  } catch {
    // a page tome cannot run in (browser pages, the web store): no glow there
  }
}

/** Light the tab: a white blink then green the first time, plain green again after a reload. */
export async function glowOn(tabId: number) {
  const first = !lit.has(tabId);
  lit.add(tabId);
  if (first) tell();
  await run(tabId, first ? 'on' : 'steady');
}

/** The run ended or was stopped: every lit tab blinks white, turns red and fades. */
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
