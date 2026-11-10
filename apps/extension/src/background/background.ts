// Service worker: the wallet engine (src/background/tome) for Solana and EVM signing.
// https://developer.chrome.com/docs/extensions/mv3/architecture-overview/#background_script
import { warnUsersAboutDevToolsDangers } from '@shared/utils/dev-tools-warning-log';

import { initGlow } from './tome/glow';
import { handleWalletMessage, initWalletBackground } from './tome/router';

warnUsersAboutDevToolsDangers();
initWalletBackground();
initGlow();

// tome lives in the side panel only: the toolbar icon (and its shortcut) opens the panel, which also
// holds setup, the wallet and approvals (router.ts sets the panel behaviour). Nothing opens in a tab or a
// popup window.

// Extension-page calls and site requests from the content script
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (handleWalletMessage(message, sender, sendResponse)) return true;
  // Other messages are Redux action broadcasts between wallet pages; nothing to answer.
  return false;
});
