# tome

Chat for trade ideas, your own agents, and paid ideas. Plan: `docs/PLAN.md` (approved 2026-11-05).

Sign in with Google (Privy makes EVM + Solana wallets) or with the tome extension wallet. Chat about markets and
turn an idea into a Signal -> Trigger -> Action strategy that runs from your own wallet (Hyperliquid perps via a
trading-only agent key, Solana spot via the mandate vault). Or create your own agent, funded only by you. Opted-in
chats become scored ideas; when another user's agent profits from your idea, you get a share of that profit.

## Who is working on what

Add your row before you write a file. Update it when you start, not when you finish.

| Who | Started | Working on | Files / area |
| --- | --- | --- | --- |
| Claude Code session f86b265f | 2026-11-09 | M2 extension DONE 2026-11-09 (docs/M2-EXTENSION.md; wallet unit 72, UI 15/15, panel e2e 9/9 live). Coach C1 done + wired (docs/COACH.md). Now: full backend, docs/BACKEND.md (B1 to B7), wiring worker output into services/api. Then: coach C2 (Coach page, rules card), C3 watch mode, C3b research while you browse; tome-1.1 evals with browser cases; owner still owes Privy app + HL testnet USDC | apps/extension, packages/ui-chat, services/api, apps/web chat |
| Claude subagent of f86b265f (coach C1) | 2026-11-09 | coach C1 (docs/COACH.md): HL info wrappers, packages/coach (round trips, 15 detectors, checkOrder), services/coach ingestion loop, migration 0006 (DONE 2026-11-09: 7110d79; wired into the API by the session row, 5435e05) | packages/hl, packages/coach, services/coach, packages/db/migrations/0006 |
| Claude subagent of f86b265f (backend B1) | 2026-11-09 | docs/BACKEND.md B1: Solana trading through the mandate vault (packages/sol client, executor Solana branch, connect flow functions, migration 0007) (DONE 2026-11-09: ca2c7a3, 55482d1; devnet e2e 7/7; routes not yet wired into server.ts, that is the session row's job) | packages/sol, services/executor, services/engine (venue branch only), services/api/src/sol.ts + sol-routes.ts, migration 0007 |
| Claude subagent of f86b265f (backend B3) | 2026-11-09 | docs/BACKEND.md B3: signal reader registry + new readers (Solana price, indicators, calendar, news, X, wallet, forecast), HL websocket, migration 0008 | services/signals, packages/hl (ws.ts only), packages/core signal params, migration 0008 |
| Claude subagent of f86b265f (backend B4) | 2026-11-09 | docs/BACKEND.md B4: coach C2 + C5 server side (rules tool, address proof, profiles, trader rating, habit model, trade links, trade commits, research endpoint), Coach web page, migration 0009 | services/coach, packages/coach, packages/model (generic refitGate), services/ideas/src/commit.ts, apps/web/app/coach, migration 0009 |
| Claude subagent of f86b265f (backend B2) | 2026-11-09 | docs/BACKEND.md B2: enforce strategy limits (budget, daily loss, expiry), account limits, kill-all, partial-close fix, notifications (stored + SSE + Telegram), migration 0011 (DONE 2026-11-09: 1913b07, d14d07e, de61bfc, 1fcc1f5; executor 14, engine 7, notify 3, api limits 3 + sol devnet 7 pass; routes and web components await wiring by the session row) | services/executor, services/engine, services/notify, services/api/src/limits-routes.ts, apps/web/components/{notifications,account-limits}.tsx, apps/web/app/notify.css, migration 0011 |
| Claude subagent of f86b265f (backend B5) | 2026-11-09 | docs/BACKEND.md B5: user-owned agents (services/agents tick loop with cited ideas and deterministic checks, core Agent type, agents routes, Agents web pages, migration 0012) (DONE 2026-11-09: 83a5df1, 20f6bdb; unit 19, integration 7 live in practice; routes and loop not yet wired into server.ts) | services/agents, packages/core/src/agent.ts, services/api/src/agents-routes.ts, apps/web/app/agents, migration 0012 |
| Claude subagent of f86b265f (backend B6) | 2026-11-09 | docs/BACKEND.md B6 DONE 2026-11-09 (a6a5f2b, 249f66e, 3370e25, 7275190; routes and loops not yet wired into server.ts): royalties (mandate settle fix + devnet upgrade at slot 520534492, services/settle accrual/epochs/claims/HL bills, royalty routes, Royalties page, migration 0013) | programs/mandate, programs/tests, packages/sol (IDL + epoch helpers), services/settle, services/api/src/royalty-routes.ts, apps/web/app/royalties, migration 0013 |

## Rules

- Testnets only (Hyperliquid testnet, Solana devnet) until the owner says mainnet. Token launch only on the owner's go.
- Every agent belongs to a user and trades only that user's money. No house agents.
- The model never builds raw transactions. A deterministic executor checks limits and signs.
- Agent keys can trade, never withdraw or transfer. Users can always withdraw.
- Every fee, split, royalty rate and limit is admin-editable (on chain where it lives on chain); never hardcoded.
- No em dashes or en dashes anywhere (code, copy, commits). Geist sans in UI, no monospace, no tiny uppercase
  eyebrows, no hover-lift/fade-up motion.
- No invented numbers in the UI: every figure traces to data or the screen says it does not exist yet.
- Keys: never print or commit. LLM keys are read from `TOME_PROVIDERS_ENV`, then `~/.config/units/model.env`, then
  `~/.config/units/providers.env`.
  Privy from `~/.config/tome/privy.env`. Testnet wallets in `~/.config/tome/`.
- Never `pkill` by pattern; kill by PID after checking what it is. `solana config` is global: pass `-k`/`--url`.

## Ports

12200-12249 (checked free 2026-11-05). 12200 web, 12201 api, 12202 engine/signals ws, 12210-12219 local validator.

## Layout

apps/web (Next 16), apps/extension (Leather fork, MV3 side panel), packages/{core,db,hl,ui-chat},
services/{api,compiler,signals,engine,executor,agents,ideas,settle,indexer}, programs/mandate (Anchor).

## Programs (programs/, Anchor 0.31.1)

- `mandate` 7bpbmne9GuzU56r6Sw1LycGBJBkH2yQH8dzPmM4HBQzh, `testamm` GQtJAEEi72u8UDa2aUEms2b1iWqgT6wnKohNChfkQ7Jt (test-only venue
  with hostile modes). Program keypairs live in `~/.config/tome/*-program-keypair.json`; copy them into
  `programs/target/deploy/` before building. Never `cargo clean` / delete target/ without that backup.
- Tests: `cd programs && anchor build && cd tests && npm install && npm test` (LiteSVM, no ports).
- MAINNET GATE: the generic swap has no on-chain price reference (pearl-sol's PumpSwap version quoted the pool
  itself). Before mainnet, add a Pyth (or Jupiter-quote attestation) bound on `min_out` so a bad route cannot bleed
  value inside the per-trade caps.

## Devnet (2026-11-05)

`programs/devnet.json` has every address. Deployer + upgrade authority DrDrT1s5PyRH7B1nufcotvZac9LgLXCGJgJRFcryhtBG
(`~/.config/tome/devnet-deployer.json`); attestor, treasury and test-mint keys in `~/.config/tome/devnet/`. Config
initialized (protocol 10%, royalty cap 20%, challenge 600 s, venue 0 = testamm), test token pool 1M : 10 SOL.
`cd programs/tests && node devnet.cjs cycle` runs a real open, buy, sell, settle, withdraw round trip.

## tome-1 (docs/TOME-1.md)

tome's model = Claude Opus 5.5 core + weights tome owns. One package, `packages/model` (`@tome/model`): version
manifest `versions/tome-1.1.json` (1.1 = 1.0 + `prompts/browser.md` for the extension) + `prompts/*.md` (hashed; every message, idea and score stores the version),
distiller, 3-judge panel, idea scorer (prior weights, ridge refit with a time-split holdout gate), Glicko-2,
local embeddings (bge-small via transformers.js, no API), retrieval, merkle. `services/ideas` runs the pipeline
(distill, dedupe, judge, score, paper trade, devnet memo commits, refit) and its loops start inside the API.
- Claude calls go through OpenRouter's Anthropic-compatible endpoint (owner's choice 2026-11-08: the direct key in
  `~/.config/units/model.env` was revoked). `TOME_CLAUDE_ROUTE=anthropic` switches back; the server-side fallback
  beta is sent only on the direct route.
