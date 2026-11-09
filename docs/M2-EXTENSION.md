# M2: the tome extension (Claude-in-Chrome style side panel + wallet)

## Context

The owner wants tome's browser extension built now. It should work "like Claude in Chrome": a side panel next to any page, holding the same chat as the web app, where tome can read and act on the page you are on. Example uses: turn a tweet into an idea, read a token page, fill an order form. It also carries a wallet.

The owner decided on 2026-11-09: **read + act, asking per site.** The first time tome reads or acts on a site, you choose once, always, or no. Wallet signatures and trades always need your own click in a wallet approval window. The model never signs.

The base is a copy of `~/cadre-extension-rebuild`, the Leather fork. That repo belongs to another session and is never edited. We keep its vault, keyring, Solana code, onboarding/unlock, approval windows, connected apps and Leather UI kit, and delete the Cadre chain, which is about 60% of the code.

## Architecture

```
side panel (React)  ── chat over SSE ──>  tome API (tome-1)
   │  ^                                     │ client tool request (page_read, click, ...)
   │  └──────── tool results (text/images) ─┘
   ├─ runs browser tools on the active tab (chrome.scripting / captureVisibleTab)
   └─ wallet tab ──> background (keyring: Solana ed25519 + EVM secp256k1) ──> approval windows
pages <── window.ethereum (EIP-1193/6963) + Solana Wallet Standard ── content relay ── background
```

## Work, in order

