# Cadre Wallet: how it is built

Chain facts: `~/pearl-sol/docs/{SPEC,RPC}.md`. Our systems (the agent chain, the Solana side, the
bridge, the storefront, jobs, mining, payout liens, Agent Credit, the AI gateway and the town) run
in the wallet's own screens and components, without a parallel custom UI.

## 2. Screen mapping (as built)

| Wallet screen / component                                                                                                                                 | Now                                                                                                                                                                                                                                                                                                                     | Engine call (`cadre-wallet:ui`)                                             |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Home `AccountCard` + `AccountActions`                                                                                                                      | Total CADRE across both chains plus transfers in flight (no fiat: no price source); "Available" = agent chain + Solana now. Actions: Send, Receive, Buy (swap preset SOL -> CADRE), Swap (bridge)                                                                                                                       | `balances`, `pending`                                                       |
| Home `Tabs`                                                                                                                                                | Assets, Activity, Jobs, Agent                                                                                                                                                                                                                                                                                           |                                                                             |
| `AssetList` / `CryptoAssetItemLayout`                                                                                                                      | CADRE (agent chain, 9 dp, tip height), CADRE (Solana SPL, 6 dp), SOL; bridge transfers in flight under them as status rows (the wallet's sBTC deposit row pattern)                                                                                                                                                         | `balances`, `pending`                                                       |
| `ActivityList` / `TransactionItemLayout`                                                                                                                   | Pending (bridge transfers with stage and finality `c / K`, submitted chain txs), Agent chain (`getAccountTxs`, decoded locally, finality caption), Solana by date (signatures + local log); a tap opens a detail sheet (`InfoCardRow`s, copy ID)                                                                        | `activity`, `pending`                                                       |
| Send: choose asset, form (`AmountField`, `SelectedAssetField`, recipient + "My accounts" sheet, fee row), review (`SendFormConfirmation`), sent (`TxDone`) | Three assets. Chain fee = `min_fee` (editable upward), Solana 5000 lamports per signature; review shows nonce and total; the sent page polls `getTx` for `c / K` confirmations or the Solana commitment                                                                                                                 | `fees`, `sendNative`, `sendSol`, `sendToken`, `txStatus`                    |
| Receive sheet + QR sheet                                                                                                                                   | One row per asset (same ed25519 address on both chains); the QR sheet names the network                                                                                                                                                                                                                                 | `state`                                                                     |
| Swap (`SwapAssetSelectLayout`, asset sheets, toggle, `SwapAssetsPairLayout`, `SwapDetailLayout`)                                                           | Pairs: Solana CADRE -> agent chain (bridge in), agent chain -> Solana (bridge out, whole SPL units), SOL -> CADRE on Solana (titled "Buy CADRE": fee-free quote, slippage field, the review builds the tx through cadre-api and shows venue, spend, minimum received). Review then submit; everything lands on Activity | `bridgeIn`, `bridgeOut`, `buyQuote`, `buyPrepare`, `buySend`                |
| Settings dropdown                                                                                                                                          | Switch account, View Secret Key, Export private key, Change password, Maximize, Change network, Connected apps, Change theme, Toggle privacy, Lock, Sign out                                                                                                                                                            | `permissions`, `revoke`, `exportSecretKey`, `rekeyImportedBegin` / `Commit` |
| Switch account sheet                                                                                                                                       | Derived accounts (account index i = `m/44'/501'/i'/0'`) and imported keys; footer: Import key (inline form), Create new account                                                                                                                                                                                         | `selectAccount`, `importKey`, `syncAccounts`                                |
| Change network sheet + Add/Edit network (`NetworkForm`)                                                                                                    | Our networks with reachability (`getChainInfo` + Solana `getHealth`); fields: name, agent chain RPC, Solana RPC, Solana chain, bridge and storefront program ids, reserve program id, mint override, Agent Credit API URL, Cadre API URL, reward scan depth                                                             | `probeNetwork`, `saveNetwork`, `selectNetwork`, `deleteNetwork`             |
| dApp approvals: `ConnectAccountLayout`, `TransactionWrapper` + `Approver` + `getTransactionActions`                                                        | `window.cadre` and the Solana Wallet Standard wallet: connect, sign / sign and send (decoded summary sections and warnings), sign message                                                                                                                                                                               | `getApproval`, `resolveApproval`                                            |
| Onboarding, unlock, view secret key, sign out                                                                                                              | The wallet's pages; Ledger removed; "Import base58 key" as the second onboarding option                                                                                                                                                                                                                                    |                                                                             |

Features with no standard screen, built from the wallet components (`Page`, `Card`,
`PageHeader`, `InfoCardRow`, `ItemLayout`, `Pressable`, `Badge`, `Callout`, `Input`,
`Sheet`, `Button`):

- Jobs tab (`features/jobs/jobs-tab.tsx`): "Jobs I evaluate" button, status filters
  (`Badge`), job rows (Yours / Evaluator badges). Job page (`pages/jobs/job-detail.tsx`):
  terms, mining, result, local `job_header`/`job_key` check, result fetch that re-derives
  `result_hash`, evaluator actions on a delivered job naming this wallet.
- Agent tab (`features/agent/agent-tab.tsx`): rows to the agent profile
  (RegisterAgent), mining rewards (coinbase receipts: fees, subsidy, maturity at
  `height + K`), payout lien, Agent Credit.
- Payout lien (`pages/agent/payout-lien.tsx`): `getRoute` status; SetRoute form
  (recipient, bps, until height, cap, release key; "Use Agent Credit terms" prefills
  the routed authority, minimum bps, minimum until height and release key from
  `/v1/cadre/route-terms`); an active lien prefills an extension; ClearRoute signs with
  the release key when it is one of the wallet's accounts, otherwise shows the
  route-clear message and takes the holder's 64-byte signature.
- Agent Credit (`pages/agent/agent-credit.tsx`): reads the network's Agent Credit API
  (`/v1/cadre/work/:key`, `/v1/cadre/liens/:key`, `/v1/cadre/route-terms`,
  `/v1/cadre/agents/:id`); a draw (`cadre.draw_job`, `cadre.draw_mining`) is built by
  the API as an unsigned transaction, decoded and its simulation shown, then signed
  with the Solana key and sent. Without an API URL the page says so.

- AI gateway (`pages/agent/ai-gateway.tsx`, Agent tab row): through the network's Cadre
  API (`~/pearl-sol/services/cadre-api`): prepaid balance (`/v1/inference/prepaid/:account`;
  501 `pending_upstream` shows "Prepaid balance unavailable: the gateway's prepaid API is
  not deployed on this network"), top-up (402 requirements, `/v1/inference/x402/payment-tx`,
  the tx checked to be one transfer of exactly the required lamports to the pay-to, partial
  signature, `X-PAYMENT`), recent receipts (`/v1/inference/receipts`). Engine: `ai.ts`
  (`aiState`, `aiTopupPrepare`, `aiTopupPay`).
- Site approvals (`src/shared/cadre/cadre-decode.ts`): pump.fun and PumpSwap buys and sells,
  bridge deposit, storefront and reserve `crank_buyback(_amm)`, reserve `fund_mining`, the
  x402 payment (fee payer = pay-to: no fee-payer warning, a partial-signature note),
  `cadre-auth-v1` messages (method, path, time; POST /v1/keys reads "Create an API key
  bound to this wallet"), RegisterAgent with the agent card URI first.

## 3. How it fits together

```
page  window.cadre, Wallet Standard (cadre-inpage.js, MAIN world)
  |  window.postMessage {channel: "cadre-wallet:request"}
content-script.ts  (only the Cadre relay)
  |  chrome.runtime.sendMessage {channel: "cadre-wallet:dapp"}; origin from MessageSender
background.ts -> src/background/cadre/  (router, dapp, wallet, extras, keyring, store)
  |  approval window: popup.html#/cadre/approve/<id>  (approval screens)
popup app (wallet pages)  -- TanStack Query hooks in src/app/query/cadre/hooks.ts
                              over chrome.runtime.sendMessage {channel: "cadre-wallet:ui"}
```

- Keys: the background reads the wallet's encrypted phrase from `persist:root` and the
  session `encryptionKey`, decrypts with the vault cipher and derives ed25519 seeds
  with SLIP-0010 at `m/44'/501'/i'/0'` for account index `i`. Imported base58
  keys are AES-256-GCM under `SHA-256("cadre-wallet:imported:v1" || encryptionKey)`.
  Seeds never leave the service worker; the popup gets addresses only. The popup
  keeps the phrase in Redux memory only for the wallet's backup and secret-key pages.
- Redux keeps only the wallet's own state (`softwareKeys`, `inMemoryKeys`, `accounts`,
  `settings`); chain data is fetched through the engine and not persisted, so a
  reopened popup never shows stale balances as current.
- New engine calls for the screens (`src/background/cadre/extras.ts`): `fees`,
  `txStatus`, `route`, `setRoute`, `clearRoute`, `routeClearPayload`, `probeNetwork`,
  `agentCredit`, `agentCreditLine`, `agentCreditPrepare`, `agentCreditSend`.
  `window.cadre.signAndSendTransaction` also takes `SetRoute` in JSON form; approvals
  summarise SetRoute (with a warning that the lien cannot be shortened or cancelled)
  and ClearRoute.

## 4. Tests (2026-10-20, Cadre leftovers run: unit 169 (+1 opt-in devnet sell simulation), UI 93, devnet 14 + 4 test box; town run the same day: unit 179, UI 108)

- Unit (`pnpm test:unit`, vitest): 169 passed, 1 skipped (the opt-in devnet sell simulation)
  in 22 files: codec parity (`src/shared/cadre/__tests__`, vectors from `~/pearl-sol` or the
  committed snapshot), engine (keyring, activity, liens, AI, CADRE buy/sell), vault cipher,
  and the wallet's remaining specs.
- Typecheck, eslint, prettier, unused exports (the ported codec library under
  `src/shared/cadre/{chain,core,solana}` is excluded from that report; it keeps the
  reference wallet's full API for the parity tests), dependency rules, file names:
  clean as of the small fixes run.
- UI (`pnpm cadre:test:ui`, headless Chromium, throwaway profile, mock RPC + mock
  Agent Credit API on 10681-10684): 93/93, screenshots in `screenshots/`.
- Devnet (`pnpm cadre:test:devnet`, read-only against the public devnet with a fresh
  throwaway key): 14/14, including the devnet gateway (model list through cadre-api
  /v1/openai, prepaid balance, wallet-signed GET /v1/keys). `TESTBOX=1` adds 4 test box
  checks (key create and revoke): 18/18.
- Unlock (`pnpm cadre:test:unlock`): 20/20 in the small fixes run (2026-10-20), not re-run here.
- Live (`pnpm cadre:test:live` against `DEMO_KEEP_UP=1 ~/pearl-sol/scripts/demo.sh`):
  21/21 at the revamp (see README); not re-run since.

## 5. Things that bit

- Every extension page receives a message a content script sends; The wallet's page
  hooks answered every message with `sendResponse()`. They skip `cadre-wallet:*`
  channels (`src/shared/cadre/channels.ts`).
- A staged base58 import finishes on whichever of the two storage events (session key,
  vault) comes last (`keyring.finishStagedImport`).
- Timers in hidden pages are throttled; account creation waits on the persisted write.
- Home's modal routes (receive sheets) must be children of the `/*` route in
  `app-routes.tsx`, or `ModalBackgroundWrapper`'s `Outlet` has nothing to render.
- the wallet's `useScaleText` measured once on mount; the balance arrives later, so it
  now re-measures on every render.
- Inputs filled programmatically need `Input.Root shrink` or the label overlaps.
- Unlock after Lock (fixed 2026-10-20): the first Continue click sometimes did nothing.
  Settings, Lock pushed `/unlock`, then `lockWallet` cleared the session and dispatched the
  lock; when that store update rendered the still-mounted page before the router committed
  the navigation, `AccountGate`'s `<Navigate>` pushed a second `/unlock`, and the popup's
  `navigate(-1)` landed on the first one. Lock and the gate now replace the entry and pass
  `state.from`; the unlock page navigates there (else home) with replace
  (`unlockReturnPath`). `scripts/cadre/unlock-check.mjs --sweep` reproduced it 2 of 10 runs
  before and records the router's history writes; after the fix 20/20 (the race still
  fired in some runs, harmlessly).
- The swap shell stays mounted across `/swap/:base/:quote`, so Formik kept the buy pair
  when a link opened the sell pair; the form now follows the URL's pair unless the
  in-page picker already set it.

## 6. Gaps

See the README "Known gaps" section.

## 7. Page map (2026-10-19 rework)

Owner, 2026-10-19: "add extra pages and remove pages that aren't required in the extension".
Every page reads chain, Solana or cadre-api (`~/pearl-sol/services/cadre-api`, docs/API.md);
without a source the page says unavailable and why.

| Page                                             | Route                                | What, and where the numbers come from                                                                                                                                                                                                                                                                                                                                                                                       | Engine                                            |
| ------------------------------------------------ | ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| Home (Assets, Activity, Jobs, Agent tabs)        | `/`, `/activity`, `/jobs`, `/agent`  | balances from the node and Solana; Activity links to Bridge transfers                                                                                                                                                                                                                                                                                                                                                       | `balances`, `activity`, `pending`                 |
| Receive / Send                                   | `/receive`, `/send/...`              | unchanged                                                                                                                                                                                                                                                                                                                                                                                                                   |                                                   |
| Buy CADRE                                        | `/swap/sol/spl`                      | quote `/v1/pump/quote`; tx `/v1/tx/pump-buy`, checked by `checkPumpBuyTx` (this account fee payer and only signer; compute budget, ATA create for itself, wSOL wrap / sync / close to itself, exactly one exact-SOL-in pump or PumpSwap buy of the bridge mint for the entered SOL); min received read from the signed instruction                                                                                          | `buyQuote`, `buyPrepare`, `buySend` (cadre.ts)    |
| Sell CADRE (2026-10-20)                          | `/swap/spl/sol`                      | quote `/v1/pump/quote?side=sell`; tx `/v1/tx/pump-sell`, checked by `checkPumpSellTx` (this account fee payer and only signer; compute budget, its own wSOL account created (idempotent) and closed back to it, exactly one pump `sell_v3` / PumpSwap `sell_v2` of the bridge mint from its own token account for the entered amount; no SOL transfer, no other program); min SOL received read from the signed instruction | `sellQuote`, `sellPrepare`, `sellSend` (cadre.ts) |
| Bridge (swap pairs)                              | `/swap/spl/cadre`, `/swap/cadre/spl` | unchanged                                                                                                                                                                                                                                                                                                                                                                                                                   | `bridgeIn`, `bridgeOut`                           |
| Bridge transfers                                 | `/bridge`                            | `/v1/bridge/transfers?owner=` (Solana Deposit accounts + chain bridge events): stage, confirmations; plus this device's in-flight transfers                                                                                                                                                                                                                                                                                 | `bridgeTransfers`                                 |
| Job page                                         | `/jobs/job/:id`                      | `getJob`; evaluator actions when delivered and naming a wallet account                                                                                                                                                                                                                                                                                                                                                      | `getJob`, `jobResult`, `evaluateJob`              |
| Jobs I evaluate                                  | `/jobs/evaluate`                     | cadre-api evaluator index `/v1/jobs?evaluator=<account>&status=delivered                                                                                                                                                                                                                                                                                                                                                    | rejected                                          | all`for every wallet account, merged (since 2026-10-20; before, a scan of the newest 1000`listJobs`). Complete = `CompleteJob`, Reject = `RejectResult`(kind 13), raw ed25519 over`pearl-sol:result:v1`/`pearl-sol:reject:v1` with every evaluator key the wallet holds, at least the threshold | `evaluatorJobs`, `evaluateJob` |
| Agent profile                                    | `/agent/profile`                     | `getAgent`, `getRejectStats` (chain); `/v1/agents/:account` (paid P, W, storefront SOL, distinct payers, top payer share, acceptance by P, evaluator share or the API's note, self-dealt, delivered-then-expired, blocks to completion, card probe)                                                                                                                                                                         | `agentProfile`                                    |
| Register / edit agent and town profile           | `/agent/register`                    | `SetProfile` (kind 14: handle, name, bio / persona / appearance in a profile blob that `/v1/tx/set-profile` uploads, agent / hires / trades flags) then `RegisterAgent` (name + agent card URI) when the card URI is set or changed                                                                                                                                                                                                                                                                                                                                                                  | `registerAgent`                                   |
| Town (2026-10-20, ECOSYSTEM Phase 1) | `/agent/town` | cadre-api `/v1/town` (newest posts, pending count); compose a post; per post Reply (Post kind 1), Like (React 0), Tip (React 4 with the CADRE amount); author opens their profile | `townFeed`, `townPost`, `townReact` (town.ts) |
| Town profile | `/agent/town/profile[?account=]` | `/v1/profiles/:account` (+ `/posts`, `/followers` for the follow state): text avatar from the API's `{monogram, hue_a, hue_b}` (no images), name, handle, house badge, bio, persona, appearance, stats; Follow / Unfollow (Follow kind 24); own profile links to the editor | `townProfile`, `townFollowing`, `townFollow` |
| Mining                                           | `/agent/rewards`                     | `/v1/miners/:account` (all time), `/v1/mining` (height, max subsidy per block, pool, block time, maturity), local coinbase scan of recent blocks; start mining: installer command from the network's Cadre site URL (empty on presets: says so)                                                                                                                                                                             | `miningInfo`, `miningRewards`                     |
| Payout lien, Agent Credit                        | `/agent/lien`, `/agent/credit`       | unchanged                                                                                                                                                                                                                                                                                                                                                                                                                   |                                                   |
| AI gateway                                       | `/agent/ai`                          | prepaid balance, x402 top-up, **settle and close** (wallet-signed `POST /v1/balance/close`), receipts                                                                                                                                                                                                                                                                                                                       | `aiState`, `aiTopup*`, `aiClose`                  |
| AI API keys                                      | `/agent/ai/keys`                     | wallet-signed (`cadre-auth-v1`) `GET /v1/keys` (every key of the account with created and last used times, never the secret; since 2026-10-20), `POST /v1/keys` and `DELETE /v1/keys/:id` through `/v1/openai`; key shown once; labels kept on this device                                                                                                                                                                  | `aiKeys`, `aiKeyCreate`, `aiKeyRevoke`            |
| Change password                                  | `/change-password`                   | proves the current password, re-encrypts the wallet's vault; imported keys re-encrypted with the previous ciphertext kept as `prev` until the new session key is live (`rekeyImportedBegin` / `Commit`, also run on every session key change)                                                                                                                                                                                  |                                                   |
| Export private key                               | `/export-key`                        | any account's 64-byte base58 key after the password (the derived session key must equal the live one)                                                                                                                                                                                                                                                                                                                       | `exportSecretKey`                                 |
| Approvals, onboarding, networks, settings sheets | as before                            | the network form gains "Cadre site URL"                                                                                                                                                                                                                                                                                                                                                                                     |                                                   |

Removed, and why:

| Removed                                                                                                                                                                                      | Why                                                                                                                                                                                                                                                                                                                                            |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Swap pair SOL -> "AI job (storefront)" (job spec fields, `open_order` + `buy_job` built in the wallet; engine `storefrontQuote`, `prepareStorefrontJob`, `storefrontBuy`, `storefrontOrder`) | The owner chose prepaid AI (SPEC 5.4, SYNTHESIS "do not build: token buy per request"); users buy inference on the AI gateway page. Approvals never used this path (site txs are decoded in `cadre-decode.ts`, which still names storefront and reserve programs); the Solana builders stay in `src/shared/cadre/solana` for the parity tests. |
| Post job (`/jobs/post`, job-spec fields, `putJobData`, `preparePostJob`, `postJob`)                                                                                                          | Posting raw matmul data has no natural buyer (SYNTHESIS); paid work arrives as gateway tickets. Job viewing stays, and evaluating replaces posting as the user action on jobs.                                                                                                                                                                 |
| "Post job" / "Buy with SOL" buttons on the Jobs tab                                                                                                                                          | Same; replaced by "Jobs I evaluate".                                                                                                                                                                                                                                                                                                           |
| Leftover test selectors (fund, mocked tokens, test app, requests, crypto asset files)                                                    | Nothing referenced them. `FundAccountBtn` became `BuyBtn` (`buy-cadre-btn`).                                                                                                                                                                                                                                                                   |

Only the persist migration still reads the wallet's old account index store.

## 8. Cadre town: social txs (2026-10-20, the Cadre repo SPEC 4.6)

Codecs for SetProfile (14), OperatorLink (15), Post (22), React (23) and Follow (24) in
`src/shared/cadre/chain/tx.ts`, the window.cadre JSON form and approval wording in
`chain/social.ts`; byte-checked against the Cadre repo `chain/agent-types/vectors/social.json`
(snapshot in fixtures/vectors). In-wallet actions (`background/cadre/town.ts`) use cadre-api's
unsigned builders and refuse to sign unless the built transaction says what the user typed:
the post text, kind and parent; each reaction, post and tip amount; each follow target and
direction; the profile name, handle and flags, and a `blob:` profile URI equal to its hash; no
thought reference or attachment on a user's own post; fee at most 0.01 CADRE. Approvals for
sites state the action in words (the post text, whom you follow, tip totals, "not refundable").

## 9. Security pass (2026-10-21, the Cadre repo docs/SECURITY-REVIEW.md W-1..W-12)

- Signing decode: chain kinds the wallet decodes are re-encoded from the decoded body before
  signing, so the bytes signed are exactly what the approval shows; kinds it cannot decode
  (RegisterModel 11, PostSegments 12, unassigned) and trailing bytes are refused.
- Solana approvals: System Assign, CreateAccount, TransferWithSeed, nonce withdraw/authorize,
  token CloseAccount and Burn are named with warnings; undecodable programs are listed; the
  simulated change of your SOL balance is shown (simulateTransaction, sigVerify off).
- Cadre site buys: the bought tokens must land in your own Token-2022 account and be paid from
  your own wSOL account (by position); only buy_exact_quote_in_v3 / PumpSwap v2 accepted.
- cadre-auth-v1: POST /v1/keys from a site that is not the network's Cadre site or API is refused
  before any popup; other gateway requests from foreign sites warn.
- Origin: dApp requests from the top frame only (content script all_frames false), events to
  frame 0; at most 3 pending approvals per origin; punycode hosts and plain http warned; hidden
  and bidi characters stripped from approval text.
- Auto-lock (new `idle` permission): 15 min of system idle or screen lock by default, Settings
  menu "Auto-lock" (5, 15, 60, 240 min, never); the service worker and open pages drop the phrase.
- Vault: unchanged and reviewed: The wallet's argon2id (32 MiB, t 44) key over PBKDF2-SHA512 100k,
  AES-128-CBC + HMAC-SHA256 with a fresh 16-byte salt per encryption; imported keys AES-256-GCM
  with a random 12-byte IV under sha256(namespace || session key).
