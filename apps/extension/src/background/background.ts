// Service worker: the wallet engine (src/background/tome) for Solana and EVM signing.
// https://developer.chrome.com/docs/extensions/mv3/architecture-overview/#background_script
import { warnUsersAboutDevToolsDangers } from '@shared/utils/dev-tools-warning-log';

import { handleWalletMessage, initWalletBackground } from './tome/router';

warnUsersAboutDevToolsDangers();
initWalletBackground();

chrome.runtime.onInstalled.addListener(async details => {
  if (details.reason === 'install' && process.env.WALLET_ENVIRONMENT !== 'testing') {
    await chrome.tabs.create({ url: chrome.runtime.getURL(`index.html`) });
  }
});

// Extension-page calls and site requests from the content script
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (handleWalletMessage(message, sender, sendResponse)) return true;
  // Other messages are Redux action broadcasts between wallet pages; nothing to answer.
  return false;
});
