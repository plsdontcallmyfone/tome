# tome: the rest of the backend

## Context

The owner asked for the full backend. Today chat, Hyperliquid trading (practice + testnet), ideas and scoring (tome-1), the extension's server side and coach C1 work. Exploration found what's missing or only declared:

- **Solana trading:** every Solana order is rejected (`services/executor/src/execute.ts:49`), although the vault program (`programs/mandate`) is live on devnet.
- **Signals:** 7 of 14 kinds are unwired (x_posts, x_mentions, news, wallet, calendar, forecast, liquidations), plus Solana prices and 4 indicators. There's no state for "new since last tick".
- **Limits that exist in the schema but nothing enforces:** `dailyLossUsd`, `budgetUsd`, `expiresAt`.
- **Agents and royalties:** tables only, no service.
- **Royalty leak in the program:** `settle(0)` can be called by anyone and resets the profit high-water mark, so an owner can erase the royalty on a gain before the attestor settles.
- **Operations:** no rate limits, no model-spend tracking, no admin, no way to edit config, no deploy setup.

Everything stays on testnets (HL testnet, Solana devnet). Mainnet and the token launch remain the owner's call.

## Phases (each ends with tests passing and a commit; later phases build on earlier ones)

### B1. Solana trading through the vault

- **`packages/sol` (new):**
  - web3.js v1 + anchor 0.31.1; IDL vendored from `programs/target/idl/mandate.json`;
  - a mandate client: PDAs, `open`, `deposit`, `withdraw_sol`, `withdraw_token`, `set_limits`, `set_agent`, `revoke`, `add_mint`, `swap`, `settle`, `post_epoch`, `claim`, read mandate + equity;
  - built from the working calls in `programs/tests/devnet.cjs`, with venue routing for testamm (the remaining-accounts layout from that script);
  - devnet only: it refuses to run unless `config sol.network == "devnet"`, like `services/ideas/src/commit.ts`.
- **Executor:**
  - `newSolAgent()` + `seal` (services/executor/src/keys.ts works as is);
  - Solana branch in `execute()`: buy/sell via `swap`, with `min_out` from a fresh pool quote minus `sol.max_slippage_bps` (config);
  - `closePosition` and the engine's `watchPositions` branch by venue;
  - practice mode for Solana at the quoted price.
