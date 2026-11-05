create extension if not exists pgcrypto;

-- Admin-editable settings: fees, splits, scorer thresholds. Seeded below; edited via the admin API.
create table config (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by text
);

create table users (
  id uuid primary key default gen_random_uuid(),
  privy_did text unique,               -- null for extension-only users
  username text unique,
  evm_address text,                    -- main wallet (Privy embedded or extension)
  sol_address text,
  training_opt_in boolean not null default false,
  created_at timestamptz not null default now()
);

-- One row per execution account a user connects. Agent keys are encrypted at rest; the main key never is stored.
create table accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id),
  venue text not null check (venue in ('hyperliquid', 'solana')),
  network text not null check (network in ('testnet', 'devnet', 'mainnet')),
  address text not null,               -- HL main address / Solana owner
  agent_address text,                  -- HL agent (API wallet) or Solana mandate agent key
  agent_key_enc bytea,                 -- AES-GCM ciphertext, key from TOME_KEY_ENC
  agent_name text,
  agent_valid_until timestamptz,
  builder_fee_approved text,           -- e.g. '0.1%' once the user signed approveBuilderFee
  mandate text,                        -- Solana mandate PDA
  created_at timestamptz not null default now(),
  unique (user_id, venue, network, address)
);

create table chats (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id),
  title text,
  train boolean not null,              -- snapshot of the opt-in when the chat started; editable per chat
  created_at timestamptz not null default now()
);

create table messages (
  id bigserial primary key,
  chat_id uuid not null references chats(id),
  role text not null check (role in ('user', 'assistant', 'tool')),
  content jsonb not null,              -- text + cards
  created_at timestamptz not null default now()
);
create index on messages (chat_id, id);

create table agents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id),
  name text not null,
  mandate text not null,               -- the owner's brief in plain English
  markets jsonb not null default '[]',
  risk jsonb not null,                 -- per-trade %, daily loss %, drawdown %
  use_idea_pool boolean not null default true,
  royalty_bps int not null default 1000,
  status text not null default 'stopped' check (status in ('stopped', 'running', 'halted')),
  created_at timestamptz not null default now()
);

create table strategies (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id),
  agent_id uuid references agents(id),  -- null when the user wrote it
  chat_id uuid references chats(id),
  draft jsonb not null,                -- StrategyDraft
  mode text not null check (mode in ('practice', 'alerts', 'live')),
  status text not null default 'draft' check (status in ('draft', 'running', 'stopped', 'done', 'error')),
  runs int not null default 0,
  published boolean not null default false,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  stopped_at timestamptz
);

-- Every evaluation tick, so the UI can say rule by rule why a strategy has not traded yet.
create table evaluations (
  id bigserial primary key,
  strategy_id uuid not null references strategies(id),
  at timestamptz not null default now(),
  values jsonb not null,               -- signal id -> value
  met jsonb not null,                  -- trigger id -> boolean
  fired boolean not null
);
create index on evaluations (strategy_id, at desc);

create table orders (
  id uuid primary key default gen_random_uuid(),
  strategy_id uuid references strategies(id),
  account_id uuid not null references accounts(id),
  mode text not null,
  venue text not null,
  market text not null,
  side text not null,
  size_usd numeric not null,
  leverage numeric,
  request jsonb not null,
  response jsonb,
  status text not null,                -- sent, filled, rejected, practice
  fill_px numeric,
  fill_sz numeric,
  fee_builder numeric,
  created_at timestamptz not null default now()
);

create table positions (
  id uuid primary key default gen_random_uuid(),
  strategy_id uuid references strategies(id),
  account_id uuid not null references accounts(id),
  mode text not null,
  venue text not null,
  market text not null,
  side text not null,
  entry_px numeric not null,
  size numeric not null,
  stop_px numeric,
  target_px numeric,
  opened_at timestamptz not null default now(),
  closed_at timestamptz,
  exit_px numeric,
  pnl_usd numeric
);

-- Ideas (M3). Commit rows hold the hash priority proof.
create table ideas (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references users(id),
  chat_id uuid references chats(id),
  visibility text not null check (visibility in ('public', 'private')),
  body jsonb not null,                 -- Idea
  content_hash text not null unique,
  embedding real[],
  merged_into uuid references ideas(id),
  commit_batch bigint,
  scorer_version text,
  q numeric, p numeric, s numeric,
  created_at timestamptz not null default now()
);

create table idea_parents (
  child uuid not null references ideas(id),
  parent uuid not null references ideas(id),
  w numeric not null,
  primary key (child, parent)
);

create table idea_commits (
  batch bigserial primary key,
  root text not null,
  tx text,                             -- Solana memo signature
  slot bigint,
  created_at timestamptz not null default now()
);

create table citations (
  id bigserial primary key,
  strategy_id uuid not null references strategies(id),
  position_id uuid references positions(id),
  idea_id uuid not null references ideas(id),
  w numeric not null,
  created_at timestamptz not null default now()
);

create table royalties (
  id bigserial primary key,
  payer_user uuid not null references users(id),
  payee_user uuid not null references users(id),
  idea_id uuid not null references ideas(id),
  venue text not null,
  amount numeric not null,
  asset text not null,
  status text not null default 'owed' check (status in ('owed', 'paid', 'void')),
  tx text,
  created_at timestamptz not null default now()
);

insert into config (key, value) values
  ('fees.hl_perp_builder_tenths_bp', '100'),   -- 0.10%
  ('fees.hl_spot_builder_tenths_bp', '1000'),  -- 1%
  ('fees.sol_swap_bps', '100'),                -- 1%
  ('fees.buyback_share_bps', '5000'),          -- half of fees buy back the token
  ('royalty.default_bps', '1000'),
  ('royalty.max_bps', '2000'),
  ('royalty.lineage_lambda', '0.3'),
  ('engine.min_check_secs', '15'),
  ('ideas.merge_cosine', '0.92'),
  ('ideas.child_cosine', '0.80'),
  ('hl.network', '"testnet"'),
  ('sol.network', '"devnet"');
