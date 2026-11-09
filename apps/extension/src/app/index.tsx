import { createRoot } from 'react-dom/client';

import { warnUsersAboutDevToolsDangers } from '@shared/utils/dev-tools-warning-log';

import { persistAndRenderApp } from '@app/common/persistence';
import { restoreWalletSession, watchSessionLock } from '@app/store/session-restore';

import { App } from './app';

warnUsersAboutDevToolsDangers();

declare global {
  interface Window {
    __APP_VERSION__: string;
  }
}

window.__APP_VERSION__ = VERSION;

/** tome runs only inside its side panel; a wallet page opened as a tab or window shows where to go. */
function outsidePanel(): boolean {
  if (process.env.WALLET_ENVIRONMENT === 'testing') return false; // headless checks open pages directly
  return window.top === window;
}

function renderPanelOnlyNotice() {
  document.title = 'tome';
  document.body.innerHTML = '';
  const box = document.createElement('div');
  box.setAttribute('role', 'note');
  box.style.cssText =
    'font-family: Geist, system-ui, sans-serif; max-width: 360px; margin: 18vh auto; padding: 0 20px; line-height: 1.5; color: #191917;';
  const h = document.createElement('h1');
  h.textContent = 'tome works in the side panel';
  h.style.cssText = 'font-size: 20px; font-weight: 600; margin: 0 0 8px;';
  const p = document.createElement('p');
  p.textContent =
    'Click the tome icon in your browser toolbar to open it next to the page you are on. Your wallet, setup and approvals are all there.';
  p.style.cssText = 'margin: 0; color: #5e5d58;';
  box.append(h, p);
  document.body.append(box);
}

async function renderApp() {
  await restoreWalletSession();
  watchSessionLock();
  const container = document.getElementById('app');
  return createRoot(container!).render(<App />);
}

if (outsidePanel()) renderPanelOnlyNotice();
else void persistAndRenderApp(renderApp);