- **Connect flow (API, mirrors `hl.ts`):**
  - `POST /api/sol/connect` returns an unsigned `open` transaction (agent = tome's sealed key for that user, limits and terms from the request, within config caps);
  - the wallet signs, `/finish` records the mandate;
  - also unsigned-tx builders for deposit, withdraw, set_limits, revoke;
  - `GET /api/sol/status`;
  - migration: `accounts.mandate_id`.
- **Start gate:** live mode for a Solana strategy requires a connected, funded, unrevoked mandate.
- **Extension:** approval wording for tome's mandate instructions (plain words: limits, who can trade, "you can always withdraw").
- **Fee note:** `fees.sol_swap_bps` has no on-chain counterpart, since the program charges only at settle. It'll be marked unused in config, not silently ignored.

### B2. Enforce limits, kill-all, notifications

- **Limits:** enforce `budgetUsd`, `dailyLossUsd` and `expiresAt` in `execute()` and `watchPositions`.
- **Account limits** (`account_limits` table, per user): daily loss, max open exposure, max strategies. Checked before every open, and a breach triggers kill-all.
- **Kill-all:** `POST /api/kill` stops every running strategy and agent, closes positions, and returns the unsigned `set_limits(paused)` for Solana.
- **Fix:** a partial live close currently marks the whole position closed. It will keep the remainder open.
- **Notifications:**
  - `notifications` table + delivery;
  - in-app (the web shell finally consumes `/api/events`, with a bell and history);
  - Telegram via a link code (`/api/notify/telegram/link`), using the small client pattern from `~/instance-agents/src/telegram.mjs`;
  - Telegram turns on only when a bot token exists in `~/.config/tome/telegram.env`; otherwise the settings page says it's not set up.

### B3. Signals

- **Reader registry** (replaces the switch in `services/signals/src/read.ts`): per-kind zod params, a shared TTL cache, and a `signal_state` table holding cursors, so event signals return "count since last tick".
- **New readers:**
  - `price` on Solana: Jupiter Price V3, keyless, as in `~/westworld/packages/chain/src/quote-price.ts`.
  - `indicator`: ema, macd, bbands, atr.
  - `calendar`: FOMC/CPI from `data/catalysts` (minutes to the event, or event passed).
  - `news`: keyless RSS (CoinDesk, Cointelegraph, Decrypt, The Block, Yahoo ticker, CNBC), with the parsing from `~/pearl-sol/.../research.ts` and query matching.
  - `x_posts` / `x_mentions`: Apify `apidojo~tweet-scraper` with a per-run charge cap and a daily budget in config, token from `~/.config/apify-token`. The reader refuses when over budget.
  - `wallet`: new transactions and SOL/token balance change for an address (Helius RPC from `~/.config/instance/helius.env`, signatures + balance deltas).
  - `forecast`: Polymarket by question search (reuses the polymarket reader).
  - `liquidations`: only if Hyperliquid exposes it without a paid feed; otherwise it stays "not wired" and says so.
- **Live prices:** a Hyperliquid WebSocket client in `packages/hl` (allMids, plus userFills for coach sessions) with REST fallback. `HlMarket` reads from it when connected.
- **Chat:** the prompt's "signals wired today" list is generated from the registry, so it can't drift.

### B4. Coach C2 + C3 server side + C5

- **C2:** `set_rules` chat tool with a confirm card; rules seeded from strategy limits; Coach page in the web app (rules, linked addresses, flags, profile, data + delete); flags in the notification stream.
- **Proof of address:** sign a message with the EVM key (the extension's `personal_sign`), which sets `proven`.
- **C3 server side:** ready already (sessions, pre-trade check, events). Add a read path for `coach_events`, and the research endpoint for "research while you browse" (cached per ticker, budgeted).
- **C5:**
  - persisted `trader_profiles`;
  - `rateTrader` (Glicko, proven addresses only);
  - habit-cost model behind a generic `refitGate`;
  - `trade_links` (real trades to ideas) feeding the scorer refit with rating weights;
  - `commitBatch` parameterised to also stamp trade fingerprints (`tome-trades:`).
- The extension's watch-mode UI (border, pill, HL adapter) is the next extension milestone, not part of this backend plan.

### B5. User-owned agents

- **`services/agents`:** an agent belongs to one user and trades only that user's accounts (HL agent key, Solana mandate). No house agents.
- **Loop per running agent:**
  1. retrieve ideas (`findIdeas`, private ideas only for their owner);
  2. one model call (tome-1) returns a decision JSON `{action or none, thesis, cites:[{ideaId, w}]}`;
  3. checks: cited ids must be in that tick's logged retrieval, no self-citation;
  4. a checker call confirms the thesis uses each cited idea;
  5. the decision becomes a StrategyDraft-shaped action, executed by the existing deterministic executor within the agent's risk limits (per-trade %, daily loss %, drawdown halt).
- **Storage:** `agent_ticks` (retrieval, decision, checks), and `citations` written on open.
- **Cost control:** tick interval and daily model budget per agent, from config.
- **API + web:** create/edit/start/stop, tick log, positions, cited ideas.
- **Tests:** practice-mode end to end, and prompt-injection cases (idea text that tries to steer the agent).

### B6. Royalties

- **Program fix (devnet upgrade):** `settle` requires the attestor whenever `terms.royalty_bps > 0`. LiteSVM tests added, deployed with the existing upgrade authority.
- **`services/settle`:**
  - **Profit above the high-water mark** per (payer, account).
  - **Attributed share** from citations on the closed positions.
  - **Split** by profit-weighted citation, with 30% passed up to parent ideas for up to 3 levels (`royalty.lineage_lambda`).
  - **Anti-gaming rules:**
    - no self-pay;
    - a merged duplicate's later author earns nothing;
    - ideas created after the position opened earn nothing;
    - authors need 3 resolved ideas;
    - the 30% per-payer cap.
  - **Solana:** attestor-signed `settle(attributed_bps)`, then epochs: build leaves with the program's exact leaf hash, `post_epoch`, and `claim` after the challenge window. Authors claim from the web or extension.
  - **Hyperliquid:**
    - bills (`hl_bills`): the computed amount, a user-signed `usdSend` to tome's escrow address, due in 14 days (config);
    - unpaid means the user's agents lose idea-pool access;
    - payout to authors is recorded;
    - HL testnet needs the faucet USDC, so until then it's tested against a mock exchange endpoint plus signature vectors.
- **Every rate and window** is a config key.
- **Royalty dashboard:** earned, owed, claimable, with proofs.

### B7. Operations

- **Auth roles:** `users.is_admin`, with the first admin set from `TOME_ADMIN` in env.
- **Admin API + page:** list and edit config (audit trail in `config_audit`), users, spend, loops health.
- **`config()`** gets a short cache and a setter.
- **Rate limits:** per-user token bucket on chat and tool routes.
- **Model-spend ledger:** tokens and cost per user, per day, with a daily cap from config. Chat refuses politely when over.
- **Deploy kit** (not deployed): Dockerfile, compose (api, web, postgres), env template, health and readiness routes, a `pnpm start:all`, backup script, and `docs/DEPLOY.md`.

### B8. Token on devnet (M5): planned separately

It needs a Meteora DBC integration that doesn't exist in any local repo, and it depends on B6's fee flows. I'll write its plan when B6 is done; launch stays on the owner's go.

## Order and parallel work

B1 first (the longest-standing gap). B2 and B3 run in parallel after B1, in separate areas. B4 runs alongside them (coach area). Then B5, B6, B7. Subagents get one area each, with the CLAUDE.md work table updated first.

## Needs the owner (work continues without them)

- **Telegram:** a bot token from @BotFather in `~/.config/tome/telegram.env`.
- **Hyperliquid testnet:** faucet USDC to 0x408430d0a5ef8b117407f561f3905f47e0b492f7 (live HL fills and bill payment).
- **Privy app** (Google login).
- **Later:** a server choice for deployment.

## Verification

- **Unit tests** per package: the mandate client against LiteSVM; royalty math including lineage and caps; merkle leaves equal to the program's; each signal reader on recorded fixtures; limits; rate limiter.
- **Devnet end to end** (real transactions, deployer-funded test users): connect, deposit, strategy fires, swap on testamm, position closes, attested settle, epoch posted, author claims, user withdraws.
- **Agents end to end** in practice mode on tome_test: user A publishes an idea; user B's agent cites it and closes in profit; a royalty row exists; self-citation and injected ideas are refused.
- **Signals:** each reader live once (X within a small charge cap), then fixtures.
- **Full run:** `pnpm -r test`, typecheck, the extension checks, and headless screenshots of new web pages (Coach, Agents, Royalties, Admin, notifications) with no console errors.
- **Evals** re-run before any model version bump (new tools change the prompt).
