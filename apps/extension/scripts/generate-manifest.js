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

// Product name: APP_NAME in src/shared/cadre/constants.ts (placeholder, change it there).
const APP_NAME = (() => {
  const src = readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/shared/cadre/constants.ts'),
    'utf8'
  );
  const m = src.match(/export const APP_NAME = '([^']+)'/);
  if (!m) throw new Error('APP_NAME not found in src/shared/cadre/constants.ts');
  return m[1];
})();

// Cadre icons from danishseal/cadre-extension; no preview set exists, preview uses prod.
const iconSuffix = IS_DEV ? '-dev' : '';
const icons = {
  128: `assets/icons/cadre-icon-128${iconSuffix}.png`,
  256: `assets/icons/cadre-icon-256${iconSuffix}.png`,
  512: `assets/icons/cadre-icon-512${iconSuffix}.png`,
};

const devCsp =
  "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'; frame-ancestors 'none';";

const prodCsp = `default-src 'none'; connect-src *; style-src 'unsafe-inline'; font-src 'self'; img-src 'self' data: https:; script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; frame-ancestors 'none';`;

const contentSecurityPolicyEnvironment = {
  testing: prodCsp,
  development: devCsp,
  production: prodCsp,
};

const browserSpecificConfig = {
  firefox: {
    background: {
      scripts: ['cadre-background.js'],
    },
    browser_specific_settings: {
      gecko: {
        id: 'cadre-wallet@localhost',
      },
    },
  },
  chromium: {
    background: {
      service_worker: 'cadre-background.js',
      type: 'module',
    },
  },
};

/**
 * @type {Manifest} manifest
 */
const manifest = {
  manifest_version: 3,
  description: `${APP_NAME}: agent wallet for the Cadre agent chain and the CADRE token`,
  icons,
  permissions: ['storage', 'unlimitedStorage', 'alarms', 'idle'],
  // asked for on the Mining page only when the user connects the miner on this computer
  // (native host ag.cadre.miner from ~/pearl-sol services/miner, installed by install-miner.sh)
  optional_permissions: ['nativeMessaging'],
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
    default_title: APP_NAME,
    default_icon: icons[128],
    default_popup: 'action-popup.html',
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
      // top frame only, like cadre-inpage.js: frames neither relay requests nor get events
      all_frames: false,
    },
    {
      // window.cadre + the Solana Wallet Standard wallet, in the page's own world
      run_at: 'document_start',
      js: ['cadre-inpage.js'],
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
