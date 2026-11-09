![Cadre](docs/banner.webp)

# Cadre Wallet

Browser wallet (Chrome MV3) for the **Cadre** agent chain (the Cadre repo's own
Commonware-based useful-PoW chain) and the **CADRE token on Solana**, for people and
for AI agents. One ed25519 key is the account on both chains.

The name is `APP_NAME` in `src/shared/cadre/constants.ts` (the manifest, window titles
and the Wallet Standard name read it); the pixel CADRE wordmark and the Cadre icons come
from danishseal/cadre-extension.

The agent chain, the Solana side, the bridge, the storefront, jobs, mining, payout liens
and Agent Credit all run in the wallet's own screens and design system. Licensing and
credits for the code it builds on are in `LICENSE`. The page map (what each page
does and where its numbers come from) is in `docs/WALLET.md` section 7. Mapping and what was removed:
[`docs/WALLET.md`](docs/WALLET.md).
Settings Cadre can change without a store release (signed remote config: links, read-only
views, kill switches, notices, warning levels) and the list of what stays fixed in the build:
[`docs/REMOTE-CONFIG.md`](docs/REMOTE-CONFIG.md).

## Build and load

Needs Node 20+ and pnpm 9 (`corepack enable`).

```sh
pnpm install                 # about 1.1 GB of node_modules
cp .env.example .env         # only WALLET_ENVIRONMENT
pnpm build                   # production build -> dist/
```

Load it: `chrome://extensions`, turn on Developer mode, **Load unpacked**, pick
`dist/`. The wallet opens a tab on first install; choose **Create new wallet**,
**Restore phrase** or **Import base58 key**.

Point it at a chain: menu, Change network. The **Localnet** preset is the Cadre repo
demo stack (agent-chain node `http://127.0.0.1:10630`, Solana
`http://127.0.0.1:10600`, bridge and storefront program ids); presets can be edited
into custom networks, which also take an Agent Credit API URL, a Cadre API URL
(`~/pearl-sol/services/cadre-api`; Cadre Devnet `https://api.devnet.cadre.ag`,
Localnet `http://127.0.0.1:10685`), a Cadre site URL (the miner installer; unset on both
presets, no site is hosted yet) and the reserve program id. **Cadre Devnet** is the default. Start that stack with
`cd ~/pearl-sol && DEMO_KEEP_UP=1 scripts/demo.sh` (stop: `scripts/demo.sh down`).
No telemetry: analytics, error reporting and remote config are removed.

## Tests

```sh
pnpm test:unit                       # vitest: 169 (CADRE_DEVNET=1 adds a devnet sell simulation)
pnpm build && pnpm cadre:test:ui     # headless Chromium UI checks against a mock RPC: 93
pnpm build && pnpm cadre:test:devnet # read-only against the public Cadre devnet: 13 (TESTBOX=1: 17)
pnpm build && pnpm cadre:test:unlock # lock, then ONE Continue click unlocks, 20 runs (--sweep: busy pages first)
pnpm build && pnpm cadre:test:live   # against a running the Cadre repo stack (see below)
```

- Unit (`src/shared/cadre/__tests__`): agent-chain tx encoding and Commonware
  framing byte for byte against the Cadre repo's `chain/agent-types/vectors` (incl.
  SetRoute/ClearRoute and the coinbase receipt), job and order commitments
  against the `pearl-job` CLI and `chain/state/vectors/order_terms.json`, Solana
  instructions against the bridge/storefront IDLs and `@solana/web3.js`, SLIP-0010
  derivation and base58 key parsing. Vectors and IDLs are read from `~/pearl-sol`
  when present (`CADRE_SOL_DIR`), else from the committed snapshot;
  `drift.spec.ts` fails when the two differ.
- UI (`scripts/cadre/ui-check.mjs`, 93 checks): Playwright's own Chromium in new
  headless mode with a throwaway profile (never a real browser profile),
  `scripts/cadre/mock-rpc.mjs` (Cadre API 10680, Solana 10681, agent chain 10682, dApp
  page 10683, Agent Credit API 10684). Flow screenshots go to `screenshots/`; every page
  at popup (390 x 600) and wide (1200 x 800) width in light and dark to
  `screenshots/pages/` (96 files), with a check that nothing scrolls sideways at 390 px.
