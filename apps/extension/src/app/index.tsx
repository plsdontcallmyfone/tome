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

async function renderApp() {
  await restoreWalletSession();
  watchSessionLock();
  const container = document.getElementById('app');
  return createRoot(container!).render(<App />);
}

void persistAndRenderApp(renderApp);
