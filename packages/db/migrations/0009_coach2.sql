-- Coach C2 + C5 (docs/BACKEND.md B4): rules proposed in chat, proof of address, what tome learns from
-- real trades (outcomes, trader ratings, habit model, links to ideas, fingerprints on devnet), and the
-- research-while-you-browse cache.

-- A rule change proposed in chat. Nothing is saved until the user confirms it.
create table rule_proposals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  rules jsonb not null,                         -- the fields to change (Rules, partial)
  note text,
  status text not null default 'pending' check (status in ('pending', 'confirmed', 'dismissed')),
  created_at timestamptz not null default now(),
  decided_at timestamptz
);
create index rule_proposals_user on rule_proposals (user_id, created_at desc);

-- One-time messages a user signs with a trading address to prove it is theirs (EIP-191 personal_sign).
create table address_proofs (
  nonce text primary key,
  user_id uuid not null references users(id) on delete cascade,
  address text not null,                        -- lowercase 0x
  message text not null,
  created_at timestamptz not null default now(),
  used_at timestamptz
);
create index address_proofs_user on address_proofs (user_id, address);
alter table linked_addresses add column if not exists proven_at timestamptz;

-- Round trips are rebuilt on every sync, so what is learned about a trip is keyed by (linked_id, key)
-- in its own tables and survives the rebuild. Trip keys are stable (coin:first trade id).
alter table trade_links drop constraint if exists trade_links_linked_id_trip_key_fkey;
alter table trade_links add column if not exists user_id uuid references users(id) on delete cascade;
create index if not exists trade_links_idea on trade_links (idea_id);

-- Outcome of a closed real round trip, scored like a paper trade (outcomeP: excess return over the
-- benchmark in units of the market's typical move). Feeds the trader rating, the habit model and,
-- through trade_links, the idea scorer.
create table trip_outcomes (
  linked_id uuid not null references linked_addresses(id) on delete cascade,
  trip_key text not null,
  user_id uuid not null references users(id) on delete cascade,
  coin text not null,
  closed_at timestamptz not null,
  ret_pct numeric not null,
  excess_pct numeric not null,
  bench_market text not null,
  daily_vol_pct numeric not null,
  p numeric not null,
  computed_at timestamptz not null default now(),
  primary key (linked_id, trip_key)
);
create index trip_outcomes_user on trip_outcomes (user_id, closed_at);

-- Fingerprints of closed round trips (teach-opted users only). Only the merkle root of a batch goes on
-- chain (devnet memo "tome-trades:<batch>:<root>"); the trades stay here.
create table trade_fingerprints (
  linked_id uuid not null references linked_addresses(id) on delete cascade,
  trip_key text not null,
  user_id uuid not null references users(id) on delete cascade,
  hash text not null,
  commit_batch int,
  created_at timestamptz not null default now(),
  primary key (linked_id, trip_key)
);
create index trade_fingerprints_pending on trade_fingerprints (created_at) where commit_batch is null;
create unique index if not exists trade_commits_batch on trade_commits (batch);

-- Research while you browse: the market part of a ticker's research is shared and cached; each run is
-- logged per user for the hourly budget.
create table research_cache (
  coin text primary key,
  data jsonb not null,
  summary text,
  model_version text,
  at timestamptz not null default now()
);
create table research_log (
  id bigserial primary key,
  user_id uuid not null references users(id) on delete cascade,
  coin text not null,
  cached boolean not null,
  at timestamptz not null default now()
);
create index research_log_user on research_log (user_id, at desc);

insert into config (key, value) values
  ('research.ticker_ttl_secs', '900'),
  ('research.max_per_hour', '20'),
  ('coach.learn_every_hours', '24'),
  ('coach.outcome_lookback_days', '90'),
  ('coach.profile_days', '90'),
  ('coach.weight_floor_rating', '1000'),        -- conservative rating (mu - 2 phi) that counts for 0 in shared models
  ('coach.weight_full_rating', '1500'),         -- and the one that counts for 1
  ('coach.weight_min_trades', '30'),            -- rated trades before a record counts in full (ramps up to it)
  ('coach.habit_min_rows', '200'),
  ('coach.habit_min_gain', '0.02'),
  ('coach.habit_lambda', '1'),
  ('coach.link_max_days', '14'),                -- a real trade links to an idea posted at most this long before it
  ('coach.link_public_weight', '0.25'),         -- weight of a link to someone else's public idea (own idea = 1)
  ('coach.proof_ttl_secs', '600')
on conflict (key) do nothing;
