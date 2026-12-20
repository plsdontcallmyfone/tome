import deepMerge from 'deepmerge';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const IS_DEV = process.env.TOME_ENVIRONMENT === 'development';
const PREVIEW_RELEASE = process.env.PREVIEW_RELEASE;
const TARGET_BROWSER = process.env.TARGET_BROWSER ?? 'chromium';
// Check builds only (scripts/*-check.mjs): Chrome's permission prompt cannot be answered in headless
// Chromium, so the checks' copy is given the local test sites up front. Never in a store build
// (scripts/build-store.sh refuses it).
const CHECK_HOSTS = process.env.TOME_CHECK_HOSTS === '1';

// Product name: APP_NAME in src/shared/tome/constants.ts (change it there).
const APP_NAME = (() => {
  const src = readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/shared/tome/constants.ts'),
    'utf8'
  );
  const m = src.match(/export const APP_NAME = '([^']+)'/);
  if (!m) throw new Error('APP_NAME not found in src/shared/tome/constants.ts');
  return m[1];
})();

// Icons: the owner's logo (TOME Face v1, white on black), resized only. Never redraw or generate them.
const icons = {
  16: 'assets/icons/16.png',
  32: 'assets/icons/32.png',
  48: 'assets/icons/48.png',
  128: 'assets/icons/128.png',
};

// Extension pages run only their own scripts and may call out (the tome API); nothing may frame them.
const csp =
  "default-src 'none'; connect-src *; style-src 'unsafe-inline'; font-src 'self'; img-src 'self' data: https:; script-src 'self'; object-src 'none';";

const browserSpecificConfig = {
  firefox: {
    background: {
      scripts: ['tome-background.js'],
    },
    browser_specific_settings: {
      gecko: {
        id: 'tome-extension@localhost',
      },
    },
  },
  chromium: {
    background: {
      service_worker: 'tome-background.js',
      type: 'module',
    },
  },
};

const manifest = {
  manifest_version: 3,
  description: `${APP_NAME}: chat in a side panel that can read and use the page you are on`,
  // sidePanel: the chat; tabs + scripting + activeTab: the side panel reads and acts on the
  // page you are on, only on sites you allow (per site, asked in the chat); storage: the sign-in
  // token and the list of allowed sites
  permissions: ['storage', 'sidePanel', 'tabs', 'scripting', 'activeTab'],
  // no site access at install: each site is asked for when the user allows it in the chat
  // (chrome.permissions.request for that one origin, src/sidepanel/sites.ts)
  optional_host_permissions: ['*://*/*'],
  side_panel: {
    default_path: 'sidepanel.html',
  },
  commands: {
    _execute_action: {
      suggested_key: {
        // not Ctrl+Shift+B: Chrome's bookmarks bar
        default: 'Ctrl+Shift+Y',
        mac: 'MacCtrl+Shift+Y',
      },
      description: `Opens ${APP_NAME}`,
    },
  },
  content_security_policy: {
    extension_pages: csp,
  },
  action: {
    // no default_popup: clicking the icon opens the side panel (src/background/background.ts)
    default_title: APP_NAME,
    default_icon: icons,
  },
  icons,
};

export default function generateManifest(packageVersion) {
  if (!packageVersion)
    throw new Error('Version number must be passed to `generateManifest` function');

  const version = packageVersion.includes('-') ? packageVersion.split('-')[0] : packageVersion;
  const name = IS_DEV ? `${APP_NAME} Dev` : PREVIEW_RELEASE ? `${APP_NAME} Preview` : APP_NAME;

  return deepMerge.all([
    { version, name },
    manifest,
    // headless checks only (build-store.sh refuses TOME_CHECK_HOSTS): Chrome's permission prompt cannot be answered
    // headless. TOME_CHECK_HOST_EXTRA adds more patterns (store-shots.mjs: https://en.wikipedia.org/*).
    CHECK_HOSTS
      ? { host_permissions: ['http://127.0.0.1/*', ...(process.env.TOME_CHECK_HOST_EXTRA ?? '').split(',').filter(Boolean)] }
      : {},
    browserSpecificConfig[TARGET_BROWSER],
  ]);
}
