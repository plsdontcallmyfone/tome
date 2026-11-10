-- Imported trading keys (docs/KEYS.md N4). tome is not a wallet: the user imports a key on the web
-- dashboard so tome can place and close trades with it after the user approves each one. The key is
-- stored sealed (AES-256-GCM, services/executor/src/keys.ts), is never returned by any route, and is
-- only read by the fixed trade code paths in services/executor. There is no transfer or withdraw path.
create table trade_keys (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id),
  kind text not null check (kind in ('hl_api', 'evm_pk', 'sol_pk')),
  label text not null,
  network text not null,                 -- one of config keys.allowed_networks, e.g. 'hyperliquid:testnet'
  address text not null,                 -- derived from the key by the server, never taken from the client
  main_address text,                     -- hl_api: the account the API wallet trades for
  key_enc bytea,                         -- sealed key; null once the key is removed
  enabled boolean not null default false, -- off until the user switches it on; off = the executor refuses it
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  removed_at timestamptz
);
create unique index trade_keys_one on trade_keys (user_id, kind, network, address) where removed_at is null;
create index trade_keys_user on trade_keys (user_id) where removed_at is null;

-- The account row a key trades through. An account with a trade key is only used while that key is on.
alter table accounts add column if not exists trade_key_id uuid references trade_keys(id);

insert into config (key, value) values
  -- networks a key may be imported for. Mainnets are refused in code as well (services/api/src/trade-keys.ts),
  -- so adding one here is not enough to open it.
  ('keys.allowed_networks', '["hyperliquid:testnet","solana:devnet","evm:sepolia","evm:base-sepolia"]'),
  ('keys.max_per_user', '20'),                  -- trading keys one user may hold at a time (removed ones do not count)
  ('sol.direct_fee_reserve_lamports', '5000000') -- SOL an imported Solana key keeps back for network fees and token account rent
on conflict (key) do nothing;