- Judges: claude-opus-5-5, google/gemini-4-argon, deepseek/deepseek-v4-pro-0813 (OpenRouter).
- Catalyst betas: `data/catalysts/{fomc,cpi}.json` (official schedules, sources inside), rebuilt with
  `pnpm --filter @tome/ideas betas`. Refit by hand: `pnpm --filter @tome/ideas refit`.
- Evals: `cd services/api && TOME_DATABASE_URL=postgres:///tome_test TOME_ENGINE=0 TOME_IDEAS=0 npx tsx evals/run.ts`
  (costs real API money, about 16 chat turns); `npx tsx evals/recheck.ts` re-checks the last run for free.
  Results in `packages/model/evals/results/`. Run before bumping the version.
- Ideas integration test: `TOME_DATABASE_URL=postgres:///tome_test pnpm --filter @tome/ideas test` (live judges,
  live prices, one devnet memo).

## Extension (docs/M2-EXTENSION.md)

`apps/extension`: copy of the Cadre wallet (Leather fork, MIT, Hiro notice kept) with the Cadre chain removed.
Not in the pnpm workspace (own lockfile, pnpm 9): `cd apps/extension && pnpm build` (dist/), load unpacked.
- Wallet: Solana + EVM accounts (m/44'/60'/0'/0/i), Solana Wallet Standard + window.ethereum (EIP-6963
  "tome"), Hyperliquid typed data in plain words, Hyperliquid tab (Connect to tome).