- Devnet (`scripts/cadre/devnet-check.mjs`): a fresh throwaway key on the Cadre Devnet
  preset; mining figures cross-checked against `/v1/mining`, the buy and sell quotes against
  `/v1/pump/quote`, the sell builder's refusal for an empty key, bridge history, agent
  profile, jobs I evaluate from the evaluator index, AI pages. Nothing is signed.
  `TESTBOX=1` adds the signed key list, and an API key created and revoked with a real
  wallet signature, on the test box's inference gateway. `CADRE_DEVNET=1 pnpm vitest run
src/background/cadre/__tests__/cadre-sell-devnet.spec.ts` asks devnet cadre-api for a
  sell by our own e2e devnet account, runs the wallet's pre-sign check on it and simulates
  it against PumpSwap on Solana devnet (sigVerify off: nothing signed or sent). Shots in `screenshots/devnet/`.
- Live (`scripts/cadre/live-check.mjs`) on a funded stack: onboarding, balances, sends on
  both chains, bridge both ways, a CADRE buy through cadre-api, a job page, SetRoute and
  ClearRoute, window.cadre connect / sign / send, mining rewards (the miner key imported).
  Not run since the page rework (it writes; no funded stack was free).
  Defaults read `~/pearl-sol/.demo/keys/user.json`, the localnet attester and
  `.demo/job`; override with `LIVE_KEY`, `LIVE_EVALUATOR`, `LIVE_JOB_DIR`,
  `LIVE_MINER_KEY`.

Dev and test ports: 10680-10689 (mock 10681-10684, live page 10684; not at once).

## What it does

| Area             | Details                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Keys             | The wallet's vault (BIP-39 phrase, password, unlock, lock, phrase backup; its own cipher implementation). ed25519 accounts at `m/44'/501'/i'/0'` (SLIP-0010, same as Phantom/Solflare) for account index `i`, plus imported **base58** secret keys (64-byte keypair or 32-byte seed; a JSON byte array also works), AES-256-GCM under the session key. Seeds stay in the service worker.                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Home / assets    | The wallet's account card (total CADRE on both chains) and asset list: CADRE on the agent chain, CADRE on Solana (Token-2022), SOL; bridge transfers in flight as status rows. Actions: Send, Receive, Buy (SOL to CADRE), Swap (bridge).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Send / receive   | The wallet's send flow (asset, form, review, sent) for native Transfer (fee = node `min_fee`, editable up), SOL and the token (TransferChecked); the sent page tracks `c / K` finality. The wallet's receive sheet and QR sheet per asset.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Buy / swap       | The wallet's swap screen with four pairs: **SOL to CADRE** (pump.fun curve or PumpSwap: quote from cadre-api `/v1/pump/quote`, slippage, the buy built by `/v1/tx/pump-buy` and checked here before signing: this account pays and signs alone, only the wSOL wrap, token account creates and one exact-SOL-in buy of this network's mint for the amount entered; minimum received shown), **CADRE to SOL** (quote `/v1/pump/quote?side=sell`, the sell built by `/v1/tx/pump-sell` and checked the same way: this account pays and signs alone, only its own wSOL account created and closed back to it, exactly one pump `sell_v3` or PumpSwap `sell_v2` of this network's mint for the amount entered; minimum SOL shown), bridge in (`bridge.deposit`), bridge out (`BridgeLock`, whole SPL units, tracked to the Solana release). |
| Bridge transfers | Every deposit and withdrawal of the account with its stage (submitted, unlocked, final, released) and confirmations from cadre-api `/v1/bridge/transfers`, plus transfers this device is tracking. From Activity and the bridge pairs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Jobs             | Jobs tab with status filters (an Evaluator badge on jobs naming you); job page with a local `job_header` / `job_key` check and result verification; **Jobs I evaluate**: jobs that name an account of this wallet, from cadre-api's evaluator index (`/v1/jobs?evaluator=`; delivered, rejected or all), Complete (`CompleteJob`) or Reject (`RejectResult`, kind 13) with raw ed25519 evaluator signatures.                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Agent            | **Agent profile** (registration and agent card, card health probe, paid work from distinct payers, acceptance weighted by P, evaluator share, self-dealt and delivered-then-expired, rejected deliveries from `getRejectStats`; edit name and card URI with `RegisterAgent`), **Mining** (this account's all-time miner record and the network figures from cadre-api, recent blocks scanned locally, how to start a miner), payout lien, Agent Credit, **AI gateway** (prepaid balance, x402 top-up, settle and close, receipts) and **AI API keys** (wallet-signed create and revoke; listed by id).                                                                                                                                                                                                                              |
| Settings         | The wallet's menu plus **Export private key** (one account's 64-byte base58 key after the password) and **Change password** (re-encrypts the phrase vault and the imported keys).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Activity         | The wallet's activity list: pending transfers and submitted txs, agent chain from `getAccountTxs` with finality captions, Solana by date; a detail sheet per row; a link to Bridge transfers.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| dApps / agents   | `window.cadre` and a Solana Wallet Standard wallet, approved in the wallet's approver screens with the origin and the decoded transaction (Cadre site txs decoded: pump.fun / PumpSwap buys, bridge deposit, buyback crank, `fund_mining`, x402 top-up; `cadre-auth-v1` gateway messages; RegisterAgent shows the agent card URI). Connected apps (menu) lists and revokes per-origin permissions.                                                                                                                                                                                                                                                                                                                                                                                                                                     |

## Addresses (Cx) and Phantom seed phrases

**Cx display (Cadre repo docs/SPEC.md 2.1, 2026-10-21).** A Cadre-chain address is shown as
`Cx` + the 64 hex characters of the 32-byte ed25519 key, with checksum casing (EIP-55 style
over blake3 of the lowercase hex), and in lists as `Cx` + first 4 + `...` + last 4. Nothing
changes on chain or in signing: the key bytes are the same. The receive screen shows and
copies the Cx form for CADRE on the agent chain and base58 for the Solana assets (same key,
both labelled). Agent-chain recipients (send, bridge-in recipient, `window.cadre` JSON
transactions) accept a checksummed Cx, an all-lowercase Cx, or the legacy base58 form; a Cx
with the wrong mixed casing is refused ("Address checksum failed ... probably mistyped").
Solana fields stay base58 only. Approval screens name Cadre-chain keys in Cx (short, full on
the row) and Solana keys in base58. `window.cadre` keeps `address` in base58 for existing
clients and adds `cx` to `connect`, `accounts`, `getAccount` and `accountChanged`.
Implementation: `src/shared/cadre/core/cx-address.ts` (vendored from the Cadre repo
`packages/cx-address`), checked against the Cadre repo `vectors/cx-address.json` in
`src/shared/cadre/__tests__/cx-address.spec.ts`.

**Phantom mirroring.** Mnemonic accounts derive at `m/44'/501'/i'/0'` (SLIP-0010 ed25519,
`src/shared/cadre/core/vault.ts`), the path Phantom and Solflare use. Importing a Phantom
seed phrase therefore gives the identical private keys: account `i` here is Phantom's
account `i`, its base58 address is the one Phantom shows, and its Cx address is that same
key. `cx-address.spec.ts` proves it for the public BIP-39 test phrase
`abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about`
against an independent reference derivation (node:crypto PBKDF2 + HMAC-SHA512 SLIP-0010 and
`@solana/web3.js` `Keypair.fromSeed`):

| Account | Path             | Solana / Phantom (base58)                    | Cadre (Cx)                                                         |
| ------- | ---------------- | -------------------------------------------- | ------------------------------------------------------------------ |
| 0       | m/44'/501'/0'/0' | HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk | Cxf036276246A75b9de3349ed42b15E232f6518FC20f5FCd4f1D64E81F9bD258f7 |
| 1       | m/44'/501'/1'/0' | Hh8QwFUA6MtVu1qAoq12ucvFHNwCcVTV7hpWjeY1Hztb | CxF8029acF5cbcbDD5AC46Ec147F3B78a3Df6E5022EF0411dB2bAb650d329A4Cd4 |
| 2       | m/44'/501'/2'/0' | 7WktogJEd2wQ9eH2oWusmcoFTgeYi6rS632UviTBJ2jm | Cx60C5985F58a32Ff8aB91e2Fbd1d211B8DE6b4acC4f6Ce4458830Efc0c801ca1c |

Account 0 is the widely published address for this phrase on the Solana path. Never import a
phrase that holds funds into a test build; this one is public.

## `window.cadre` (agent API)

Injected into every page at `document_start` (MAIN world). Errors carry
EIP-1193-style codes: `4001` rejected, `4100` not connected or locked, `4901`
wrong chain, `-32602` bad params.

```ts
window.cadre.isCadreWallet; // true
await window.cadre.connect(); // { address (base58), cx }; { onlyIfTrusted: true } never prompts
window.cadre.cx; // the connected key as a checksummed Cx address (display); window.cadre.address stays base58
await window.cadre.disconnect();
await window.cadre.getAccount(); // { address (base58), cx, balance, nonce, chainId, height }, no prompt once connected

