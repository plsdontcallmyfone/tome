# tome: chat for trade ideas, your own agents, paid ideas, and a browser extension

## Context

Weft (weft.fi) proved there is demand for "say the trade, an agent runs it from your wallet". It shipped daily, did $5M of Papertrade volume in a day, then died nine days in (token price and "one bad actor") and sold its code to AfterHoursDAO. Catalyst (catalyst.app, $30M Sequoia seed, live since Oct 8) does the same thing as a chat that answers with live cards: X posts, top traders, forecasts. It then turns the idea into a visible Signal → Trigger → Action chain with live status (Checking / Met / Filled). Its terms forbid training on chats.

tome replicates that core and adds the missing layer: **ideas are an asset.**
- Sign in with Google (Privy creates the wallets) or with our extension wallet. Then chat about markets, or create your own agent.
- Toggle "use my chats for training data". Opted-in chats are distilled into scored ideas, public or private per idea.
- Other users' agents trade on those ideas. When one profits, the idea's author gets a share of that agent owner's profit.
- Every agent belongs to a user and trades only that user's money. There are no house agents.
- For every idea the system finds the fastest horse: the instrument with the most move, the soonest payoff and the best reward for the risk.
- A browser extension (Claude-in-Chrome style side panel) carries the same chat, plus a wallet. You can connect or generate Hyperliquid and on-chain accounts, manage funds and manage connected apps.
- Weft-style token: fees buy it back.

Owner decisions: anyone creates agents, with their own money only. Token yes, launched only on the owner's go. Testnets first (Hyperliquid testnet + Solana devnet), working end to end with real state. Visibility is chosen per idea. Folder `~/tome`.

## Architecture

Monorepo `~/tome` (pnpm workspaces, TypeScript, Postgres). Ports block 12200-12249, checked with `lsof` before binding.

**apps/web** (Next 16, React 19, Geist, tokens from `~/cadre-web`)
- **Chat with generative cards**, Catalyst pattern. Cards: post list, trader table, forecast gauge, price chart, quote, strategy chain.
- **Strategy view:** vertical Signal → Trigger → Action chain with live state. Edit any step by saying it.
- **Other pages:** ideas feed, idea page (score breakdown, paper-trade result, who traded it, royalties earned), agents (create, fund, mandate and limits, kill switch), leaderboards (ideas, authors, agents), profile, settings (training toggle, Telegram, limits, connected accounts).
- Feed and leaderboard logic ported from `~/units/packages/core/src/{feed,social,leaderboard}.ts`; screens from `~/cadre-web/components/{trading,strategies,feed,profile,standings,practice}.tsx`.

**packages/ui-chat:** the chat and card components, shared by web and extension so they look and behave the same.

**apps/extension** (Chrome MV3, side panel + popup)
- Side panel = the same chat (`ui-chat`), talking to our API. No remote code; all model calls go through the backend.
- Wallet = fork of `~/cadre-extension-rebuild` (Leather fork, MIT, Hiro notice kept). It already has the vault (create, restore, import base58), Solana Wallet Standard injection, connected-apps permissions, and approval screens that decode transactions. We strip the Cadre agent chain, jobs, town and DMs.
- Add an EVM keyring (secp256k1, `m/44'/60'/0'/0/i`), an EIP-1193 + EIP-6963 provider, and EIP-712 signing. This covers Hyperliquid's approveAgent, approveBuilderFee and usdSend.
- **Accounts:** "Generate" makes a new Solana + EVM pair in the vault. "Import" takes a phrase or key. "Connect Privy" lets a Google user see their tome accounts in the panel.
- **Hyperliquid tab:** balances and positions, approve or revoke the tome agent key, deposit and withdraw.
- **Base confirmed by the owner:** the Leather fork. Borrow from MIT/Apache sources where useful: Rabby's provider injection, connected-site permissions and its Hyperliquid perps SDK code, Brow's approval and timeline pattern for confirming trades, and Nanobrowser's side-panel wiring.
- **Key libraries:** `@noble/curves` and `@scure/bip32` for keys, viem `signTypedData` for EIP-712.
- **Privy in the extension:** follow Privy's Chrome extension recipe. Google login opens in its own window, CAPTCHA and Telegram login are off (remote-code rule), and the `identity` permission is required.
- **Chrome Web Store rules:** no remote code, a single stated purpose ("AI trading assistant and wallet"), and no prediction markets inside the extension. HIP-4 and Polymarket stay on the web app only.

**services/api** (Node)
- Auth via Privy tokens (`~/instance-network/packages/http-service/privy-auth.mjs`).
- Chat orchestration: Claude tool use, streaming cards.
- REST/WS for web and extension.

**services/compiler:** thesis text → strategy graph JSON (signals, triggers, actions, limits) → plain-English readback. Nothing runs until the user presses start.

