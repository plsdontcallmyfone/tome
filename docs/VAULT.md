# tome: keys stay on your device (local vault), the server never holds one

## Context

The owner decided on 2026-11-10 that imported keys must be stored locally, the way Phantom does it, and never on tome's servers. The key import built earlier the same day (N4) stores keys encrypted on the server, so it is replaced. Answers given:

- **Where the vault lives:** the user chooses, extension or web app, and tome explains the difference in attack surface.
- **Unlock:** a password once per session, auto-lock after idle time.
- **Server-held keys:** removed completely.
- **Exits:** the owner pointed back to the earlier decision that stops and targets shown on an approved trade fire without asking. With keys only on the device, the one way that still holds while the computer is off is to place them as real orders on the exchange at approval time. This plan does that. (My reading of "check prev message"; say if you meant something else.)

**What this changes in how tome works.** The server can no longer sign anything. It prepares an order, your device signs it when you press Approve, and the server only relays the signed order. Nothing can trade, close or stop-everything from a device that does not hold the key. This fits the existing rule that tome always asks first and that unanswered requests expire.

## The design

- **Vault** (`packages/vault`, shared by the extension and the web app):
  - key encrypted with AES-256-GCM under a key derived from the password (PBKDF2-SHA256, 600,000 rounds, random salt), the same family of scheme Phantom and MetaMask use;
  - stored in `chrome.storage.local` (extension) or IndexedDB (web app); only public data (address, label, kind, network) is ever sent to tome;
  - unlocked key material lives in memory only, wiped on lock, on idle timeout (set in Settings) and when the panel or tab closes;
  - signing uses the code already in the repo: Hyperliquid action signing in `packages/hl/src/signing.ts` and `eip712.ts`, Solana transaction signing with the keypair;
  - export and "forget this key" are local actions; there is no recovery if the password is lost, and the UI says so before import.
