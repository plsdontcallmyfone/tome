# Signed remote config

Cadre Wallet reads one small signed JSON document from Cadre's servers so that a few
non-sensitive settings can change without a new Chrome Web Store release. It is pure data:
validated against a fixed schema, never evaluated, and unable to touch anything that builds,
signs or directs a transaction. Owner approval: 2026-10-23, "Cadre Wallet, safe version".

Code: `src/shared/cadre/remote-config/` (schema, canonical JSON, verifier, baked keys and
URLs, apply helpers), `src/background/cadre/remote-config.ts` (fetch, cache, alarm),
`useRemoteConfig` in `src/app/query/cadre/hooks.ts` (popup, live apply). Tests:
`src/shared/cadre/remote-config/__tests__/verify.spec.ts`,
`src/background/cadre/__tests__/remote-config.spec.ts`,
`src/background/cadre/__tests__/remote-config-live-apply.spec.ts`.

## What can change remotely, and what cannot

### Hot-swappable (signed config, no release)

| Field | Effect in the wallet | Bundled default |
|---|---|---|
| `networks.<id>.cadreApiRead` | Base URL for read-only views: bridge transfer history, agent profile, mining figures. | the network's built-in `cadreApi` |
| `networks.<id>.links.miningGuide` | Target of the "Mining guide on the Cadre site" button. | `<siteUrl>/mine` |
| `networks.<id>.links.explorerCadreTx` | "View in explorer" on an agent chain tx detail (`{id}` = tx hash). | none (button hidden) |
| `networks.<id>.links.explorerSolanaTx` | "View in explorer" on a Solana tx detail (`{id}` = signature). | none (button hidden) |
| `flags.swapBuy`, `flags.swapSell` | Kill switches: `false` pauses the Buy / Sell CADRE pair in Swap. A flag can only turn a feature off. | `true` |
| `notices[]` | Up to 5 banners on Home: `id`, `level` (`info` / `warning`), `text` (plain, up to 280 characters), optional https `url`, optional `networks`, optional `until` (unix seconds). Dismissed per id on the device. | none |
| `limits.largeSolOutflowWarnLamports` | Adds a "Large transfer" warning to a site's Solana approval when the simulated SOL outflow reaches it. | off (`null`) |
| `limits.largeCadreTransferWarn` | Same for a site's agent chain Transfer / BridgeLock, in chain base units. | off (`null`) |
| `limits.maxPendingApprovalsPerOrigin` | Approval windows one site may have open. Bounded 1 to 3: a config can lower the built-in cap of 3, never raise it. | 3 |
| `cadreSites[]` | Up to 20 origins Cadre lists as its own. Approvals show "Cadre lists this site as one of its own"; the label grants nothing. The network's own site and API origins carry the label without a config. | none |

Network ids are the built-in presets only (`devnet`, `localnet`); other ids are ignored.
Warning levels only ever add a warning line. They cannot remove a built-in warning, change
a request or approve anything.

### Fixed in the build (needs a store release)

These are not in the schema. A signed document that names any of them anywhere in its
payload is refused as a whole (`forbidden-field`), so a stolen signing key cannot move them:

- program ids: bridge, storefront, reserve, and every known program the decoders name
- the CADRE mint and any contract, bridge, storefront, vault or treasury address
- chain ids: the Solana chain (`solana:devnet` and so on) and the agent chain id
- the RPC endpoints used to build, simulate or send transactions (`solanaRpc`, `chainRpc`)
- the network's `cadreApi` used for transaction builders, quotes, the AI gateway, top-ups and
  API keys, and for the cadre-auth key-request gate (`cadreOriginsOf`)
- the network's `siteUrl`, because the Mining page shows `curl <siteUrl>/install-miner.sh | bash`
- `miningPool` and `agentCreditApi` (they direct mining work and build credit transactions)
- fee recipients, fee floors and anything that moves or directs funds
- signing logic, message namespaces, clear-signing decoders, slippage rules
- permissions: per-site connections, manifest permissions and host permissions, auto-lock
- the config's own verify keys and fetch URLs (`src/shared/cadre/remote-config/keys.ts`)

The full list of refused names is `FORBIDDEN_KEYS` in `schema.ts`.

## The document

```json
{
  "schema": 1,
  "seq": 7,
  "not_before": 1792800000,
  "expires": 1795392000,
  "payload": { "flags": { "swapBuy": false } },
  "signature": { "key_id": "cadre-wallet-config-1", "ed25519": "<base64, 64 bytes>" }
}
```

- `seq`: integer, strictly increasing. The wallet keeps the highest seq it ever accepted and
  refuses an older or equal one (rollback), even after the cached document expires.
- `not_before`, `expires`: unix seconds. Outside that window the document is not applied;
  an expired cached document falls back to the bundled defaults.
- Numbers must be integers; amounts are decimal strings.