**services/signals**
- Hyperliquid websocket prices, funding, open interest and liquidations (new).
- Macro and news via `~/bankroll/services/agentdriver/src/world.ts`.
- X accounts and mentions via Apify (`~/x-agents/src/news.mjs` pattern).
- Polymarket odds, wallet follows (Solana RPC), the calendar (earnings, central banks), and forecasts (LLM odds updated on news, Catalyst-style).

**services/engine:** evaluates every running strategy each 15-30 s. A trade happens only when every trigger is true. Every evaluation is stored, so the UI can say "why it hasn't traded yet".

**services/executor:** deterministic, never takes raw instructions from the model.
- **Hyperliquid:** `~/bankroll/scripts/hyperliquid/lib/` (signing verified against SDK vectors, `assertAgentMaySend`). Each user gets one named agent key, stored encrypted, re-approved before the 180-day expiry. Builder code at 0.1% on perps and 1% on spot.
- **Solana:** mandate vault swaps via Jupiter (`~/westworld/packages/chain/src/swap.ts`, `~/levpad/app/src/lib/jupiter.ts`).

**services/agents:** user-owned autonomous agents.
- Loop from `~/bankroll/services/agentdriver/src/decide.ts` and `~/pearl-sol/services/swarm/trading/src/brain.ts`: a paid model call sets the plan, then the deterministic executor trades within the owner's limits.
- Retrieves from the idea pool and must cite idea IDs.
- Risk halts (1%/trade, 2% daily, 10% drawdown) restored from `~/units` git `9e9c50a^:packages/trader`.

**services/ideas:** distill → commit → score → expression engine → paper trade → rating. Detail below.

**services/settle:** royalties and epoch rewards.

**services/indexer:** fills, positions, PnL, Postgres. Pattern from `~/bankroll/services/indexer`.

**programs/mandate:** fork of `~/pearl-sol/token/programs/mandate`.
- Add Jupiter as a venue (allowlisted program, quote check).
- Add `Terms.royalty_bps`, which the user signs when opening, capped at `MAX_ROYALTY_BPS`.
- Add `settle_v2`: after the performance fee, it moves the royalty to a `RoyaltyDistributor` PDA with a merkle root of (author, amount) and a 48 h challenge window.
- The user can always withdraw. The agent key can only swap.

**Wallets**
- **Google users:** Privy embedded EVM + Solana wallets. The user signs approveAgent, approveBuilderFee and the mandate open from the client once.
- **Extension users:** sign the same three with their own vault.

**Token:** Meteora DBC on devnet for testing, 100% on the curve, launch buy burned. Fee split and buybacks are admin-editable. Mainnet only on the owner's go.

## Idea scoring, attribution and rewards

**Idea schema:**
- thesis
- causal mechanism steps
- catalysts (type from a fixed taxonomy, date or window, how to confirm)
- instruments, direction, horizon, invalidation, target, confidence
- abstraction (trade or principle)
- parents, content hash, embedding, scorer version

Figures not found in the chat or source data are stripped (`~/x-agents/src/guards.mjs` `unsupportedFigures`).

**Priority:** hashes are batched into a merkle root and written to a Solana memo every 60 s. The batch slot is the idea's timestamp.

**Dedupe:**
- cosine ≥ 0.92 with the same direction and catalyst: merges into the earlier idea, and the later author gets no royalties.
- 0.80 to 0.92 and adds something: becomes a child with a lineage weight.

**Quality before the outcome (Q):** three judges from different model providers score seven items from 0 to 4:
1. falsifiability
2. causal depth
3. catalyst identification
4. abstraction
5. novelty (1 minus the closest match in the pool)
6. internal consistency
7. expression quality (did it name a fast horse)

Score is the median per item, combined with weights. The idea text goes to judges as quoted data in a delimited block. A judge whose score disagrees with a 60-idea hand-labelled gold set is benched.

**Outcome (P):** every idea becomes a paper trade, whether or not anyone trades it.
- It enters at the commit time plus modelled slippage (`~/pearl-sol/services/swarm/strategies/src/sim.ts`), stops at invalidation, takes profit at target, and exits at the horizon.
- Excess return per unit of risk is measured against a benchmark (BTC, SPX perp or SOL).
- Brier skill is scored on the stated confidence.
- No invalidation or no horizon means zero forecast credit, so vague hedged ideas cannot farm score.
- A principle scores as the shrunk mean of its instantiations.

**Composite:** S = α·Q + (1 − α)·P, with α = 3/(3 + resolved count). New ideas lean on quality and proven ones lean on results. Authors get a Glicko-2 rating, shown as μ − 2σ so lucky streaks don't count. Losses that `analyzer.ts` VARIANCE marks as "a good bet that lost" count half.

