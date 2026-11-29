# tome: no wallet, connect-browser sign-in, imported keys, ask-then-execute

**Superseded in part, 2026-11-10 (docs/VAULT.md).** The owner decided the same day that tome's server must never hold a key. What N4 built (keys imported over the API and stored sealed on the server) and the server-side signing in N5 are replaced: keys live in a password-locked vault on the user's device, the server keeps a public signer registry, prepares each order, and relays it once the device has signed. Status V2 (server side): done, migration 0018 wiped every stored key. Read docs/VAULT.md and CLAUDE.md ("Trading keys", "Trade requests") for how it works now; the N4 and N5 text below is kept as the record of what was built first.

## Context

The owner changed direction on 2026-11-10:

- **tome is not a wallet.** The extension today is a Leather-fork wallet with a chat panel on top. The wallet goes entirely; the extension is chat, page tools and the glow.
- **Sign-in** works like Claude in Chrome: press Connect, a web page opens, the logged-in user authorises that browser. Alternative: make an access key in the web dashboard and paste it in.
- **Trading keys are imported on the web dashboard** (private keys for any chain, Hyperliquid API keys), each with an on/off toggle. Testnets only for now.
- **tome always asks before a trade,** after it has thought of a plan. Once approved, execution is immediate, with no further model thinking. Stops, targets and stop-everything shown on the approval are pre-approved and never wait. Unanswered requests expire.
- **On-chain orders take the best route** for fees and slippage.
- **Opening screen:** a blocky pixel field that spreads open, blue on white, with a neutral clearing for the name or logo and Connect. Same on the extension and the web.

This reverses two written rules ("a user's main key never reaches the server", "agent keys can trade, never withdraw"). They are replaced by: the server holds imported keys encrypted, only fixed trade code paths can use them, there is no transfer or withdraw code path, and the model never sees a key or builds a transaction. (Replaced again by docs/VAULT.md: the server never receives a private key.)

## Phases (each ends with tests passing and a commit)

### N1. Opening screen: pixel field (extension + web)

- **One shared component** `PixelField` in `packages/ui-chat` (canvas 2D, written from scratch; the reference was studied for technique only):
  - 22 px cell grid, drawn with `fillRect` at device pixel ratio;
  - 3-octave value noise, stretched horizontally, cut into 5 tones: blue `#0AF`, blue/light checker, light blue `#7CF`, light/white checker, white (checker = 2 px pattern tile);
  - some regions snap to 3x3 blocks for chunkier pixels;
  - **clearing:** tone rises to white near the DOM rectangle of the content (name + Connect), with a noisy edge, so the middle is always neutral;
  - **open:** blue spreads from the centre outward in 12 hard steps over about 0.9 s, no fades;
  - **drift:** slow horizontal drift, capped at 24 fps, paused when hidden;
  - `prefers-reduced-motion`: drawn once, fully open, no drift.
- **Extension** opening (`apps/extension/src/sidepanel/app.tsx`, `panel.css`): light screen, field behind, name + state line + Connect in the clearing. The state line keeps white/green/red.
- **Web:** the same screen when signed out (`apps/web/components/shell.tsx` gates), and on the new `/connect` page.
- Logo: a slot only (text "tome" until the owner supplies one; never generated).

### N2. Remove the wallet from the extension

Status: DONE 2026-11-10, together with the extension half of N3 (Connect with code and claim poll, access key, 401 drop). The glow now follows the panel, not a tool run (apps/extension/CLAUDE.md).

- **Delete:** `src/app`, `src/vendor`, `src/inpage`, `src/content-scripts`, `src/background/tome/*` except `glow.ts`, `src/shared/*` except `tome/page-glow.ts` and `tome/constants.ts`, panda/Leather styling (`leather-styles`, `theme`, `panda.config.ts`), wallet HTML pages, `scripts/{ui-check,mocks,debug}`, the 16 wallet unit tests.
- **Rewrite:**
  - `src/background/background.ts`: `initGlow()` + `chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })`;
  - `src/sidepanel/session.ts`: API address from a build constant (default `http://127.0.0.1:12201`), token sign-in (N3);
  - `src/sidepanel/app.tsx`: drop the Wallet view, approval layer and wallet wording;
  - `scripts/generate-manifest.js`: no `content_scripts`, no `options_ui`, drop `alarms`/`idle`/`unlimitedStorage` and the frame CSP;
  - webpack entries, tsconfig paths, lint configs, `package.json` dependencies (about 40 wallet-only packages go).
