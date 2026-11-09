-- Coach (docs/COACH.md): tome reads a user's own trading (Hyperliquid first), rebuilds round trips,
-- checks them against the user's own rules and flags habits. Thresholds live in user_rules or config.

alter table users add column if not exists teach_opt_in boolean not null default false;

-- The user's own rules ("teach tome"). Shape: packages/coach/src/rules.ts (Rules, zod).
create table user_rules (
  user_id uuid primary key references users(id) on delete cascade,
  rules jsonb not null default '{}',
  source text not null default 'user',          -- user | seeded | suggestion
  updated_at timestamptz not null default now()
);

-- Venue accounts a user trades from. Proven = the user signed with the address; only proven
-- addresses count toward ratings and shared models. Unproven ones get coaching only.
create table linked_addresses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  venue text not null default 'hyperliquid' check (venue in ('hyperliquid')),
  network text not null check (network in ('mainnet', 'testnet')),
  address text not null,                        -- lowercase 0x
  proven boolean not null default false,
  label text,
  snapshot jsonb,                               -- last clearinghouseState + frontendOpenOrders + mids
  synced_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  unique (user_id, venue, network, address)
);
create index linked_addresses_addr on linked_addresses (venue, network, address);

-- Fills and orders exactly as the venue reports them (public data, keyed by the venue's own ids).
create table venue_fills (
  venue text not null,
  network text not null,
  address text not null,
  tid bigint not null,
  oid bigint,
  coin text not null,
  side text not null check (side in ('B', 'A')),
  px numeric not null,
  sz numeric not null,
  time timestamptz not null,
  start_position numeric not null,
  dir text not null,
  closed_pnl numeric not null,
  fee numeric not null,
  hash text,
  crossed boolean,
  primary key (venue, network, tid, address)
);
create index venue_fills_addr_time on venue_fills (venue, network, address, time);

create table venue_orders (
  venue text not null,
  network text not null,
  address text not null,
  oid bigint not null,
  coin text not null,
  side text not null,
  order_type text not null,
  is_trigger boolean not null,
  trigger_px numeric,
  limit_px numeric,
  sz numeric,
  orig_sz numeric,
  reduce_only boolean not null,
  is_tpsl boolean not null,
  placed_at timestamptz not null,
  status text not null,
  status_at timestamptz,
  primary key (venue, network, address, oid)
);
create index venue_orders_addr_time on venue_orders (venue, network, address, placed_at);

-- Round trips rebuilt from fills (packages/coach roundtrips()). Rebuilt in place on every sync.
create table round_trips (
  linked_id uuid not null references linked_addresses(id) on delete cascade,
  key text not null,                            -- coin:first tid
  user_id uuid not null references users(id) on delete cascade,
  coin text not null,
  side text not null check (side in ('long', 'short')),
  opened_at timestamptz not null,
  closed_at timestamptz,
  entry_px numeric not null,
  exit_px numeric,
  max_size numeric not null,
  open_notional numeric not null,
  pnl numeric not null,                         -- computed from fills (average cost), before fees
  hl_closed_pnl numeric not null,               -- the venue's own closedPnl over the same fills
  fees numeric not null,
  funding numeric,
  adds int not null default 0,
  adds_losing int not null default 0,
  partial boolean not null default false,       -- started before the first fill tome has
  data jsonb not null default '{}',
  primary key (linked_id, key)
);
create index round_trips_user on round_trips (user_id, opened_at desc);

-- Raw events the extension sees on a page (C3/C4). Kept apart from venue data.
create table coach_events (
  id bigserial primary key,
  user_id uuid not null references users(id) on delete cascade,
  origin text not null,
  kind text not null,
  confidence text not null default 'page' check (confidence in ('venue', 'page')),
  payload jsonb not null,
  at timestamptz not null default now()
);
create index coach_events_user on coach_events (user_id, at desc);

-- Watch sessions: active while the extension heartbeats (the 10 s ingestion cadence follows these).
create table coach_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  origin text,
  started_at timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  ended_at timestamptz
);
create index coach_sessions_active on coach_sessions (user_id) where ended_at is null;

create table coach_flags (
  id bigserial primary key,
  user_id uuid not null references users(id) on delete cascade,
  linked_id uuid references linked_addresses(id) on delete cascade,
  key text not null,                            -- dedupe: one flag per behaviour instance
  kind text not null,
  severity text not null check (severity in ('info', 'warn', 'high')),
  coin text,
  trip_key text,
  rule text,                                    -- the rule it checks, or null for a tome default
  evidence jsonb not null,
  line text not null,                           -- the live line, every number from evidence
  at timestamptz not null default now(),
  seen_at timestamptz,
  unique (user_id, key)
);
create index coach_flags_user on coach_flags (user_id, at desc);

create table trader_profiles (
  user_id uuid primary key references users(id) on delete cascade,
  stats jsonb not null,
  n int not null,
  updated_at timestamptz not null default now()
);

-- Separate from author_ratings (ideas): one Glicko game per closed round trip on a proven address.
create table trader_ratings (
  user_id uuid primary key references users(id) on delete cascade,
  mu numeric not null default 1500,
  phi numeric not null default 350,
  sigma numeric not null default 0.06,
  n int not null default 0,
  rated_upto timestamptz,
  updated_at timestamptz not null default now()
);

create table trade_links (
  linked_id uuid not null,
  trip_key text not null,
  idea_id uuid not null references ideas(id) on delete cascade,
  w numeric not null,
  matched_by text not null,
  created_at timestamptz not null default now(),
  primary key (linked_id, trip_key, idea_id),
  foreign key (linked_id, trip_key) references round_trips(linked_id, key) on delete cascade
);

create table trade_commits (
  id bigserial primary key,
  batch int not null,
  root text not null,
  hashes jsonb not null default '[]',
  network text,
  tx text,
  slot bigint,
  error text,
  created_at timestamptz not null default now()
);

-- Defaults for detectors when the user has not set a rule, and the detector constants. Admin-editable.
insert into config (key, value) values
  ('coach.default_max_leverage', '10'),
  ('coach.default_max_risk_pct', '2'),
  ('coach.default_stop_grace_min', '15'),
  ('coach.default_max_position_pct', '50'),
  ('coach.default_max_trades_per_day', '30'),
  ('coach.default_cool_off_losses', '3'),
  ('coach.default_cool_off_min', '60'),
  ('coach.default_event_window_min', '30'),
  ('coach.revenge_window_min', '30'),
  ('coach.revenge_size_mult', '1.5'),
  ('coach.overtrading_baseline_mult', '2'),
  ('coach.overtrading_min_days', '7'),
  ('coach.stop_widen_min_pct', '0.5'),
  ('coach.chasing_k_vol', '1'),
  ('coach.chasing_lookback_min', '60'),
  ('coach.funding_max_daily_pct', '0.1'),
  ('coach.funding_min_hours', '24'),
  ('coach.concentration_max_pct', '60'),
  ('coach.correlated_groups', '[["BTC","ETH","SOL","HYPE"]]'),
  ('coach.disposition_min_trips', '10'),
  ('coach.disposition_ratio', '2'),
  ('coach.high_severity_mult', '2'),
  ('coach.backfill_days', '30'),
  ('coach.poll_secs', '60'),
  ('coach.watch_poll_secs', '10'),
  ('coach.session_stale_secs', '60')
on conflict (key) do nothing;
