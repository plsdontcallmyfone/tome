//
// Service worker: the Cadre engine (src/background/cadre) for the agent chain and Solana.
// https://developer.chrome.com/docs/extensions/mv3/architecture-overview/#background_script
import { warnUsersAboutDevToolsDangers } from '@shared/utils/dev-tools-warning-log';

import { handleCadreMessage, initCadreBackground } from './cadre/router';

warnUsersAboutDevToolsDangers();
initCadreBackground();

chrome.runtime.onInstalled.addListener(async details => {
  if (details.reason === 'install' && process.env.WALLET_ENVIRONMENT !== 'testing') {
    await chrome.tabs.create({ url: chrome.runtime.getURL(`index.html`) });
  }
});

// Popup calls and dApp requests from the content script
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (handleCadreMessage(message, sender, sendResponse)) return true;
  // Other messages are Redux action broadcasts between wallet pages; nothing to answer.
  return false;
});
