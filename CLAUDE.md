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
| Claude Code session f86b265f | 2026-11-05 | M0: repo, db, hl package, Privy login, mandate fork | everything (new repo) |

## Rules

- Testnets only (Hyperliquid testnet, Solana devnet) until the owner says mainnet. Token launch only on the owner's go.
- Every agent belongs to a user and trades only that user's money. No house agents.
- The model never builds raw transactions. A deterministic executor checks limits and signs.
- Agent keys can trade, never withdraw or transfer. Users can always withdraw.
- Every fee, split, royalty rate and limit is admin-editable (on chain where it lives on chain); never hardcoded.
- No em dashes or en dashes anywhere (code, copy, commits). Geist sans in UI, no monospace, no tiny uppercase
  eyebrows, no hover-lift/fade-up motion.
- No invented numbers in the UI: every figure traces to data or the screen says it does not exist yet.
- Keys: never print or commit. LLM keys are read from `TOME_PROVIDERS_ENV` (default `~/.config/units/providers.env`).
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
