-- Arbitrum One for the owner's capped real-money test (2026-11-29). Addresses verified on chain that day: each has
-- code, QuoterV2 and SwapRouter02 report this factory and WETH9, USDC is Circle's native USDC. The deepest
-- USDC/WETH pool is the 0.05% tier, then 0.3%; the 0.01% and 1% tiers are tiny and are left out. The switch and caps
-- are in 0028 (evm.mainnet_*). The vault keeps the same router in packages/vault/src/evm.ts.
insert into config (key, value) values
  ('evm.arbitrum.name', '"Arbitrum"'),
  ('evm.arbitrum.chain_id', '42161'),
  ('evm.arbitrum.rpc', '"https://arb1.arbitrum.io/rpc"'),
  ('evm.arbitrum.factory', '"0x1F98431c8aD98523631AE4a59f267346ea31F984"'),
  ('evm.arbitrum.quoter', '"0x61fFE014bA17989E743c5F6cB21bF9697530B21e"'),
  ('evm.arbitrum.router', '"0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45"'),
  ('evm.arbitrum.weth', '"0x82aF49447D8a07e3bd95BD0d56f35241523fBab1"'),
  ('evm.arbitrum.usdc', '"0xaf88d065e77c8cC2239327C5EDb3A432268e5831"'),
  ('evm.arbitrum.fee_tiers', '[500, 3000]'),
  ('hl.bridge_arbitrum', '"0x2Df1c51E09aECF9cacB7bc98cB1742757f163dF7"')
on conflict (key) do nothing;
update config set value = value || '["arbitrum"]'::jsonb where key = 'evm.networks' and not (value @> '["arbitrum"]'::jsonb);
