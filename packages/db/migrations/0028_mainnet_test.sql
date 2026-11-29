-- Hyperliquid and EVM mainnet for a capped real-money test (owner, 2026-11-29). Each has an on/off switch and
-- per-trade and per-UTC-day caps (services/executor/src/mainnet.ts). Hyperliquid caps are on margin. EVM mainnet
-- networks are listed in evm.mainnet_networks; Arbitrum One joins accounts' networks. The Arbitrum Uniswap and
-- token addresses arrive in 0029 once verified on chain. Hyperliquid relays to mainnet only when the API process
-- also has HL_ALLOW_MAINNET=1 (packages/hl/src/client.ts).
alter table accounts drop constraint if exists accounts_network_check;
alter table accounts add constraint accounts_network_check check (network in ('testnet', 'devnet', 'mainnet', 'sepolia', 'base-sepolia', 'arbitrum'));
insert into config (key, value) values
  ('hl.mainnet_enabled', 'true'),
  ('hl.mainnet_max_trade_usd', '10'),
  ('hl.mainnet_max_daily_usd', '30'),
  ('evm.mainnet_enabled', 'true'),
  ('evm.mainnet_networks', '["arbitrum"]'),
  ('evm.mainnet_max_trade_usd', '5'),
  ('evm.mainnet_max_daily_usd', '20')
on conflict (key) do nothing;
update config set value = value || '["hyperliquid:mainnet"]'::jsonb
 where key = 'keys.allowed_networks' and not (value @> '["hyperliquid:mainnet"]'::jsonb);
update config set value = value || '["evm:arbitrum"]'::jsonb
 where key = 'keys.allowed_networks' and not (value @> '["evm:arbitrum"]'::jsonb);