The wallet refuses: no signature, an unknown `key_id`, a signature that does not verify, not
yet valid, expired, rollback, an unknown envelope field, a known payload field with a wrong
type or value, and any fund-moving or permission field. Unknown payload keys (for example a
field a newer wallet understands) are ignored and never applied.

### Signing

The signed bytes are the line `cadre-wallet-config:v1` plus a newline, followed by the
canonical JSON of `{schema, seq, not_before, expires, payload}`: object keys sorted by UTF-16
code unit at every depth, no whitespace, strings as `JSON.stringify` writes them. ed25519,
base64 signature.

## How the wallet fetches it

The service worker fetches at start and then every 60 minutes (`chrome.alarms`), trying these
URLs in order until one serves a valid document newer than the accepted seq, or the one
already in force:

1. `https://config.cadre.ag/wallet/v1.json` (static file on GitHub Pages; DNS: `config` CNAME
   `cadredotag.github.io`)
2. `https://api.cadre.ag/v1/wallet/config` (cadre-api route, ~/pearl-sol
   `services/cadre-api/src/routes/walletconfig.ts`, serves `WALLET_CONFIG_FILE`; DNS: `api` A
   `64.95.12.36`, box 0 of the 2026-11 rebuild)
3. `https://api.devnet.cadre.ag/v1/wallet/config` (the same route on the devnet API name; DNS: `api.devnet`
   A `64.95.12.36`)

All three origins are covered by the existing `host_permissions` (every http and https host), so no
new permission or store re-review. Requests omit credentials, refuse redirects and bodies over
64 KiB. The last good document is cached in `chrome.storage.local` (`cadre:remoteConfig`) and
re-verified on every read. When nothing valid exists the bundled defaults apply. Open popup
pages re-read on the storage change, so a new config shows without a reload; the background
reads the config in force at the moment it handles each request.

## Publishing a config

1. Write the unsigned document (start from `config/wallet-config.unsigned.example.json`). Bump
   `seq` above the last published one. Set `not_before` slightly in the past and `expires` to
   the latest time you are willing to have it in force.
2. Sign. The tool checks the payload with the wallet's own validator, refuses fund-moving
   fields, checks the key file is the one the build trusts for that id, then verifies the
   result:

   ```sh
   node scripts/cadre/sign-wallet-config.mjs sign config/next.json --out wallet-config.json
   node scripts/cadre/sign-wallet-config.mjs verify wallet-config.json
   ```

   Defaults: key `~/.config/cadre/wallet-config-signing.json` (mode 600), id
   `cadre-wallet-config-1`. Use `--key` and `--key-id` for the rotation key, `--at <unix>` to
   check a document that is not valid yet.
3. Publish the same file to each source: copy it to the cadre-api host's `WALLET_CONFIG_FILE`
   (read on every request, no restart), and commit it as `config/wallet-config.json` on the
   cadredotag/cadre-extension main branch. Wallets pick it up within the hour.

To withdraw a setting, publish a higher `seq` without it. To make every wallet fall back to the
bundled defaults, publish a higher `seq` with an empty payload.

## Key rotation

The build trusts two keys (`keys.ts`): `cadre-wallet-config-1` signs today;
`cadre-wallet-config-2` is the standby, kept offline at
`~/.config/cadre/wallet-config-signing-2.json`. Both are vanity keys ground on the owner's Mac on
2026-10-23 (key 1 `CadreA5co3b4Y7sjaU8mAkw3KbdFiDBKpiKZG5JJRyTb`, key 2
`CadREKsMC2CYk5LZsGvjrAbGh6MvfbFYpX5fW69tB5a3`), never printed or committed. The owner holds
copies; each private key is also kept as a base58 string (Phantom import format) beside it.

- Routine rotation: start signing with key 2 (`--key ...-2.json --key-id cadre-wallet-config-2`).
  In the next store release, retire key 1 and bake a new standby in its slot.
- Key 1 lost or leaked: sign the next config with key 2 and a higher seq at once (the leaked
  key can only replay or forge display settings, never funds), then ship a release that drops
  key 1. Until that release, a forger holding key 1 could still publish a higher seq; the
  damage is bounded by the hot-swappable table above.
- Production: make fresh keys for mainnet, keep them off any server, and replace both public
  keys in `keys.ts` in the release that ships to the store.

## Limits of the design

- A signing-key holder controls only the hot-swappable table: links, read-only views,
  notices, warning levels and labels. A misleading notice or explorer link is the worst case,
  which is why the installer command, the builder API and every signing input stay fixed.
- The read API override feeds display only (history, profile, mining figures). Approvals are
  built from the transaction bytes and the build's own RPCs.
- Signing out of the wallet clears `chrome.storage.local`, including the accepted seq; a
  still-unexpired older document could then be accepted once. Short `expires` windows bound it.
