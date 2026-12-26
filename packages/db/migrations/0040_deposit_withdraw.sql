-- Deposit and withdraw (plan Parts 2 and 3, 2026-12-26). The device signs every withdrawal and sends it to the
-- venue itself; tome's server only hands the device these public settings through GET /api/wallet-config. Every
-- row is admin-editable.
--
-- Hyperliquid's USDC bridge on Arbitrum ("Bridge2"). Source, read 2026-12-26:
--   https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/bridge2
--   "Contract: https://arbiscan.io/address/0x2df1c51e09aecf9cacb7bc98cb1742757f163df7"
--   "The user sends native USDC to the bridge, and it is credited to the account that sent it in less than 1
--    minute. The minimum deposit amount is 5 USDC. If you send an amount less than this, it will not be credited
--    and be lost forever."
-- The page calls this the legacy bridge and says CCTP is preferred; the bridge still credits deposits (167 native
-- USDC transfers into it in the last ~20000 Arbitrum blocks, read on chain 2026-12-26). Same address as the older
-- row hl.bridge_arbitrum (0029).
--
-- Withdrawal fee. Source, read 2026-12-26:
--   https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/exchange-endpoint ("Initiate a withdrawal
--   request"): "There is a $1 fee for withdrawing at the time of this writing". Hyperliquid's info endpoint has no
--   field for it, so it is a config row; change it here if Hyperliquid changes it.
--
-- signatureChainId: the docs' withdraw3 example uses "0xa4b1" (Arbitrum One) for mainnet.
--
-- sol.public_rpc is what the device talks to for Solana withdrawals (the server's own TOME_SOL_MAINNET_RPC may carry
-- a private key in its URL and is never sent to a device). sol.usdc_mint is Circle's USDC on Solana.
insert into config (key, value) values
  ('hl.bridge2_address', '"0x2Df1c51E09aECF9cacB7bc98cB1742757f163dF7"'),
  ('hl.min_deposit_usdc', '5'),
  ('hl.withdraw_fee_usd', '1'),
  ('hl.signature_chain_id', '"0xa4b1"'),
  ('hl.exchange_url', '"https://api.hyperliquid.xyz/exchange"'),
  ('hl.info_url', '"https://api.hyperliquid.xyz/info"'),
  ('sol.public_rpc', '"https://api.mainnet-beta.solana.com"'),
  ('sol.usdc_mint', '"EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"'),
  ('evm.arbitrum.explorer', '"https://arbiscan.io"'),
  ('evm.base.explorer', '"https://basescan.org"'),
  ('evm.ethereum.explorer', '"https://etherscan.io"'),
  ('sol.explorer', '"https://solscan.io"'),
  ('hl.explorer', '"https://app.hyperliquid.xyz/explorer"')
on conflict (key) do nothing;
