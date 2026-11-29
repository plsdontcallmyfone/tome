-- EVM testnet spot swaps through Uniswap v3 (lane 2c; services/executor/src/venues/uniswap.ts, packages/route
-- uniswap.ts). Testnets only: the executor refuses any chain id other than 11155111 (Sepolia) and 84532 (Base
-- Sepolia) in code, whatever these rows say. Addresses verified on chain 2026-11-29. The device vault keeps its
-- own copy of the two SwapRouter02 addresses (packages/vault/src/evm.ts): change both together.
-- RPC rows are defaults; TOME_EVM_RPC_SEPOLIA and TOME_EVM_RPC_BASE_SEPOLIA override them (tests point at anvil).
insert into config (key, value) values
  ('evm.networks', '["sepolia", "base-sepolia"]'),
  ('evm.default_network', '"sepolia"'),
  ('evm.sepolia.name', '"Sepolia"'),
  ('evm.sepolia.chain_id', '11155111'),
  ('evm.sepolia.rpc', '"https://ethereum-sepolia-rpc.publicnode.com"'),
  ('evm.sepolia.factory', '"0x0227628f3F023bb0B980b67D528571c95c6DaC1c"'),
  ('evm.sepolia.quoter', '"0xEd1f6473345F45b75F8179591dd5bA1888cf2FB3"'),
  ('evm.sepolia.router', '"0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E"'),
  ('evm.sepolia.weth', '"0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14"'),
  ('evm.sepolia.usdc', '"0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238"'),
  ('evm.sepolia.fee_tiers', '[100, 500, 3000, 10000]'),
  ('evm.base-sepolia.name', '"Base Sepolia"'),
  ('evm.base-sepolia.chain_id', '84532'),
  ('evm.base-sepolia.rpc', '"https://sepolia.base.org"'),
  ('evm.base-sepolia.factory', '"0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24"'),
  ('evm.base-sepolia.quoter', '"0xC5290058841028F1614F3A6F0F5816cAd0df5E27"'),
  ('evm.base-sepolia.router', '"0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4"'),
  ('evm.base-sepolia.weth', '"0x4200000000000000000000000000000000000006"'),
  ('evm.base-sepolia.usdc', '"0x036CbD53842c5426634e7929541eC2318f3dCF7e"'),
  -- every tier is asked; the outlier check drops Base Sepolia's dust pools (fee 100, 500, 10000)
  ('evm.base-sepolia.fee_tiers', '[100, 500, 3000, 10000]'),
  ('evm.outlier_bps', '250'),            -- a tier whose rate is further than this from the deepest pool's is dropped
  ('evm.max_slippage_bps', '100'),       -- live swaps: amountOutMinimum = quote less this
  ('evm.practice_slippage_bps', '5'),    -- practice fills: the quote less this
  ('evm.gas_margin_bps', '2000'),        -- gas limit = estimate plus this share
  ('evm.swap_gas_fallback', '350000'),   -- gas limit of a swap that waits on an approve in the same request (it cannot be estimated before the approve lands)
  ('evm.deadline_secs', '600'),          -- multicall deadline after prepare
  ('evm.receipt_timeout_secs', '120'),   -- how long submit waits for each receipt
  ('evm.max_per_trade_usd', '100')       -- the most one EVM testnet trade may spend, on top of the strategy and account limits
on conflict (key) do nothing;