- Side panel (`src/sidepanel/`): the tome chat via `packages/ui-chat` (shared with the web app) with browser tools
  run in the user's tab after a per-site ask (`tome:agent-sites`). Private fields are never read or typed.
  Server side: `services/api/src/{client-tools,chat}.ts` (turn pauses on a browser tool, `tool-results` resumes),
  wallet sign-in `auth-wallet.ts` (secret in `~/.config/tome/auth.env`).
- Tests: `pnpm test:unit`, `node scripts/ui-check.mjs` (wallet, mocks on 12220-12223), `node scripts/panel-check.mjs`
  (side panel e2e, live model, test page 12224 + its own API on 12226 against tome_test). Headless only.

## Coach (docs/COACH.md)

`packages/coach` (round trips, 15 detectors, pre-trade check, profile, lines) + `services/coach` (sync linked
Hyperliquid addresses read-only, mainnet included; loops start in the API, `TOME_COACH=0` turns them off).
Routes `/api/coach/*`, chat tool `my_trading`. Thresholds: user rules, else `coach.*` config. C1 done; next C2
(Coach page, rules card in chat), C3 (extension watch mode), C3b (research while you browse), C4, C5 (learning).

## Running locally

- api: `cd services/api && TOME_DEV_AUTH=1 npx tsx src/server.ts` (127.0.0.1:12201; runs the engine too)
- web: `cd apps/web && npx next dev --port 12200 --hostname 127.0.0.1`
- screenshots: `cd apps/web && node e2e/screens.mjs <chatId>` (headless Chromium from ~/cadre-web's playwright)
- tests: `pnpm -r test` (engine integration needs `TOME_DATABASE_URL=postgres:///tome_test`)
- Claude: via OpenRouter (`OPENROUTER_API_KEY` in providers.env). The direct Anthropic key in model.env is revoked.
