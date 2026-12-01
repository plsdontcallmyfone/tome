# tome extension

tome's browser extension: chat with tome in a side panel next to any page. With your permission
per site, tome reads the page and can click, type and navigate for you. It holds your own
password-locked key vault on this device and signs a live trade only when you press Approve; tome's
server never receives a key.

Site access: the extension asks Chrome for no sites at install. The first time tome needs a site it
asks in the chat, and a yes also asks Chrome for that one site. Remove a site in Settings to give the
access back. Listing your open tabs is asked for once too; until you allow it, tome sees only the tab
you are on.

Build: `pnpm install --ignore-workspace && pnpm build`, then load `dist/` unpacked in
chrome://extensions (Developer mode). Clicking the toolbar icon (or Ctrl+Shift+Y) opens the side
panel. The built-in server address is set at build time: `TOME_API=https://api.example pnpm build`
(default http://127.0.0.1:12201); users can change it in Settings > Server.

Chrome Web Store copy: `TOME_API=https://api.example scripts/build-store.sh` (optionally with
`TOME_CONFIG_URL=https://...`). It refuses a non-https server, builds the published version without
source maps, checks the manifest and the built-in server, and writes `store/tome-<version>.zip`.

Sign in with Connect (approve this browser on the tome website) or paste an access key made on the
website's Keys page.

The build setup derives from Leather (MIT, Copyright Hiro Systems PBC), see LICENSE. Bundled
software and fonts and their licenses: THIRD-PARTY-NOTICES (copied into every build).