- **Where to keep keys (the user's choice, explained on the import screen and on a short "How tome keeps keys" page):**
  - **Extension:** runs in its own isolated origin; a web page cannot read its storage, and it has no third-party scripts. A malicious site would need a browser or extension compromise.
  - **Web app:** convenient with no install, but a website's storage can be reached by any script that runs on that origin, so a single injected script (a bad dependency, a cross-site scripting bug) could reach the vault while it is unlocked. tome's site sets a strict content security policy and loads no third-party scripts on the pages that touch the vault, but the exposure is still larger.
  - **Both:** malware on the computer, or a phishing page that asks for the password, defeats either. A Hyperliquid API wallet key is the safest thing to import because it cannot withdraw by design.
- **Server side:**
  - `trade_keys` becomes a public registry of signers: address, kind, network, label, where it lives, enabled. The `key_enc` column and every sealed imported key are dropped; the import, toggle and remove routes stop accepting secrets.
  - The older server-held keys go too: the Hyperliquid agent key tome generated in `services/api/src/hl.ts`, and the Solana vault agent key in `services/api/src/sol.ts`. `seal`/`unseal` for user keys in `services/executor/src/keys.ts` is removed.
  - Rules text in `CLAUDE.md` changes to: the server never receives a private key.
- **Approve = prepare, sign, send** (replaces the server-side execute in `services/executor/src/request.ts`):
  1. `POST /api/trades/:id/approve` re-runs limits and the price-drift check, then returns the exact payload to sign: for Hyperliquid the order action with its nonce (entry, plus stop and target as trigger orders in one grouped action); for Solana the unsigned swap transaction (the builders already exist: `directSwapTestammIxs` in `packages/sol`, `solBuildTx` in `services/api/src/sol.ts`).
  2. The device shows what it is about to sign in plain words, signs with the vault, and posts the signature to `POST /api/trades/:id/submit`.
  3. The server checks the signature recovers to the registered address, relays to the exchange, records the fill and the measured time. A payload expires in seconds; a stale one is refused.
  - Practice mode needs no key and stays as it is.
- **Exits:**
  - Hyperliquid: stop and target rest on the exchange from the moment of entry, so they fire with the computer off. The engine stops trying to close live positions itself and only reconciles what the exchange did.
  - Solana test pools have no resting orders: exits fire only while a device with the key is open. The approval card says this in words before you approve.
  - Stop-everything stops strategies and agents on the server at once, cancels waiting requests, and asks an open device to sign the closes. If no device is open, it says what is still open.
- **Running strategies and agents:** they raise requests as today. A request needs a device with the key unlocked; otherwise it expires and nothing trades.
- **Panel and web UI:**
  - Extension Settings gets: Trading keys (import, on/off, forget, lock now, auto-lock time, change password), account limits, stop everything, sites, account. This is the "all important settings and connected keys" the owner asked for.
  - Web Keys page: same vault UI for people who choose the web app, plus the list of signers and where each lives.
  - Approval cards gain a lock state: "Unlock to approve".

## Phases (each ends with tests passing and a commit)

- **V1. Vault package:** crypto, storage adapters, lock timer, Hyperliquid and Solana signers; unit tests with known vectors (the existing signing vectors in `packages/hl`).
- **V2. Server:** signer registry migration (drop `key_enc`, wipe stored keys, remove server-held agent keys), prepare/submit routes, signature checks, exits on the exchange, engine and stop-everything changes, tests.
  - Status 2026-11-10: DONE. Migration 0018 (no column can hold a key any more), signer registry with a signed challenge (`services/api/src/trade-keys.ts`), approve returns the payload and `POST /api/trades/:id/submit` relays it after checking the signer (`services/executor/src/{request,sign}.ts`), Hyperliquid stop and target as trigger orders in one `normalTpsl` action, engine reconcile from public fills, stop-everything and Solana exits as urgent close requests, the card's `SignerContext`. Proven on devnet for Solana (prepare, device signs, relay, close). Hyperliquid is checked against a mocked exchange and the vendor's signing vector; a real fill still needs testnet USDC. Beyond this plan: closes carry an optional `post` list (cancels of the resting stop and target, sent only after the close filled); the Solana proof of control is base64, not base58. Exact request and response shapes: CLAUDE.md, "Trading keys" and "Trade requests".
- **V3. Extension:** vault UI in Settings, unlock flow, approve-and-sign from the panel, the settings sections.
  - Status 2026-11-29: DONE (built 2026-11-10, confirmed 2026-11-29). Vault in Settings, the signer wraps the whole panel, a list of every trade waiting for the user above the chat (`src/sidepanel/pending.tsx`), stop everything says how many live closes need a signature. Proven by `apps/extension/scripts/vault-check.mjs` (18) and `venues-check.mjs` (24: Hyperliquid perps, stock perp, prediction market, a real Solana devnet swap, a real swap on a Sepolia fork, each approved and signed in the panel; the keys never leave the browser).
- **V4. Web app:** vault UI on Keys, approve-and-sign on trade cards, the explainer page, strict content security policy on vault pages.
  - Status 2026-11-29: DONE. Vault on Keys, signer on every page, the side bar strip lists pending requests and approved ones still waiting for a signature, and a Content Security Policy with a per-request nonce on every page (`apps/web/proxy.ts`). Proven by `apps/web/e2e/venues-sign.mjs` (15: a perp and a prediction market approved from the strip and signed in the browser vault, no CSP violation, the key never leaves the browser). The browser vault locks when the page is reloaded; the user unlocks it on Keys.
- **V5. Docs and cleanup:** `CLAUDE.md`, `docs/KEYS.md`, remove dead server key code and its tests.

V1 first; V2 next; V3 and V4 in parallel after V2.

## What stays true and what gets weaker (to be said plainly in the product)

- tome cannot move, trade or lose a key it never has. A breach of tome's server exposes no keys.
- Nothing trades while every device with the key is closed. Strategy and agent requests simply expire.
- A lost password means the key must be imported again; tome cannot reset it.

## Verification

- Vault: encrypt/decrypt round trip, wrong password, tamper detection, auto-lock wipes memory, signatures equal the existing server-side vectors.
- No secret on the wire: a test proxy records every request during import, unlock and approve and asserts the key never appears; the database has no column that could hold one.
- Approve flow end to end in practice mode and against the Hyperliquid testnet payload format (signature recovers to the registered address; a signature from another key is refused; an expired payload is refused).
- Exits: an approved Hyperliquid trade carries stop and target trigger orders in the signed action; the Solana card shows the online-only notice.
- Headless: import in the extension, unlock, approve a practice and a signed trade from the panel; the same from the web app; screenshots looked at.
- Full run: `TOME_DATABASE_URL=postgres:///tome_test TOME_SETTLE=0 TOME_AGENTS=0 pnpm -r --workspace-concurrency=1 test`.

## Not proven until funded

A live Hyperliquid order needs testnet USDC on the account; until then the signed payload is checked for format and signer, not for a real fill.
