# Live = mainnet (owner 2026-12-25)

Owner decisions: Live trades go to mainnet only: Hyperliquid mainnet (perps, stock perps, outcomes), Solana mainnet
(Jupiter), EVM Arbitrum One, Base and Ethereum (Uniswap). tome adds NO per-trade or daily caps. Each user's own
optional account limits (guard.ts, Settings) still apply. Every live trade still needs approval and the device's
signature; the server never receives a key. Practice stays the default. Testnets stop being used for live.

## Contract shared by both lanes

Network names (accounts.network, action.network, positions.network):
- hyperliquid: `mainnet`
- solana: `mainnet`
- evm: `arbitrum` (42161), `base` (8453), `ethereum` (1)

Trade-key networks (trade_keys.network, keys.allowed_networks, PHRASE_VENUES):
`hyperliquid:mainnet`, `solana:mainnet`, `evm:arbitrum`, `evm:base`, `evm:ethereum`.
One phrase gives one EVM address (m/44'/60'/0'/0/0) used for Hyperliquid and all three EVM chains, and one Solana
address (m/44'/501'/0'/0').

Uniswap v3 addresses: each lane verifies on chain (eth_getCode non-empty, and for the router a call such as
factory() matching) against Uniswap's official deployments page before using them. MN-S records them in
migration 0036 with a comment naming the source and block checked; MN-C puts the same routers in the vault's
allowlist. The lead cross-checks both at merge.

Defaults: config `hl.network` = "mainnet", `sol.network` = "mainnet", `evm.default_network` = "arbitrum".
A trade or strategy that omits network goes to mainnet. Old testnet positions keep their network so they can
still be closed and marked.

Caps: tome's mainnet caps are removed from code paths (not merely set high): hl/sol/evm `mainnet_max_*`,
`evm.max_per_trade_usd`. The `*.mainnet_enabled` switches remain as admin kill switches and are set true by 0036.
`HL_ALLOW_MAINNET=1` is set in deploy/compose.yml for the api service.

## Lane MN-S (server): services/executor, services/api, services/engine, packages/core, packages/hl, packages/db migrations, deploy/compose.yml
- Migration 0036_mainnet.sql: defaults above, switches true, cap rows deleted, Base + Ethereum evm rows
  (name, chain_id, rpc, factory, quoter, router, weth, usdc, fee_tiers), evm.networks / evm.mainnet_networks,
  accounts_network_check widened, keys.allowed_networks = the five mainnet networks (testnet entries removed from
  the allow list for NEW keys; existing rows untouched).
- Remove cap checks (checkMainnetGate keeps only the switch; jupiter caps; uniswap checkCap/evm.max_per_trade_usd).
- Solana live path: when network is omitted, route to Jupiter mainnet, not the devnet path (request.ts resolveSol,
  sol.ts assertDevnet callers). Keep devnet code for existing devnet positions only.
- widget-trade.ts live ticket works on mainnet; tools.ts propose_trade/find_outcomes descriptions and defaults say
  mainnet; request.ts labels; uniswap sign summary text; hlStatus/solStatus show mainnet.
- trade-keys.ts: NETWORKS lists the five mainnet networks with names without "capped"; assertTestnet becomes an
  allow-list check (only listed networks).
- RPC env: TOME_EVM_RPC_BASE, TOME_EVM_RPC_ETHEREUM like TOME_EVM_RPC_ARBITRUM; TOME_SOL_MAINNET_RPC as today.
- chat.md prompt lines about networks updated (practice default; live is real money on mainnet).
- Tests: update cap tests to "no cap"; new tests: omitted network goes to mainnet per venue (fakes only), Base and
  Ethereum quote against a real mainnet RPC read-only (no tx sent), keys accept the five networks and refuse a
  testnet for new registration. NEVER send a real transaction.

## Lane MN-C (clients): packages/vault, packages/ui-chat, apps/web, apps/extension
- vault: PHRASE_VENUES = the five mainnet networks; EVM_NETWORKS adds Base and Ethereum (chain ids, routers);
  importPhrase/FromPhrase register them; ui.tsx network lists and copy (no "small capped", no "testnets");
  Solana sign default 'mainnet'.
- wallet-setup.ts: sign-up registers mainnet keys.
- Labels: widgets.tsx ticket, cards.tsx outcomes, strategy-side.tsx, onboarding.tsx copy, any "testnet" text
  in live contexts. A clear real-money line on live trade cards: "Real money on <venue>".
- Existing users: Keys page shows "Add mainnet keys from your recovery phrase" when they only have testnet keys.
- Checks: vault tests, web/ui-chat/extension type-checks, apps/web/e2e venues-sign and extension venues-check
  updated to mainnet networks with fakes (no real tx), screenshots of Keys, a live trade card, onboarding.
