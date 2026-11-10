-- V2 (docs/VAULT.md): tome's server never receives or stores a user's private key. Keys live in a
-- password-locked vault on the user's device; the server prepares an order, the device signs it, the
-- server relays the signed order. This migration removes every place a key could be stored.
--
-- Safe to run on the existing databases: they hold only testnet keys, and every stored key is wiped
-- here on purpose. Each step is written so that running it against a database that is already in the
-- new shape changes nothing.

-- 1. Imported keys. Every sealed key is destroyed, then the column goes. The rows that described those
--    keys are retired too: no device vault holds them, so they could never sign. The user adds the key to
--    a vault and registers it again.
do $$
begin
  if exists (select 1 from information_schema.columns where table_name = 'trade_keys' and column_name = 'key_enc') then
    update trade_keys set key_enc = null where key_enc is not null;
    update trade_keys set removed_at = coalesce(removed_at, now()), enabled = false where removed_at is null;
    alter table trade_keys drop column key_enc;
  end if;
end $$;

-- trade_keys is now a public registry of signers: address, kind, network, label, where the key lives.
alter table trade_keys add column if not exists location text check (location in ('extension', 'web'));
alter table trade_keys add column if not exists proven_at timestamptz;   -- when the key signed tome's challenge
comment on table trade_keys is 'Public signer registry. No column here may hold key material.';

-- 2. Keys tome made or held on accounts: the Hyperliquid agent keys from the old connect flow, the Solana
--    vault trading keys, and copies of imported keys. All wiped, then the column goes.
do $$
begin
  if exists (select 1 from information_schema.columns where table_name = 'accounts' and column_name = 'agent_key_enc') then
    update accounts set agent_key_enc = null where agent_key_enc is not null;
    alter table accounts drop column agent_key_enc;
  end if;
end $$;
-- account rows that pointed at a retired key are detached (the rows stay: positions and orders refer to them)
update accounts a set trade_key_id = null
  where a.trade_key_id is not null and exists (select 1 from trade_keys k where k.id = a.trade_key_id and k.removed_at is not null);

-- 3. One-time challenges a key signs to prove a device holds it (registration).
create table if not exists key_challenges (
  challenge text primary key,           -- the full text that is signed
  user_id uuid not null references users(id),
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists key_challenges_user on key_challenges (user_id, created_at desc);

-- 4. Approve = prepare, sign, send. `prepared` holds the exact payload the device must sign (kept as a
--    string inside the json so the key order of a Hyperliquid action survives; its hash depends on it).
alter table trade_requests add column if not exists prepared jsonb;
alter table trade_requests add column if not exists prepared_at timestamptz;
alter table trade_requests add column if not exists submitted_at timestamptz;  -- the signed payload arrived; set once
alter table trade_requests add column if not exists urgent boolean not null default false; -- a close only a device can sign (a stop or target hit, stop everything)
-- closes raised by tome itself (a Solana stop or target, stop everything) have no chat, strategy or agent behind them
alter table trade_requests drop constraint if exists trade_requests_source_check;
alter table trade_requests add constraint trade_requests_source_check check (source in ('chat', 'strategy', 'agent', 'system'));

-- 5. Exits that rest on the exchange. A live Hyperliquid position whose stop and target were placed as
--    trigger orders is not closed by the engine; the engine reads the account's fills and records them.
alter table positions add column if not exists exits_on_venue boolean not null default false;
create table if not exists venue_fills_seen (
  account_id uuid not null references accounts(id),
  kind text not null check (kind in ('tid', 'oid')),  -- a fill already recorded, or an order tome relayed itself
  ref text not null,
  position_id uuid,
  created_at timestamptz not null default now(),
  primary key (account_id, kind, ref)
);

insert into config (key, value) values
  ('trade.sign_ttl_secs', '20'),          -- how long a prepared payload waits for the device's signature
  ('trade.urgent_ttl_secs', '900'),       -- how long an urgent close (only a device can sign it) waits before it expires
  ('hl.tpsl_on_exchange', 'true'),        -- place stop and target as trigger orders with the entry, so they fire with the computer off
  ('hl.reconcile_every_secs', '15'),      -- how often the engine reads fills for accounts with live positions
  ('keys.challenge_ttl_secs', '300'),     -- how long a registration challenge may be signed
  ('limits.keys_per_min', '20')           -- signer registry calls per user per minute (challenge, register, toggle, remove)
on conflict (key) do nothing;