**Expression engine (fastest horse)**
- Candidates: Hyperliquid perps (crypto, stocks, forex, commodities), HIP-4 prediction markets and Jupiter spot. Options come later.
- For each candidate it estimates: expected move if right (event-study beta for catalyst type × instrument, shrunk to a prior), time to payoff, loss at invalidation including slippage at size, carry, leverage, and convexity.
- Score: speed × (p·move − (1−p)·loss − carry − slippage) / loss.
- Liquidity filter: depth at 2% must be at least 5× the intended size.
- Output: a ranked table with every number, plus a ¼-Kelly size capped by the user's limits.
- Grading: regret against the best candidate after the fact, so the engine itself is scored. An author who named a top-quartile instrument gets a bonus.

**Gets better over time:** a monthly refit regresses outcomes on the rubric items and features with a time-split holdout. New weights or prompts ship only if holdout rank correlation improves by at least 0.02. Every score stores its scorer version, and history is never silently rewritten. Event-study betas update on every resolution. Retrieval ranks ideas by similarity × score × freshness, and 10% of slots go to promising new ideas so newcomers get tested.

**Attribution and royalties**
- An agent's decision JSON carries `cites: [{idea_id, w}]`. Each cited ID must appear in that tick's logged retrieval, and a checker confirms the thesis actually uses it.
- No self-citation. Private ideas are only visible to their owner's agents.
- Royalty = profit above the high-water mark × `royalty_bps` (default 10%, admin-editable, user-signed, cap 20%) × the attributed share. It is split across cited ideas by their profit-weighted citation, and 30% passes up to parent ideas, up to 3 levels.
- **Solana:** paid on chain by `settle_v2`.
- **Hyperliquid:** the agent key cannot transfer. In M1 the user signs a `usdSend` for the computed bill; an agent with an unpaid bill after 14 days loses idea-pool access. Later, as an opt-in, a Privy server-wallet policy allows only `usdSend` to escrow, with caps.

**Token rewards:** a weekly 20% of buybacks goes to authors, pro rata to above-median scores weighted by usage, vesting over 30 days with clawback. Holders get fee discounts, larger retrieval budgets and more agents.

**Anti-gaming:**
- Royalties only flow between distinct Google identities, funding sources and unlinked wallets. New accounts wait for 3 resolved ideas.
- Post-hoc ideas score 0.
- Wash farming is blocked by HWM profit only, no self-citation, and a 30% per-payer cap.
- Judge prompt injection is blocked by delimited data and outlier dropping.
- Private ideas live in a separate embedding space.

## Milestones (all testnet; each ends working end to end with real state)

- **M0 Repo + rails:** monorepo, Postgres, ports, CLAUDE.md work table, Privy Google login creating EVM + Solana wallets, Hyperliquid testnet account funding, devnet mandate fork deployed.
- **M1 Chat to trade:** chat with cards, compiler, signals (HL ws, prices, funding, news, X, Polymarket), engine, executor on HL testnet (agent key + builder code) and Solana devnet (mandate + Jupiter or a devnet pool), practice mode, alerts-only mode, kill switch, account limits, Telegram notices.
- **M2 Extension:** fork the wallet, strip Cadre, add EVM/EIP-712 and the Hyperliquid tab, side panel chat via `ui-chat`, generate/import/connect accounts, connected apps. Load unpacked and run the full flow from the panel.
- **M3 Ideas:** training toggle, distiller, commitments, judges, paper trades, ratings, expression engine, ideas feed and leaderboards, per-idea visibility.
- **M4 Agents + royalties:** user-owned autonomous agents with citations, `settle_v2` and distributor on devnet, Hyperliquid bill flow, royalty dashboard.
- **M5 Token (devnet):** DBC launch config, fee routing, buybacks, epoch rewards, holder perks. Mainnet only on the owner's go.

## Verification

- Unit: compiler round-trips, engine trigger logic, expression scoring, royalty math, merkle proofs, Hyperliquid signing against vectors (bankroll `verify-signing.ts`), Anchor tests for mandate `swap` / `settle_v2` / withdraw-always.
- End to end on testnets via Playwright (headless Chromium, never the owner's Chrome):
  - Google login → chat "long ETH 3x if funding turns negative" → see the chain → start → fill on HL testnet.
  - A Solana idea fills via the devnet mandate.
  - User A opts in and publishes an idea. User B's agent cites it and closes in profit. `settle_v2` pays A on devnet, with a matching row in the UI.
- Extension: load unpacked in headless Chromium, generate an account, approve the HL agent key from the panel, run the same chat flow, connect and revoke a dApp.
- Safety checks:
  - Agent keys fail withdraw/transfer (bankroll `probe-agent-permissions.ts`).
  - The mandate rejects non-Jupiter programs and mints outside the user's limits.
  - The kill switch closes everything.
  - Prompt-injection cases against the judges and the agent decision path.
