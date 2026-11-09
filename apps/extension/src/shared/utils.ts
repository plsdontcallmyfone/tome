import { logger } from './logger';

export const defaultWalletKeyId = 'default';

export function closeWindow() {
  if (process.env.DEBUG_PREVENT_WINDOW_CLOSE === 'true') {
    logger.warn('Prevented window close with flag DEBUG_PREVENT_WINDOW_CLOSE');
    return;
  }
  // tome's wallet pages run inside the side panel's frame: "close" tells the panel (which returns to
  // where the user was) instead of closing a window
  if (window.top !== window) {
    window.parent.postMessage({ type: 'tome:wallet-close' }, location.origin);
    return;
  }
  // We prevent `window.close()` directly as to allow for debugging helper
  // eslint-disable-next-line no-restricted-properties
  window.close();
}
