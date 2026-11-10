# apps/extension (tome's browser extension)

Chrome MV3 extension: a side panel with tome's chat that can read and act on the page you are on
(per-site permission, asked in the chat), plus a wallet for Solana (ed25519, m/44'/501'/i'/0') and
EVM / Hyperliquid (secp256k1, m/44'/60'/0'/0/i) from one phrase. Repo rules: ~/tome/CLAUDE.md.
Plan: ~/tome/docs/M2-EXTENSION.md.

Base: a copy of the Cadre wallet (~/cadre-extension-rebuild 7641e9d26), itself a fork of Leather
(github.com/leather-io/extension, MIT, Hiro Systems PBC). Keep LICENSE and the Hiro copyright. The
Cadre chain is stripped. Never edit ~/cadre-extension-rebuild (another project).

- Own lockfile, not in the pnpm workspace (`!apps/extension`). Install with
  `pnpm install --ignore-workspace` (pnpm 10).
- Layout: src/background/tome (keyring, router, site providers, HL connect), src/inpage/tome
  (window.ethereum EIP-1193/6963 + Solana Wallet Standard), src/app (wallet pages, Leather UI kit
  under @kit/*), src/sidepanel (chat + browser tools), src/shared/tome (codecs, summaries, types).
- The model never signs. Every signature goes through the approval window
  (src/app/pages/approve/approve-request.tsx); tome's own pages ask with `internal: true`.
- UI channel (`chrome.runtime.sendMessage({ channel: 'tome:ui', type, ... })`, extension pages only):
  state, selectedAccount, evmAccounts, signTypedData {data, title?}, signLoginMessage {text},
  hlState, hlConnect, permissions, revoke {origin}, plus the wallet's own calls (router.ts).
- Storage: chrome.storage.local `tome:*` (public data, encrypted imported keys); `tome:session`
  {token} is the side panel's sign-in; `tome:dev-user` the local dev user (TOME_DEV_AUTH=1 API).
- Page glow (src/shared/tome/page-glow.ts, src/sidepanel/glow.ts): a tab tome is working on blinks
  white once then glows green; when the run ends, is stopped, or the panel closes (background port
  `tome:glow`), it blinks white, turns red and fades. Hidden during screenshots.
- Fonts: Geist only (public/assets/fonts/geist, OFL). The UI kit's Diatype/Marche/Fira Code names
  resolve to Geist in public/assets/base.css. No icons until the owner supplies one; never
  generate logos.

## Checks

`pnpm build`, `pnpm typecheck`, `pnpm lint:eslint`, `pnpm test:unit` (vitest),
`pnpm test:ui` (headless Chromium, mocks on 12220-12223; screenshots in screenshots/, gitignored),
`node scripts/panel-check.mjs` (side panel e2e). Headless only, never the owner's Chrome.
Ports: 12220-12229.
