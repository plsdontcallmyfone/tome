-- Solana mainnet for small capped swaps (owner, 2026-11-29). The switch, the caps, and the network in the key
-- allowlist. Everything else stays testnet only. The Jupiter route itself is 0026's.
insert into config (key, value) values
  ('sol.mainnet_enabled', 'true'),
  ('sol.mainnet_max_trade_usd', '5'),
  ('sol.mainnet_max_daily_usd', '20')
on conflict (key) do nothing;
update config set value = value || '["solana:mainnet"]'::jsonb
 where key = 'keys.allowed_networks' and not (value @> '["solana:mainnet"]'::jsonb);