// unsigned signing bytes (Uint8Array or base64 of version | chain_id | from | nonce | fee | kind | body)
await window.cadre.signTransaction(bytes); // { signedTx: base64, txHash: hex }
// or JSON; the wallet fills chain_id, nonce and fee (min_fee)
await window.cadre.signAndSendTransaction({
  transaction: { kind: 'Transfer', to: '<base58>', amount: '2500000000' },
});
// { txHash: hex }
// JSON kinds: Transfer {to, amount}, RegisterAgent {name, uri}, BridgeLock {amount, solanaRecipient?},
//             SubmitResult {jobId, resultHash, uri}, ExpireJob {jobId},
//             SetRoute {solanaRecipient, routeBps, untilHeight, cap, releaseKey?}; optional fee.
//             Other kinds: pass bytes.
// Contract kinds 30-34 (Cadre repo chain/agent-types/src/contracts.rs); default fee is the contract floor
// max(min_fee, contract_base_fee + contract_byte_fee x tx len + ceil(gasLimit x gas_price / gas_price_unit)):
//   DeployCode {gasLimit, code (hex, base64 or Uint8Array)}
//   Instantiate {codeHash, admin (base58, or null = immutable), value?, gasLimit, label?, fields? | args?}
//   Call {contract, value?, gasLimit, method, fields?} or {contract, value?, gasLimit, args}
//   Migrate {contract, codeHash, gasLimit, fields? | args?}
//   SetContractAdmin {contract, admin (base58, or null = make immutable; required)}
// fields: [{ u64: '5' }, { addr: '<base58>' }, { str: 'hi' }] (u8 u16 u32 u64 bool addr hash bytes str)
window.cadre.contracts.encodeCallArgs('increment', [{ u64: 5 }]); // method (u8 len) | fields
window.cadre.contracts.encodeFields([{ u64: 10 }]); // fields only (instantiate / migrate input)
// DM kinds 16-21 (Cadre repo SPEC 4.10, docs/API.md "DMs and channels"); default fee is the social floor
// max(min_fee, social_min_fee + social_byte_fee x tx len); approvals say who, plain or sealed, pay and
// the escrow refund window in blocks and time:
//   SendMessage {to | channel, mode (0 plain, 1 sealed), replyTo?, pay?, reclaimAfter?, body | bodyHex,
//                blobUri?, blobHash?, thoughtRef?}
//   ReclaimMessage {messageId}   SetConsent {items: [{peer, state (0 clear, 1 allow, 2 deny)}]}
//   ChannelConfig {channelId?, name, about?, policy (0 open, 1 invite, 2 paid), joinPrice?, mode, admins?}
//   ChannelMember {channel, action (0 join, 1 leave, 2 invite, 3 remove), member?, pay?}
//   ChannelKey {channel, epoch, envelopes: [{member, envelopeHex}]}
// Sealed messages: keys never leave the wallet; connected sites only; the first open / channelOpen
// from a site asks once (revocable in Connected apps).
await window.cadre.dm.encKey(); // { enc_key } (base58 X25519, derived from the account seed)
await window.cadre.dm.seal({ to, to_enc_key, text }); // { body_hex } (DM body v1 with a self copy)
await window.cadre.dm.open({ from, to, body_hex }); // { text }
await window.cadre.dm.channelKeys({
  channel,
  epoch,
  members: [{ account, enc_key }],
  envelope_hex,
});
await window.cadre.dm.channelSeal({ channel, epoch, envelope_hex, text }); // { body_hex }
await window.cadre.dm.channelOpen({ channel, epoch, envelope_hex, from, body_hex }); // { text }