- **Server:** remove wallet login (`/api/auth/nonce`, `/api/auth/wallet`, `auth-wallet.ts` login parts, `auth_nonces` use) after N3 replaces it. Keep `verifySession` only if still needed.
- LICENSE and the Hiro notice stay while any Leather-derived build file remains.

### N3. Sign-in: connect this browser, or paste an access key

**Status 2026-11-10: server and web done** (migration 0014, `services/api/src/access-routes.ts`, `/connect` and `/keys` pages, wallet login removed, 10 API tests). Open: the extension side (Connect press, claim polling, Use an access key) and the headless end to end.

- **Migration 0014:** `access_tokens` (id, user_id, kind `browser`|`key`, label, token_hash, created_at, last_used_at, revoked_at) and `browser_connects` (challenge pk, code, user_id, approved_at, claimed_at, created_at).
- **Tokens** are opaque (`tome_` + 32 random bytes), stored hashed, revocable. `authenticate()` in `services/api/src/auth.ts` accepts them ahead of Privy and dev auth.
- **Connect flow** (no extension id or messaging needed):
  1. the extension makes a secret, sends its hash: `POST /api/auth/connect/start` returns a short code;
  2. it opens `web/connect?c=<hash>`; the page shows the same code and "Connect this browser to tome" (sign in first if needed);
  3. approve: `POST /api/auth/connect/approve` (web user);
  4. the extension polls `POST /api/auth/connect/claim` with the secret and gets its token. Requests expire in 10 minutes, single use, rate limited.
- **Access keys:** new web page **Keys** (nav): create (shown once), list, revoke; also lists connected browsers. The extension opening has "Use an access key" under Connect.
- **Testing:** while the API runs with dev auth, Connect keeps going straight in (already built).

### N4. Imported trading keys (web dashboard, Keys page)

Status 2026-11-10: DONE (migration 0015, `services/api/src/trade-keys.ts`, `services/executor/src/{live-account,sol-direct}.ts`, the Trading keys section on `/keys`, settings pointed at Keys). Solana direct swaps from an imported key work on devnet (buy and sell proven by `sol-direct.it.test.ts`). The `hl_api` check against Hyperliquid's `extraAgents` is in; a live Hyperliquid order with an imported key is unproven until there is testnet USDC. EVM keys on Sepolia and Base Sepolia are stored and switched only until N6. Open for the owner: orders from an imported key go without the builder fee unless Hyperliquid already shows the approval. Details in CLAUDE.md, "Trading keys".

- **Migration 0015:** `trade_keys` (id, user_id, kind `hl_api`|`evm_pk`|`sol_pk`, label, network, address, main_address for HL, key_enc, enabled default false, created_at, last_used_at, removed_at). `accounts` gains `trade_key_id` and the executor only uses an account whose key is enabled.
- **Import:** paste the key over the API; the server derives the address, seals it with the existing `seal()` (`services/executor/src/keys.ts`), and never returns it. Remove deletes the ciphertext.
- **Kinds:**
  - **Hyperliquid API key:** the API wallet key the user creates on Hyperliquid, plus their account address. This replaces the current connect flow that needed a browser wallet.
  - **EVM private key:** signs Hyperliquid orders directly and on-chain swaps on EVM testnets.
  - **Solana private key:** direct swaps from the keypair (new path; the vault program stays in the code but leaves the main flow).
- **Guards:** a network allowlist from config (testnets only: HL testnet, Solana devnet, Sepolia, Base Sepolia); mainnet is refused in code like `assertDevnet`. Toggle off = the executor refuses that key.
- **Also fixes:** `hlAccount()` can pick a practice row over the real one (`execute.ts:33`).
- **Rules text** in `CLAUDE.md` and `keys.ts` updated to the new key rule above.

### N5. Always ask, then execute fast

Status 2026-11-10: built and tested in practice mode (strategy, agent and chat sources); approve to order sent measured at 4 to 8 ms with the live feed; live Hyperliquid approve unproven until testnet USDC. Details in CLAUDE.md, "Trade requests (always ask)".

