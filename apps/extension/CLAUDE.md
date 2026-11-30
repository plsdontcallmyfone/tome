# apps/extension (tome's browser extension)

Chrome MV3 extension: a side panel with tome's chat that can read and act on the page you are on
(per-site permission, asked in the chat). Nothing is injected into pages. It holds the user's own
password-locked key vault (packages/vault; Settings > Keys) and signs the user's live trades on the device when
they press Approve; tome's server never receives a key. Trades waiting for the user (from any source) are listed
above the chat (src/sidepanel/pending.tsx). Repo rules: ~/tome/CLAUDE.md. Plan: ~/tome/docs/KEYS.md (N2, N3).

The build setup (webpack, manifest script) derives from Leather (github.com/leather-io/extension,
MIT, Hiro Systems PBC) by way of ~/cadre-extension-rebuild. Keep LICENSE and the Hiro copyright.
Never edit ~/cadre-extension-rebuild (another project).

- Own lockfile, not in the pnpm workspace (`!apps/extension`). Install with
  `pnpm install --ignore-workspace` (pnpm 10).
- Layout: src/sidepanel (app.tsx: opening screen, Chat and Sites views; session.ts + connect.ts:
  sign-in; tools.ts, page-scripts.ts, page-text.ts, sites.ts: browser tools; glow.ts),
  src/background (background.ts: the toolbar icon opens the panel; tome/glow.ts),
  src/shared/tome (page-glow.ts, constants.ts with APP_NAME, read by scripts/generate-manifest.js).
  The chat UI, opening styles (.open*) and PixelField come from packages/ui-chat (shared with the
  web app; import it, edit it there).
- API address: decided when the panel starts (session.ts resolveServer): the user's choice in
  Settings > Server, else the https pointer file at build constant `TOME_CONFIG_URL`, else build
  constant `TOME_API` (default http://127.0.0.1:12201). `API_BASE` and `WEB_BASE` are live bindings.
  Details and the store build command: docs/DEPLOY.md, "Moving servers without a new extension upload". `TOME_DIST` builds into another folder (the checks use it).
- Sign-in (opening screen, data-phase idle | busy | ok | err):
  - Connect: makes a secret (kept in chrome.storage.session `tome:connect`), sends its sha256 to
    `POST /api/auth/connect/start`, shows the code, opens `<web>/connect?c=<hash>` in a tab, then
    polls `POST /api/auth/connect/claim` every 2 s for up to 10 minutes. A reopened panel resumes.
  - "Use an access key": a pasted `tome_...` key, checked with `GET /api/me`.
  - On an API with dev auth, Connect goes straight in as test user `owner` ("Test name" picks another).
  - A token the API answers 401 to (checked on start, when the panel is shown again, and after
    each run) is dropped and the opening screen returns.
- Storage: chrome.storage.local `tome:session` {token, who}, `tome:dev-user`, `tome:agent-sites`;
  chrome.storage.session `tome:connect`, `tome:panel-chat`.
- Page glow (src/shared/tome/page-glow.ts, src/sidepanel/glow.ts): means "tome is on and watching
  this page". While the panel is open and signed in, the tab tome sees (the "Sees" line) blinks
  white once, pulses green twice and disappears (owner: a constant border is annoying while trading),
  with no tool call or site permission needed (it reads nothing). It
  follows the user from tab to tab (the tab left behind is cleared quietly) and comes back steady
  after a reload. On sign-out, or when the panel closes (background port `tome:glow`), it blinks
  white, turns red and fades. It does not turn off when a chat run ends. Hidden during screenshots.
- Private fields are never read or typed (page-scripts.ts). Page text reaches the model fenced in
  `<page>` tags (page-text.ts).
- Fonts: BDO Grotesk. Logo: the owner's TOME face (logo pack "TOME Face v1"). The still mark is
  packages/ui-chat/src/logo.tsx; the live, interactive one is TomeFace (face.tsx + face-engine.ts, the
  owner's script with three.js bundled, since an extension page may not load remote code). One live face
  at a time: the big one in the greeting, then the one beside tome's latest message (the first send moves
  it up with a view transition). The header has no logo (owner 2026-11-11). Toolbar icons are the owner's
  PNG resized (public/assets/icons). Never redraw or generate the logo.
- The "Sees" line with Explore sits under the composer (owner 2026-11-11), not above it.

## Checks

`pnpm build`, `pnpm typecheck`, `pnpm lint:eslint`, `pnpm test:unit` (vitest),
`node scripts/open-check.mjs` (opening screen and sign-in against its own mock API on 12227),
`node scripts/face-panel-look.mjs` and `node scripts/face-look.mjs` (screenshots of the live face in the
panel and on the web app), `node scripts/explore-check.mjs` (Explore cursors and the panel windows, mock API on 12228 playing the model, test site on 12229; no model or credits needed),
`node scripts/panel-check.mjs` (side panel e2e: live model, test page on 12224, its own API on
12226 against tome_test). Both build their own copy of the extension, run headless Chromium with a
throwaway profile (scripts/launch.mjs) and write screenshots/ (gitignored). Never the owner's
Chrome. Ports: 12220-12229.
