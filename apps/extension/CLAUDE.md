# apps/extension (tome's browser extension)

Chrome MV3 extension: a side panel with tome's chat that can read and act on the page you are on
(per-site permission, asked in the chat). No content scripts: the panel injects small scripts
(chrome.scripting) only into sites the user allowed: the page tools, the glow, Explore's cursors, and (opt-in) the incentives capture. It holds the user's own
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
- Site access (src/sidepanel/sites.ts): the manifest asks for no hosts (`optional_host_permissions: *://*/*`,
  no `host_permissions`). The first time a tool needs a site, the chat asks (Always on this site, Allow for
  now, No); a yes then calls `chrome.permissions.request({origins:[origin+'/*']})` as the first thing after
  the button click resolves the ask, so it runs inside the click's user gesture (Chrome refuses it
  otherwise, even when already granted; explore-check proves the path). Remove in Settings calls
  `chrome.permissions.remove`; a new panel gives back any origin that is not an "always" site
  (`tidyHostAccess`, so "Allow for now" ends with the panel). A site allowed in tome whose Chrome access
  was taken away (chrome://extensions) is asked again.
- Screenshots: Chrome's captureVisibleTab needs `<all_urls>` or activeTab, never a per-site grant (checked
  in headless Chromium 2026-12-01; the old blanket `*://*/*` did not satisfy it either). tome does not ask
  for every site, so the screenshot tool works on the tab the user opened tome on from the toolbar icon
  or shortcut (activeTab) and otherwise answers with a plain error telling the model to use page_read.
- Open tabs: `tabs list` sends every tab's title and address only after "Let tome see your open tabs?"
  (Always: `tome:see-tabs`, removable in Settings > Sites; Allow for now; Only this tab, remembered for the
  panel). Until then it returns only the tab the user is on, with a note saying why.
- Shortcut: Ctrl+Shift+Y (mac Control+Shift+Y); Ctrl+Shift+B is Chrome's bookmarks bar.
- Storage: chrome.storage.local `tome:session` {token, who}, `tome:dev-user`, `tome:agent-sites`, `tome:see-tabs`, `tome:collect-paused`;
  chrome.storage.session `tome:connect`, `tome:panel-chat`.
- Page glow (src/shared/tome/page-glow.ts, src/sidepanel/glow.ts): means "tome is on and watching
  this page". While the panel is open and signed in, the tab tome sees (the "Sees" line) blinks
  white once, pulses green twice and disappears (owner: a constant border is annoying while trading).
  It needs no tool call, but it is a script in the page, so it shows only on sites the user allowed
  (or the tab tome was opened on, through activeTab); elsewhere nothing is drawn. It
  follows the user from tab to tab (the tab left behind is cleared quietly) and comes back steady
  after a reload. On sign-out, or when the panel closes (background port `tome:glow`), it blinks
  white, turns red and fades. It does not turn off when a chat run ends. Hidden during screenshots.
- Explore's pointer tracker (explore-page.ts trackPointer) is injected only when Explore runs, never on
  merely watched pages; the cursors start from the pointer if it moved over the page, else the middle.
  The one other script that listens to the pointer is the incentives capture below, under its own rules.
