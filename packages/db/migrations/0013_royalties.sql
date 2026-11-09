-- Royalties (docs/BACKEND.md B6): profit above an account's high-water mark pays the authors of the ideas a
-- trade cited. Solana pays on chain (attested settle, then merkle epochs and claims); Hyperliquid is billed.

-- which closed positions the royalty pass has already handled
alter table positions add column if not exists royalty_done_at timestamptz;
create index if not exists positions_royalty_todo on positions (account_id) where closed_at is not null and royalty_done_at is null and mode = 'live';

-- per trading account: realised profit so far and the highest point already charged
create table royalty_hwm (
  account_id uuid primary key references accounts(id),
  realized_usd numeric not null default 0,
  hwm_usd numeric not null default 0,
  updated_at timestamptz not null default now()
);

-- one royalty pass over an account's newly closed positions
create table royalty_accruals (
  id bigserial primary key,
  payer_user uuid not null references users(id),
  account_id uuid not null references accounts(id),
  venue text not null,
  network text not null,
  position_ids jsonb not null,
  profit_usd numeric not null,           -- realised P&L of those positions
  gain_usd numeric not null,             -- the part above the high-water mark (Hyperliquid); informational on Solana
  royalty_bps int not null,
  attributed numeric not null,           -- share of the gain credited to valid citations, 0..1
  royalty numeric not null default 0,    -- what the payer owes: USDC on Hyperliquid, lamports on Solana (from the chain)
  asset text not null,                   -- USDC or SOL
  settle_tx text,                        -- Solana: the attested settle
  note text,
  created_at timestamptz not null default now()
);
create index royalty_accruals_payer on royalty_accruals (payer_user, created_at desc);

-- the royalties table (0001) becomes the share ledger: one row per idea share, kept even when dropped
alter table royalties alter column payee_user drop not null;
alter table royalties add column if not exists accrual_id bigint references royalty_accruals(id);
alter table royalties add column if not exists level int not null default 0;       -- 0 cited idea, 1..3 parent ideas
alter table royalties add column if not exists weight numeric;                      -- share of the accrual's royalty
alter table royalties add column if not exists drop_reason text;                    -- why a share pays nothing (status void)
alter table royalties add column if not exists epoch_id bigint;
alter table royalties add column if not exists source_idea uuid references ideas(id); -- the idea actually cited (differs for merged or parent shares)
alter table royalties drop constraint royalties_status_check;
alter table royalties add constraint royalties_status_check check (status in ('owed', 'allocated', 'claimed', 'paid', 'void'));
create index if not exists royalties_payee on royalties (payee_user, status);
create index if not exists royalties_accrual on royalties (accrual_id);

-- Solana epochs posted on chain, and their leaves (one per payee)
create table royalty_epochs (
  epoch_id bigint primary key,
  network text not null,
  root text not null,
  total_lamports numeric not null,
  tx text not null,
  posted_at timestamptz not null default now(),
  claim_after timestamptz not null
);
create table royalty_leaves (
  epoch_id bigint not null references royalty_epochs(epoch_id),
  index int not null,
  payee_user uuid not null references users(id),
  payee_address text not null,
  amount_lamports numeric not null,
  proof jsonb not null,                  -- hex siblings
  claimed_at timestamptz,
  primary key (epoch_id, index)
);
create index royalty_leaves_payee on royalty_leaves (payee_user);

-- Hyperliquid: the agent key cannot transfer, so the user pays a bill by signing a usdSend
create table hl_bills (
  id bigserial primary key,
  payer_user uuid not null references users(id),
  account_id uuid not null references accounts(id),
  accrual_id bigint not null references royalty_accruals(id),
  network text not null,
  amount_usdc numeric not null,
  destination text not null,
  due_at timestamptz not null,
  status text not null default 'owed' check (status in ('owed', 'paid', 'overdue', 'void')),
  pay_time bigint,                       -- the `time` of the usdSend issued for signing
  response jsonb,
  paid_at timestamptz,
  created_at timestamptz not null default now()
);
create index hl_bills_payer on hl_bills (payer_user, status);

insert into config (key, value) values
  ('royalty.min_resolved_ideas', '3'),          -- an author earns only after this many of their ideas resolved
  ('royalty.lineage_levels', '3'),              -- parent ideas paid up to this many levels (royalty.lineage_lambda each)
  ('royalty.payer_cap_bps', '3000'),            -- one payer may be at most this share of an author's epoch
  ('royalty.payer_cap_min_payers', '4'),        -- the cap applies once an author's epoch has this many payers
  ('royalty.accrue_every_secs', '60'),
  ('royalty.epoch_every_secs', '3600'),
  ('royalty.min_epoch_lamports', '100000'),     -- do not post an epoch for less than this
  ('royalty.hl_bill_grace_days', '14'),
  ('royalty.hl_min_bill_usd', '0.01'),
  ('royalty.hl_escrow_address', '"0x408430d0a5ef8b117407f561f3905f47e0b492f7"')
on conflict (key) do nothing;
