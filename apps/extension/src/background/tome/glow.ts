// The side panel tells the worker which tabs are glowing. If the panel closes while tome is still
// running, its port drops and the worker turns the glow off (white blink, red, gone) and stops the
// companion's capture in the tab it ran in.
import { type CaptureOpts, pageCapture } from '@shared/tome/page-capture';
import { GLOW_PORT, pageGlow } from '@shared/tome/page-glow';

declare const TOME_COLLECT: boolean;

// stop needs no real options; the shape is the function's
const STOP: CaptureOpts = {
  sampleMs: 0,
  maxPoints: 0,
  staleMs: 0,
  pairPattern: '$^',
  maxMatches: 0,
};

export function initGlow() {
  chrome.runtime.onConnect.addListener(port => {
    if (port.name !== GLOW_PORT) return;
    let tabs: number[] = [];
    let capture: number[] = [];
    port.onMessage.addListener((m: { tabs?: number[]; capture?: number[] }) => {
      tabs = Array.isArray(m?.tabs) ? m.tabs.filter(t => Number.isInteger(t)) : [];
      capture = Array.isArray(m?.capture) ? m.capture.filter(t => Number.isInteger(t)) : [];
    });
    port.onDisconnect.addListener(() => {
      for (const tabId of tabs)
        chrome.scripting
          .executeScript({ target: { tabId }, func: pageGlow, args: ['off'] })
          .catch(() => {});
      // the companion's capture ends with the panel: listeners removed, anything kept is dropped unsent
      if (TOME_COLLECT)
        for (const tabId of capture)
        chrome.scripting
          .executeScript({ target: { tabId }, func: pageCapture, args: ['stop', STOP] })
          .catch(() => {});
    });
  });
}
