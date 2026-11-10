// The side panel tells the worker which tabs are glowing. If the panel closes while tome is still
// running, its port drops and the worker turns the glow off (white blink, red, gone).
import { GLOW_PORT, pageGlow } from '@shared/tome/page-glow';

export function initGlow() {
  chrome.runtime.onConnect.addListener(port => {
    if (port.name !== GLOW_PORT) return;
    let tabs: number[] = [];
    port.onMessage.addListener((m: { tabs?: number[] }) => {
      tabs = Array.isArray(m?.tabs) ? m.tabs.filter(t => Number.isInteger(t)) : [];
    });
    port.onDisconnect.addListener(() => {
      for (const tabId of tabs)
        chrome.scripting
          .executeScript({ target: { tabId }, func: pageGlow, args: ['off'] })
          .catch(() => {});
    });
  });
}