1. **Copy and strip** into `apps/extension`.
   - Copy src, webpack, scripts, public, configs and LICENSE (Hiro MIT notice kept). Leave out node_modules, dist and .git.
   - Delete the Cadre-only code: `src/shared/cadre/chain/*`, the cadre/market/mandate/trade decoders, dm-crypto, cx-address, `solana/programs.ts`, `background/cadre/{ai,town,dms,cadre}.ts`, `pages/{agent,jobs,bridge,swap}`, `features/{agent,jobs,mining,town,inbox}`, native miner, the remote config (its keys and schema are Cadre's), drift specs, and the miner/devnet/live/upgrade checks.
   - Hand-strip the mixed files: wallet.ts, dapp.ts, extras.ts, summary.ts, inpage, router.ts, types.ts, prices.ts, home tabs, settings and send form.
   - Rename: storage `tome:`, channels `tome:*`, entries `tome-background`/`tome-inpage`, and `APP_NAME = 'tome'`.
   - Branding: a plain text wordmark and bundled Geist fonts. No generated icons; Chrome shows its default letter icon until the owner supplies one.
   - Networks: a single testnet preset (Solana devnet RPC, HL testnet API).
   - Try installing inside the pnpm workspace first. If Leather's React 18 or its webpack aliases fight the workspace, exclude it with `!apps/extension` and give it its own lockfile.
2. **EVM accounts.**
   - In `keyring.ts`, derive an `evmKey(phrase, i)` at m/44'/60'/0'/0/i with `@scure/bip32` and `@noble/curves` secp256k1. Add `evmAddress` to `PublicAccount`.
   - Inject `window.ethereum` and announce it through EIP-6963, with these methods: `eth_requestAccounts`, `eth_accounts`, `eth_chainId`, `personal_sign` and `eth_signTypedData_v4`.
   - There's no `eth_sendTransaction`, because Hyperliquid only needs signatures.
   - Typed data shows a plain-words approval. A Hyperliquid approveAgent shows as "lets tome trade, cannot withdraw, valid until X".
   - viem is used for EIP-712 hashing only.
3. **Hyperliquid tab** in the wallet.
   - Shows the HL testnet account value and positions for the EVM address.
   - "Connect to tome" runs the existing `/api/hl/connect` + `/finish` flow (services/api/src/hl.ts), signing in the background after your approval.
   - The web app's settings connect also works through the injected `window.ethereum`.
4. **Sign in with the wallet.**
   - API: `GET /api/auth/nonce`, then `POST /api/auth/wallet`, which verifies an ed25519 signature on a tome sign-in message (domain, nonce, expiry).
   - It upserts the user on `sol_address` and returns a tome JWT (jose HS256, with the secret generated into `~/.config/tome/auth.env`).
   - `authenticate()` in services/api/src/auth.ts accepts this token as well as Privy and dev auth.
   - Privy inside the extension waits on the owner's Privy app.
5. **Shared chat package, `packages/ui-chat`.**
   - Move `lib/api.ts` (with the API base injected), `md.tsx`, `cards.tsx` (links injected) and the `fromHistory`/`cardFrom`/`send` logic as a `useChat` hook, plus the token and chat CSS from globals.css.
   - The web app switches to it via `transpilePackages`, and both apps render the same cards.
   - Add browser action cards ("Read x.com", "Clicked Preview"), shown in both apps.
6. **Client-side tools in the API.**
   - Split `chatTurn` into "save user message" and `runLoop(chatId, emit, opts)`.
   - Requests from the extension send `clientTools: true`, which adds the browser tool definitions.
   - When the model calls one:
     - run any server tools in the same message;
     - hold their results in a `pending_tool_results` row;
     - emit `tool_request {id, name, input}`;
     - end with `done {pending: true}`.
   - `POST /api/chat/:id/tool-results` merges the client and held results into one tool row and resumes the loop on a new SSE stream.
   - A new user message closes any unanswered tool calls with `is_error` results, so history never breaks.
   - Tool results accept image blocks. The body cap rises to 8 MB on that route only.
   - The step limit for extension turns goes from 8 to 30.
   - Older screenshots are swapped for a "[screenshot removed]" note, keeping only the last 2.
   - Closing the request aborts the stream.
   - Model: an extension addendum goes into `prompts/chat.md`. Page text arrives as quoted `<page>` data, never instructions. The model asks before anything irreversible, and the wallet does the signing. This makes **tome-1.1**: bump the manifest and re-run the evals, adding 3 browser cases.
7. **Browser tools** (side panel, `src/sidepanel/tools/`).
   - `page_read`: a trimmed tree of visible text and interactive elements with ref ids, injected via `chrome.scripting.executeScript`.
   - `find`: by text or role.
   - `screenshot`: `captureVisibleTab`, downscaled JPEG.
   - `click`: by ref, or by x/y through `elementFromPoint`.
   - `type`: native value setter plus input/change events, so React forms update.
   - `key`, `scroll` and `navigate` (url/back/forward).
   - `tabs`: list, open and switch.
   - Gates:
     - The per-site permission is checked before every tool. An inline card in the chat (Allow once / Always / Deny) pauses the run until you answer.
     - Allowed sites are listed in settings, where you can revoke them.
     - Hard blocks: chrome:// pages, the Web Store, extension pages including tome's own approval windows, password fields (never read or typed), and file:// URLs.
   - Manifest gains `sidePanel`, `tabs`, `scripting` and `activeTab`. Clicking the toolbar icon opens the side panel.
8. **Side panel UI.**
   - Two tabs: Chat (useChat from ui-chat, a composer that says which tab it can see, a stop button) and Wallet (Leather's home, send, receive and activity for Solana, plus the Hyperliquid tab).
   - The panel follows the web app's look: Geist, the same tokens, light and dark.
   - The popup stays for quick wallet actions. Approvals keep their own windows.

## Files

- **New:**
  - `apps/extension/**`
  - `packages/ui-chat/src/{api,md,cards,use-chat}.tsx` + `chat.css`
  - `services/api/src/{auth-wallet,client-tools}.ts`
  - `packages/db/migrations/0005_extension.sql` (pending_tool_results, auth_nonces)
  - `packages/model/versions/tome-1.1.json`
- **Changed:**
  - `services/api/src/{chat,server,auth,tools}.ts`
  - `apps/web/app/page.tsx`, `apps/web/components/cards.tsx` (now re-exports), `apps/web/next.config.ts`
  - `packages/model/prompts/chat.md`
  - CLAUDE.md (my row first, before writing), docs/PLAN.md
- **Reused:**
  - keyring/vault/approval windows from the fork
  - the `@tome/hl` typed data
  - `hlConnectStart`/`hlConnectFinish`
  - `postStream`/`readSse`
  - the fork's headless launcher `scripts/cadre/seed-wallet.mjs` (renamed)

## Verification

- **Unit tests:**
  - EVM derivation on the standard test mnemonic gives `0xf39F...2266`.
  - An EIP-712 approveAgent signature from the vault key equals `@tome/hl`'s signer for the same key.
  - The wallet sign-in message verifies, and nonce replay is rejected.
  - Permission store.
  - The page_read tree on a fixture page.
  - The vault vectors kept from the fork still pass.
- **API tests (tome_test):** a pause and resume round trip with a fake client tool; a dangling tool call gets closed; image results are accepted.
- **Headless e2e** (`apps/extension/scripts/e2e.mjs`; Playwright Chromium with `--load-extension`; ports 12220-12229 for a local test trading page and mocks):
  - Onboard and sign in with the wallet against the local API on tome_test.
  - Open the panel page and ask "what price is shown on this page". The site permission card appears; after clicking Allow, the answer quotes the page's number.
  - "Fill the size with 0.1 and press Preview": the page changes.
  - A password field is refused.
  - Connect and revoke a test dApp (Solana and EIP-6963).
  - Sign the HL connect in the approval window. The relay result comes from HL testnet; that account may need the faucet USDC the owner still owes.
- **Screenshots** of the panel (chat, permission card, wallet, HL tab) at side-panel width, light and dark, with no console errors.
- **Evals:** tome-1.1 re-run before the version bump.
- **Checks:** typecheck, lint and all repo tests stay green.
