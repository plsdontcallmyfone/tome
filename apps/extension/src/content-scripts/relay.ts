// Isolated-world relay between tome-inpage.js (MAIN world: window.ethereum and the Wallet
// Standard wallet) and the background. The page cannot reach the background directly, and the
// background reads the origin from Chrome's MessageSender, so a page cannot claim to be another site.
import { TOME_DAPP, TOME_EVENT } from '@shared/tome/channels';

const PAGE = 'tome-wallet:page';
const CONTENT = 'tome-wallet:content';

export function initRelay() {
  window.addEventListener('message', ev => {
    if (ev.source !== window || ev.data?.source !== PAGE) return;
    const { id, method, params } = ev.data;
    chrome.runtime
      .sendMessage({ channel: TOME_DAPP, method, params })
      .then(r =>
        window.postMessage(
          { source: CONTENT, id, ...(r ?? { ok: false, error: 'no response' }) },
          window.location.origin
        )
      )
      .catch(e =>
        window.postMessage(
          { source: CONTENT, id, ok: false, error: String(e?.message ?? e) },
          window.location.origin
        )
      );
  });

  chrome.runtime.onMessage.addListener(msg => {
    if (msg?.channel === TOME_EVENT)
      window.postMessage({ source: CONTENT, event: msg.event, data: msg }, window.location.origin);
  });
}
