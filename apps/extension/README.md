# tome extension

tome's browser extension: chat with tome in a side panel next to any page. With your permission
per site, tome reads the page and can click, type and navigate for you. It is not a wallet and
holds no keys.

Build: `pnpm install --ignore-workspace && pnpm build`, then load `dist/` unpacked in
chrome://extensions (Developer mode). Clicking the toolbar icon opens the side panel. The API
address is set at build time: `TOME_API=https://api.example pnpm build` (default
http://127.0.0.1:12201).

Sign in with Connect (approve this browser on the tome website) or paste an access key made on the
website's Keys page.

The build setup derives from Leather (MIT, Copyright Hiro Systems PBC), see LICENSE.
