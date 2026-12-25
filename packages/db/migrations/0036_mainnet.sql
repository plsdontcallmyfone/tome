-- Live = mainnet (owner 2026-12-25, docs/MAINNET.md). Live trades go to Hyperliquid mainnet, Solana mainnet
-- (Jupiter) and EVM Arbitrum One, Base and Ethereum (Uniswap v3). tome adds NO caps of its own: the per-trade and
-- daily mainnet caps are deleted here and removed from the code paths (services/executor mainnet.ts, jupiter.ts,
-- uniswap.ts). Each user's own account limits (guard.ts) still apply, and every live trade still needs the user's
-- approval and their device's signature. The *.mainnet_enabled switches stay as admin kill switches and are turned
-- on here. Hyperliquid also needs HL_ALLOW_MAINNET=1 in the API process (deploy/compose.yml).
-- Every change is written to config_audit.

-- 1. Defaults: a trade that leaves the network out goes to mainnet. sol.services_network keeps tome's own Solana
--    services (royalty settle, data receipts, idea commit memos) on devnet, which used to be read from sol.network.
insert into config (key, value) values ('sol.services_network', '"devnet"') on conflict (key) do nothing;
insert into config_audit (key, old_value, new_value)
  select c.key, c.value, v.new_value from config c
  join (values ('hl.network', '"mainnet"'::jsonb), ('sol.network', '"mainnet"'::jsonb), ('evm.default_network', '"arbitrum"'::jsonb),
               ('hl.mainnet_enabled', 'true'::jsonb), ('sol.mainnet_enabled', 'true'::jsonb), ('evm.mainnet_enabled', 'true'::jsonb)) as v(key, new_value)
    on v.key = c.key
  where c.value is distinct from v.new_value;
update config set value = '"mainnet"' where key = 'hl.network';
update config set value = '"mainnet"' where key = 'sol.network';
update config set value = '"arbitrum"' where key = 'evm.default_network';

-- 2. The kill switches stay, turned on.
insert into config (key, value) values ('hl.mainnet_enabled', 'true'), ('sol.mainnet_enabled', 'true'), ('evm.mainnet_enabled', 'true')
on conflict (key) do update set value = 'true';

-- 3. tome's caps are gone (rows deleted, not set high).
insert into config_audit (key, old_value, new_value)
  select key, value, 'null'::jsonb from config
  where key in ('hl.mainnet_max_trade_usd', 'hl.mainnet_max_daily_usd', 'sol.mainnet_max_trade_usd', 'sol.mainnet_max_daily_usd',
                'evm.mainnet_max_trade_usd', 'evm.mainnet_max_daily_usd', 'evm.max_per_trade_usd');
delete from config
  where key in ('hl.mainnet_max_trade_usd', 'hl.mainnet_max_daily_usd', 'sol.mainnet_max_trade_usd', 'sol.mainnet_max_daily_usd',
                'evm.mainnet_max_trade_usd', 'evm.mainnet_max_daily_usd', 'evm.max_per_trade_usd');

-- 4. Base and Ethereum (Uniswap v3), same shape as Arbitrum in 0029. The packages/vault router allowlist
--    (lane MN-C) must hold the same two SwapRouter02 addresses.
--    Source: Uniswap's official deployment pages, read 2026-12-25:
--      https://developers.uniswap.org/contracts/v3/reference/deployments/base-deployments
--      https://developers.uniswap.org/contracts/v3/reference/deployments/ethereum-deployments
--    Verified on chain read-only on 2026-12-25 (cast against https://mainnet.base.org at block 74873367 and
--    https://ethereum-rpc.publicnode.com at block 26704350): every address has code; SwapRouter02.factory() and
--    QuoterV2.factory() return the factory below; SwapRouter02.WETH9() and QuoterV2.WETH9() return the WETH below;
--    USDC answers symbol "USDC", name "USD Coin", 6 decimals (Circle's native USDC on both chains).
--    USDC/WETH pools (WETH held) at those blocks:
--      Base:     0.01% 112, 0.05% 2358, 0.3% 27845, 1% 91 WETH  -> tiers [500, 3000]
--      Ethereum: 0.01% 1394, 0.05% 31233, 0.3% 26338, 1% 366 WETH -> tiers [100, 500, 3000]
--    Default RPCs are public; TOME_EVM_RPC_BASE and TOME_EVM_RPC_ETHEREUM override them.
insert into config (key, value) values
  ('evm.base.name', '"Base"'),
  ('evm.base.chain_id', '8453'),
  ('evm.base.rpc', '"https://mainnet.base.org"'),
  ('evm.base.factory', '"0x33128a8fC17869897dcE68Ed026d694621f6FDfD"'),
  ('evm.base.quoter', '"0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a"'),
  ('evm.base.router', '"0x2626664c2603336E57B271c5C0b26F421741e481"'),
  ('evm.base.weth', '"0x4200000000000000000000000000000000000006"'),
  ('evm.base.usdc', '"0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"'),
  ('evm.base.fee_tiers', '[500, 3000]'),
  ('evm.ethereum.name', '"Ethereum"'),
  ('evm.ethereum.chain_id', '1'),
  ('evm.ethereum.rpc', '"https://ethereum-rpc.publicnode.com"'),
  ('evm.ethereum.factory', '"0x1F98431c8aD98523631AE4a59f267346ea31F984"'),
  ('evm.ethereum.quoter', '"0x61fFE014bA17989E743c5F6cB21bF9697530B21e"'),
  ('evm.ethereum.router', '"0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45"'),
  ('evm.ethereum.weth', '"0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"'),
  ('evm.ethereum.usdc', '"0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"'),
  ('evm.ethereum.fee_tiers', '[100, 500, 3000]')
on conflict (key) do nothing;
-- the networks the evm venue serves (testnets stay for older positions; the chat and token list offer mainnets only)
-- and which of them are mainnets
update config set value = value || '["base"]'::jsonb where key = 'evm.networks' and not (value @> '["base"]'::jsonb);
update config set value = value || '["ethereum"]'::jsonb where key = 'evm.networks' and not (value @> '["ethereum"]'::jsonb);
insert into config (key, value) values ('evm.mainnet_networks', '["arbitrum", "base", "ethereum"]')
on conflict (key) do update set value = '["arbitrum", "base", "ethereum"]';

-- 5. Accounts may sit on Base and Ethereum.
alter table accounts drop constraint if exists accounts_network_check;
alter table accounts add constraint accounts_network_check
  check (network in ('testnet', 'devnet', 'mainnet', 'sepolia', 'base-sepolia', 'arbitrum', 'base', 'ethereum'));

-- 6. New keys: the five mainnet networks only. Rows already registered for a testnet are untouched and keep
--    working for their own positions.
insert into config_audit (key, old_value, new_value)
  select key, value, '["hyperliquid:mainnet", "solana:mainnet", "evm:arbitrum", "evm:base", "evm:ethereum"]'::jsonb from config
  where key = 'keys.allowed_networks';
insert into config (key, value) values ('keys.allowed_networks', '["hyperliquid:mainnet", "solana:mainnet", "evm:arbitrum", "evm:base", "evm:ethereum"]')
on conflict (key) do update set value = '["hyperliquid:mainnet", "solana:mainnet", "evm:arbitrum", "evm:base", "evm:ethereum"]';
