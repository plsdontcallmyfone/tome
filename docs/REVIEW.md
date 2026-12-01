# Reviewing tome before launch

A guide for the owner's review, written 2026-12-01. It covers what changed between 2026-11-30 and 2026-12-01, where to see each change, and how to check it. Everything listed here is committed on `main` at github.com/plsdontcallmyfone/tome and deployed to the server.

## 1. Try it as a user (about 20 minutes)

Two things must be done first, or sign-in and chat will not work: add `https://tome.64-94-85-215.sslip.io` to the Privy app's allowed domains, and add OpenRouter credits.

1. Open https://tome.64-94-85-215.sslip.io. Check the sign-in screen, the Terms and Privacy links under "Continue with Google", and that the name reads "tome" in lowercase, including the browser tab.
2. Sign in with Google. Tell the session your account so it can make you admin (see section 4).
3. Ask the chat for a trade idea. Approve one in practice mode. Real-money venues are switched off, so a live trade should be refused with a clear reason.
4. Read https://tome.64-94-85-215.sslip.io/privacy and /terms. They are drafts: check every sentence against what you want promised, and fill the highlighted `[owner to fill: ...]` items.
5. Install the extension from https://github.com/plsdontcallmyfone/tome/releases/tag/ext-v0.1.0. Unzip it, open chrome://extensions, turn on Developer mode, click Load unpacked and pick the folder.
   - Open the panel with Ctrl+Shift+Y (on a Mac, Control+Shift+Y).
   - Click Connect and approve on the web page.
   - Ask about the page you are on. tome should ask before it reads the site, Chrome should then show its own permission prompt, and the glow should appear only on sites you allowed.
   - Ask "what tabs do I have open". tome should ask before it lists them.
   - In Settings > Server, check that the server address is shown and that "Use" refuses a bad address.

## 2. What changed, commit by commit

| Commit | What | Where to look | How it was checked |
| --- | --- | --- | --- |
| cb8ac7f | Server address chosen when the app runs, not when it is built. The extension uses Settings > Server, then a pointer file, then the built-in address. The web app reads `TOME_PUBLIC_API` per request. The "trades waiting" list no longer blanks the whole page on an odd reply. | apps/extension/src/sidepanel/session.ts, app.tsx (ServerSection), pending.tsx; apps/web/lib/runtime.ts, components/shell.tsx | 6 new unit tests; sign-in check 29/29; a built site started with a test address served it in the page and the security header |
| a1c9ccf, 9467904 | Deploy setup and notes for the server | deploy/compose.yml, docs/DEPLOY.md, CLAUDE.md | The stack built and started on the server |
| 7da3286 | Admins by Google account (`TOME_ADMIN` takes the Privy user id). A shared daily model spend cap for everyone together (`limits.llm_global_daily_usd`, 50, admin-editable, 0 turns it off). Per-visitor rate limits behind Docker. Old rate-limit entries cleaned up. | services/api/src/ops.ts, auth.ts, access-routes.ts, chat.ts; migration 0030 | 3 new tests; ops and access tests 15/15 |
| ee64c1c | Nightly database backup, two weeks kept on the box | deploy/backup.sh; root crontab on the server (03:17 UTC) | Ran once by hand: a 17 KB dump was written |
| 84f3356 | Draft privacy and terms pages, public and linked | apps/web/app/privacy, apps/web/app/terms | Checked at desktop and phone width; typecheck clean |
| 2bdf9ab | Store readiness. Sites are allowed one at a time (no "all sites" permission). Open tabs need an ask. The mouse tracker runs only during Explore. The shortcut is Ctrl+Shift+Y. No source maps. A licenses file is included. A checked store build script (`scripts/build-store.sh`). | apps/extension/scripts/generate-manifest.js, src/sidepanel/sites.ts, tools.ts, glow.ts | Unit tests 32/32, sign-in 29/29, Explore 12/12, store build refuses 4 bad inputs |
| 3438120, 2c8859a | Docs: the store build, per-site glow, repo is public | docs/DEPLOY.md, CLAUDE.md | |
| 2b70863 | "tome" in lowercase everywhere; the wordmark box fitted to the lowercase word | packages/ui-chat/src/logo.tsx, page titles, labels | Sign-in check 29/29; live pages screenshotted |

Server changes made outside the code:
- Real-money switches set to off (`sol`, `hl` and `evm` `.mainnet_enabled`), recorded in `config_audit`.
- SSH accepts keys only.
- Docker logs are capped at 5 x 20 MB per container.
- Caddy serves HTTPS.

The repo history was rewritten so every commit uses the GitHub no-reply email. The old history is kept in `~/tome-backup-before-email-rewrite-2026-12-01.bundle`.

## 3. Checks you can run yourself

From `~/tome`:

- **Types:** `pnpm -r exec tsc --noEmit`
- **Extension:**
  ```
  cd apps/extension && pnpm test:unit && node scripts/open-check.mjs && node scripts/explore-check.mjs
  ```
  These need no credits. `panel-check.mjs` needs OpenRouter credits.
- **API limits and admin:**
  ```
  cd services/api && TOME_DATABASE_URL=postgres:///tome_test npx vitest run test/ops.test.ts test/access.test.ts
  ```
- **Server health:** `curl https://api.tome.64-94-85-215.sslip.io/api/health` should answer `privy:true, devAuth:false`.
- **Code review:** read the diff of any commit above with `git show <commit>`.

## 4. Known limits and decisions still open

- **Screenshots:** with per-site access, Chrome allows screenshots only on the tab where tome was opened from the toolbar or the shortcut. Elsewhere tome reads the page text instead. Keeping screenshots everywhere would need the "all sites" permission again, which means a slower store review.
- **Admin:** nobody is admin yet. After you sign in, your Privy user id goes into `TOME_ADMIN` in `deploy/.env` on the server.
- **Unproven with real funds or networks:**
  - A Hyperliquid fill (needs testnet USDC)
  - EVM swaps on the real testnets
  - Model evals for the current version
  - Whether the 2026-11-29 mainnet test ran
- **Drafts:** the privacy and terms pages and the "Teach tome" consent text all wait for your approval.
- **Domain:** the server runs on sslip.io addresses until there is a real domain. With the pointer file, moving later does not need a new extension upload.
- **Deck:** the PDF (`docs/deck/tome-deck.pdf`) still says "Tome" and needs a re-export from `docs/deck/index.html`.
- **Money:** BitLaunch, OpenRouter and the Privy secret (rotate it once live) are listed in the session summary.