- **Migration 0016:** `trade_requests` (id, user_id, source `chat`|`strategy`|`agent`, strategy_id, agent_id, order jsonb fully resolved, plan text, quote jsonb, exits jsonb, status `pending`|`approved`|`rejected`|`expired`|`executed`|`failed`, expires_at, result jsonb, timestamps).
- **One gate** `requestTrade()` in `services/executor`: every open goes through it. Call sites switched: `engine.ts:49` (strategies), `agents/tick.ts:166` (agents), and a new chat tool `propose_trade` for one-off trades (today every order needs a strategy; `ExecInput.strategyId` becomes optional).
- **The ask:** an approval card with market, side, size, leverage, key used, route, estimated fee and slippage, stop and target, tome's plan in two lines, and a countdown. It appears in the chat (web and extension), the notification bell, and Telegram.
- **Approve** = `POST /api/trades/:id/approve`: re-runs the limit checks, checks price drift against the quote (`trade.max_drift_bps`), then signs and sends at once. No model call anywhere on this path. Reject and expiry (`trade.approval_ttl_secs`) do nothing.
- **Speed:** everything slow is done when the request is created (account, key, market metadata, size); approve only takes a live price from the Hyperliquid websocket (`packages/hl/src/ws.ts`) and sends. The time from approve to order sent is measured and logged per trade.
- **Exits:** stop, target and stop-everything run without asking (they were on the approved card). Any other close (agent or tome deciding to exit early) becomes a request.
- **Strategy runs:** a run is only counted when its request executes (today it is counted before the order).
- **New config keys:** `trade.approval_ttl_secs`, `trade.max_drift_bps`, `hl.max_slippage_bps` (today hardcoded 100 in `sizing.ts`).

### N6. Routing for on-chain orders

- **`packages/route`:** one interface (`quote(order) -> routes`, pick the highest net output after pool fee, price impact and network fee; split across pools when that nets more).
- **Providers that can run on testnets today:**
  - Solana devnet: the testamm pool (the only venue there);
  - EVM Sepolia and Base Sepolia: Uniswap v3 across fee tiers via the on-chain quoter.
- **Mainnet aggregators** (Jupiter for Solana, an EVM aggregator) are written as providers and tested on recorded quotes, but stay switched off with the testnets-only rule. They cannot be proven live until mainnet is allowed; the UI will not claim otherwise.
- **Hyperliquid:** no routing; orders are immediate-or-cancel within the slippage cap.
- The chosen route and its numbers are what the approval card shows.

Status 2026-11-29: DONE as venue plugins (CLAUDE.md "Venues"). `packages/route` has the `jupiter` provider (Solana MAINNET, owner-approved small capped swaps; Swap API v2 /build, the server compiles the v0 message, rug checks) and `uniswap-v3` (Sepolia, Base Sepolia; QuoterV2 across fee tiers, outliers dropped, SwapRouter02). The Solana devnet test pool stays on the built-in path (no `testamm` provider in `packages/route`; the devnet pool is the only venue there, so there is nothing to route between). Hyperliquid is not routed. The card shows route, estimated fee, slippage and, for Jupiter, every safety check.

## Order

N1 and N2 first (the owner is testing the extension now), then N3, N4, N5, N6. N1 and N2 touch the same files, so they run in one pass; N3 to N6 are server and web.

## Follow-ups this creates (not in this plan)

- Solana royalties relied on the vault's on-chain settle. With imported keys they need the bill approach already used for Hyperliquid.
- Coach watch mode (C3) and research while browsing still stand, now without the wallet.

## Verification

- **Extension:** `pnpm build`, typecheck, lint; `scripts/open-check.mjs` (opening, pixel field drawn, clearing behind the content, reduced motion) and `scripts/panel-check.mjs` rewritten for connect sign-in, page tools and the glow. Screenshots looked at, light and dark.
- **Sign-in:** API tests for connect (wrong secret, reuse, expiry, revoked token) and access keys; headless end to end: extension Connect, web approve, panel lands in chat.
- **Keys:** import each kind on testnet, wrong-network and mainnet refused, toggle off refuses, key never appears in any response or log.
- **Ask then execute:** practice-mode end to end for chat, strategy and agent sources; nothing executes without an approve; expiry; drift refusal; stop fires without asking; approve-to-sent time reported.
- **Routing:** unit tests on recorded quotes, plus one live testnet swap per provider where a funded test key exists.
- **Full run:** `TOME_DATABASE_URL=postgres:///tome_test TOME_SETTLE=0 TOME_AGENTS=0 pnpm -r --workspace-concurrency=1 test`.

## Needs the owner

- A logo, if the opening should show one instead of the name.
- Testnet funds for live checks: HL testnet USDC, Sepolia ETH.
- Privy app for real web login (until then the web runs on test names, and so does Connect).