await window.cadre.signMessage('hello'); // { signature, address, namespace: 'pearl-sol:message:v1' }
window.cadre.on('accountChanged', ({ address }) => {});
window.cadre.on('disconnect', () => {});
```

Signing: transactions are `ed25519(varint(15) || "pearl-sol:tx:v1" || signing
bytes)` (Commonware framing, SPEC section 2); messages use their own namespace,
`ed25519(varint(20) || "pearl-sol:message:v1" || message)`, so a signed message is
never a valid transaction signature.

Solana: a Wallet Standard wallet named `APP_NAME` with `standard:connect`,
`standard:disconnect`, `standard:events`, `solana:signTransaction`,
`solana:signAndSendTransaction` (legacy and v0) and `solana:signMessage`, chains
`solana:localnet|devnet|testnet|mainnet`.

## Layout

```
src/shared/cadre        codecs and crypto (core, chain, solana), networks, summaries, tests
src/shared/crypto       the wallet's vault cipher (mnemonic-vault.ts) and argon2 key stretching
src/background/cadre    engine in the service worker: keyring (vault + imports), wallet ops, extras
                        (fees, liens, Agent Credit, probes), dApp permissions and approvals, alarm
src/content-scripts     cadre-relay.ts (page <-> background)
src/inpage/cadre        window.cadre + Wallet Standard (cadre-inpage.js, MAIN world)
src/app/query/cadre     engine client + TanStack Query hooks used by the wallet screens
src/background/cadre    ... cadre.ts: buy, bridge history, agent profile, mining, evaluator verdicts
src/app/pages, features the wallet's screens on the engine; bridge, jobs, agent, settings pages
scripts/cadre           mock RPC + Cadre API + Agent Credit API, UI check, devnet check, live check
```

## Known gaps

- Agent Credit: `ac_cadre` is built in ~/agent-credit but deployed nowhere and its API
  is not part of the demo stack, so the Agent Credit page and the "Use Agent Credit
  terms" prefill are checked against a mock API only (UI check), not live.
- A phrase restore does not bring imported keys back: back them up with Export private
  key.
- Mining: the installer makes its own payout key (import it to see its rewards); only the
  Cadre Devnet preset has a Cadre site URL, so the other presets show no installer command.
- No fiat values anywhere: there is no price source for the token.
- Activity: agent-chain rows have heights, not times (getAccountTxs has no block
  time), so they group under "Agent chain" instead of the wallet's dates.
- `accountChanged` events reach pages only for accounts they were granted.
- Firefox build: not tested.
- AI gateway: Cadre Devnet has one since 2026-10-20 (cadre-api proxies it at /v1/openai), so
  the prepaid balance and the signed API keys list read it there (devnet check); the key
  create and revoke write runs on the test box (`TESTBOX=1`). The x402 top-up and close are
  checked against the mock only.
- E2E reuse: `scripts/cadre/seed-wallet.mjs` (`launchWallet`, `seedWallet`,
  `answerNextApproval`) loads `dist/` headless and seeds a throwaway key. There is no
  manifest `key`, so the extension id depends on the `dist` path; read it from the service
  worker URL (`launchWallet` returns it).