- Incentives capture (src/shared/tome/page-capture.ts, src/sidepanel/collect.ts, docs/INCENTIVES.md): runs
  only while the panel is open and signed in AND Teach tome is in force (`GET /api/consent`) AND the program
  switch is on (`GET /api/incentives` capture.enabled) AND the user has not paused it (chrome.storage.local
  `tome:collect-paused`) AND the tab is on an allowed site (`allowedOrigins()` in sites.ts: "always" sites and
  this panel's "Allow for now" ones, with Chrome's access; the activeTab tab is NOT one). It keeps sampled
  pointer positions (share of the viewport) with the kind of element under them, and at drain time the path,
  title, pairs matched on the page and visible time; the panel scrubs ids out of path and title and sends one
  batch per flush to `POST /api/contributions`. Never keystrokes, field values, password or hidden fields,
  page text, cookies. Leaving the site, Pause, sign-out, consent gone (a 409) or the panel closing (the worker
  stops it through the glow port's `capture` list) stops it and drops what was not sent; a capture nobody
  drained for 3 flushes stops itself. The panel shows the state in a line under "Sees" (`.collect`,
  data-state collecting | paused | blocked | consent | program_off) with Pause/Resume; the dot pulses only
  when the page script kept new samples. The Sees dot is grey on a site not allowed.
- Private fields are never read or typed (page-scripts.ts). Page text reaches the model fenced in
  `<page>` tags (page-text.ts).
- Fonts: BDO Grotesk. Logo: the owner's TOME face (logo pack "TOME Face v1"). The still mark is
  packages/ui-chat/src/logo.tsx; the live, interactive one is TomeFace (face.tsx + face-engine.ts, the
  owner's script with three.js bundled, since an extension page may not load remote code). One live face
  at a time: the big one in the greeting, then the one beside tome's latest message (the first send moves
  it up with a view transition). The header has no logo (owner 2026-11-11). Toolbar icons are the owner's
  PNG resized (public/assets/icons). Never redraw or generate the logo.
- The "Sees" line with Explore sits under the composer (owner 2026-11-11), not above it.

## Store build

`TOME_API=https://api.example TOME_CONFIG_URL=https://plsdontcallmyfone.github.io/tome/tome.json scripts/build-store.sh`
(the pointer is required so every store copy can be moved without an upload): refuses a
non-https or missing `TOME_API` or `TOME_CONFIG_URL`, checks the built-in pointer equals the one given, `TOME_CHECK_HOSTS` and `TOME_ENVIRONMENT`; builds with
`IS_PUBLISHING=1` (version = package.json `version`, no random suffix) into a temp folder; checks the
manifest (name, version, permissions, no host_permissions, optional hosts, shortcut), that no `.map` file
or trailing map link ships, that LICENSE and THIRD-PARTY-NOTICES are there and that the built-in server is
the https one given (never the 127.0.0.1 default); then writes `store/tome-<version>.zip` (gitignored).
Production builds (`pnpm build`) have no source maps; the dev build keeps inline ones. Bump `version` in
package.json for each upload. THIRD-PARTY-NOTICES lists what the bundle includes (Leather/Hiro MIT,
React, three.js, viem and its deps, noble/scure, Geist and BDO Grotesk OFL); update it when a dependency
is added.

## Checks

`pnpm build`, `pnpm typecheck`, `pnpm lint:eslint`, `pnpm test:unit` (vitest),
`node scripts/open-check.mjs` (opening screen and sign-in against its own mock API on 12227),
`node scripts/face-panel-look.mjs` and `node scripts/face-look.mjs` (screenshots of the live face in the
panel and on the web app), `node scripts/explore-check.mjs` (Explore cursors and the panel windows, mock API on 12228 playing the model, test site on 12229; no model or credits needed),
`node scripts/panel-check.mjs` (side panel e2e: live model, test page on 12224, its own API on
12226 against tome_test). `node scripts/collect-check.mjs` (incentives capture and the watching glow per state: mock API on
12225, test exchange on 12224 reached as 127.0.0.1 (allowed) and localhost (never allowed); `SHOTS=` sets the
screenshot folder). explore-check and panel-check build with `TOME_CHECK_HOSTS=1`, which adds
`host_permissions: http://127.0.0.1/*` (Chrome's permission prompt cannot be answered headless); the
in-chat ask still runs and its chrome.permissions.request still needs the click's gesture. open-check
builds the real manifest and checks it. The checks build their own copy of the extension, run headless Chromium with a
throwaway profile (scripts/launch.mjs) and write screenshots/ (gitignored). Never the owner's
Chrome. Ports: 12220-12229.
