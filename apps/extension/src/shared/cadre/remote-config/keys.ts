// Verify keys and fetch URLs of the signed wallet config, fixed in the build: neither can be
// changed by a config (a config that could replace its own keys or sources would let one
// stolen key keep itself in place). Two key slots so the signing key rotates without a store
// release (docs/REMOTE-CONFIG.md "Key rotation"). Private halves live off the repo in
// ~/.config/cadre/wallet-config-signing.json and ~/.config/cadre/wallet-config-signing-2.json.

export interface TrustedConfigKey {
  id: string;
  /** ed25519 public key, 64 hex chars */
  publicKeyHex: string;
}

export const TRUSTED_CONFIG_KEYS: readonly TrustedConfigKey[] = [
  {
    // CadreA5co3b4Y7sjaU8mAkw3KbdFiDBKpiKZG5JJRyTb
    id: 'cadre-wallet-config-1',
    publicKeyHex: 'ac0e655d7c6a9b85631306896c8a1efea2ffcadad8b7afc6e097ca0b3a002dd6',
  },
  {
    // rotation slot, kept offline until key 1 is retired: CadREKsMC2CYk5LZsGvjrAbGh6MvfbFYpX5fW69tB5a3
    id: 'cadre-wallet-config-2',
    publicKeyHex: 'ac0de68c1b69fa46eb992eb3606ede8b62f02fc2db91de38b48d813edafdc68c',
  },
];

/**
 * Tried in this order; the first one that serves a valid, newer document wins. Every origin is
 * already covered by the manifest host_permissions (every http and https host), so no new permission.
 */
export const CONFIG_URLS: readonly string[] = [
  // static file on GitHub Pages (config.cadre.ag CNAME cadredotag.github.io)
  'https://config.cadre.ag/wallet/v1.json',
  // ~/pearl-sol services/cadre-api GET /v1/wallet/config (api.cadre.ag A record to box 0)
  'https://api.cadre.ag/v1/wallet/config',
  // the same route on the rebuilt devnet's cadre-api (api.devnet.cadre.ag A record to box 0)
  'https://api.devnet.cadre.ag/v1/wallet/config',
];
