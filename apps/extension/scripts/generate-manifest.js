import deepMerge from 'deepmerge';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Manifest can only be prod or dev
const WALLET_ENVIRONMENT =
  process.env.WALLET_ENVIRONMENT === 'production' ? 'production' : 'development';

const IS_DEV = WALLET_ENVIRONMENT === 'development';

const PREVIEW_RELEASE = process.env.PREVIEW_RELEASE;

const TARGET_BROWSER = process.env.TARGET_BROWSER ?? 'chromium';

// Product name: APP_NAME in src/shared/tome/constants.ts (placeholder, change it there).
const APP_NAME = (() => {
  const src = readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/shared/tome/constants.ts'),
    'utf8'
  );
  const m = src.match(/export const APP_NAME = '([^']+)'/);
  if (!m) throw new Error('APP_NAME not found in src/shared/tome/constants.ts');
  return m[1];
})();

// No icons yet: Chrome shows its default letter icon until the owner supplies one.

const devCsp =
  "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'; frame-src 'self'; frame-ancestors 'self';";

// frame-src/frame-ancestors 'self': only the extension's own pages may frame its pages (the side panel
// shows the wallet in a frame); websites still cannot.
const prodCsp = `default-src 'none'; connect-src *; style-src 'unsafe-inline'; font-src 'self'; img-src 'self' data: https:; script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; frame-src 'self'; frame-ancestors 'self';`;

const contentSecurityPolicyEnvironment = {
  testing: prodCsp,
  development: devCsp,
  production: prodCsp,
};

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

/**
 * @type {Manifest} manifest
 */
const manifest = {
  manifest_version: 3,
  description: `${APP_NAME}: AI trading assistant and wallet`,
  // sidePanel: the chat; tabs + scripting + activeTab: the side panel reads and acts on the
  // page you are on, only on sites you allow (per site, asked in the chat)
  permissions: [
    'storage',
    'unlimitedStorage',
    'alarms',
    'idle',
    'sidePanel',
    'tabs',
    'scripting',
    'activeTab',
  ],
  side_panel: {
    default_path: 'sidepanel.html',
  },
  commands: {
    _execute_action: {
      suggested_key: {
        default: 'Ctrl+Shift+B',
        mac: 'MacCtrl+Shift+B',
      },
      description: `Opens ${APP_NAME}`,
    },
  },
  host_permissions: ['*://*/*'],
  content_security_policy: {
    extension_pages: contentSecurityPolicyEnvironment[WALLET_ENVIRONMENT],
  },
  action: {
    // no default_popup: clicking the icon opens the side panel (background/tome/router.ts)
    default_title: APP_NAME,
  },
  options_ui: {
    page: 'index.html',
    open_in_tab: true,
  },
  content_scripts: [
    {
      run_at: 'document_start',
      js: ['content-script.js'],
      matches: ['*://*/*'],
      // top frame only, like tome-inpage.js: frames neither relay requests nor get events
      all_frames: false,
    },
    {
      // window.ethereum (EIP-1193/6963) + the Solana Wallet Standard wallet, in the page's own world
      run_at: 'document_start',
      js: ['tome-inpage.js'],
      matches: ['*://*/*'],
      world: 'MAIN',
    },
  ],
};

const devManifest = {
  name: `${APP_NAME} Dev`,
};

const prodManifest = {
  name: PREVIEW_RELEASE ? `${APP_NAME} Preview` : APP_NAME,
};

export default function generateManifest(packageVersion) {
  if (!packageVersion)
    throw new Error('Version number must be passed to `generateManifest` function');

  const version = packageVersion.includes('-') ? packageVersion.split('-')[0] : packageVersion;

  const releaseEnvironmentConfig = IS_DEV ? devManifest : prodManifest;

  const browserConfig = browserSpecificConfig[TARGET_BROWSER];

  return deepMerge.all([{ version }, manifest, releaseEnvironmentConfig, browserConfig]);
}
