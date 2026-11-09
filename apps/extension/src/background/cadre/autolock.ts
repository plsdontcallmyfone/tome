// Auto-lock: the wallet locks itself after `autoLockMinutes` of system idle and whenever the
// screen locks (chrome.idle), by removing the wallet's session key; the service worker drops its
// phrase and seed caches and open wallet pages drop their in-memory phrase (watchSessionLock).
// The session key lives in chrome.storage.session, which the browser clears on restart.
import { lockCaches } from './keyring';
import { settings } from './store';

async function lockNow() {
  await chrome.storage.session.remove('encryptionKey');
  lockCaches();
}

/** chrome.idle reports "idle" after this many seconds without input (its minimum is 15). */
const detectionSeconds = (minutes: number) => Math.max(15, Math.round(minutes * 60));

function shouldLock(state: string, minutes: number) {
  return minutes > 0 && (state === 'idle' || state === 'locked');
}

async function apply() {
  const m = (await settings()).autoLockMinutes;
  if (m > 0) chrome.idle?.setDetectionInterval(detectionSeconds(m));
}

export function initAutoLock() {
  if (!chrome.idle) return;
  chrome.idle.onStateChanged.addListener(state => {
    void (async () => {
      if (shouldLock(state, (await settings()).autoLockMinutes)) await lockNow();
    })();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && Object.keys(changes).some(k => k.endsWith('settings'))) void apply();
  });
  void apply();
}
