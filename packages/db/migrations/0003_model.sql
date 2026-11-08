-- tome-1: versioned model, owned weights, judges, paper trades, author ratings. See docs/TOME-1.md.

alter table messages add column if not exists model_version text;

alter table ideas add column if not exists title text;
alter table ideas add column if not exists status text not null default 'scoring' check (status in ('scoring', 'scored', 'merged', 'error'));
alter table ideas add column if not exists error text;
alter table ideas add column if not exists q_items jsonb;        -- median judge score per rubric item, 0..4
alter table ideas add column if not exists model_version text;   -- tome-1.x that distilled and scored it
alter table ideas add column if not exists source text not null default 'chat' check (source in ('chat', 'saved'));
create index if not exists ideas_author on ideas (author_id, created_at desc);
create index if not exists ideas_public on ideas (visibility, created_at desc);

-- Weights tome trains itself. One active row per kind.
create table model_weights (
  id bigserial primary key,
  kind text not null,                  -- scorer
  version text not null,
  params jsonb not null,
  metrics jsonb not null default '{}',
  trained_on int not null default 0,   -- resolved ideas used
  active boolean not null default false,
  created_at timestamptz not null default now(),
  unique (kind, version)
);
create unique index model_weights_active on model_weights (kind) where active;

-- Measured moves around catalysts, from real candles. Rebuilt by services/ideas/src/betas.ts.
create table catalyst_betas (
  catalyst_type text not null,
  market text not null,
  horizon_h int not null,
  move_mean numeric not null,          -- mean absolute % move over the horizon after the event
  move_sd numeric not null,
  base_mean numeric not null,          -- mean absolute % move over the same horizon on ordinary days
  n int not null,
  version text not null,
  sources jsonb not null default '[]',
  updated_at timestamptz not null default now(),
  primary key (catalyst_type, market, horizon_h)
);

create table judge_scores (
  id bigserial primary key,
  idea_id uuid not null references ideas(id) on delete cascade,
  judge text not null,                 -- provider/model
  model_version text not null,
  items jsonb,                         -- {falsifiability: 0..4, ...}
  rationale text,
  error text,
  benched boolean not null default false,
  created_at timestamptz not null default now()
);
create index judge_scores_idea on judge_scores (idea_id);

create table paper_trades (
  idea_id uuid primary key references ideas(id) on delete cascade,
  market text not null,
  side text not null check (side in ('long', 'short')),
  entry_px numeric not null,
  entry_at timestamptz not null,
  stop_px numeric,
  target_px numeric,
  horizon_at timestamptz not null,
  bench_market text not null,
  bench_entry numeric not null,
  daily_vol_pct numeric not null,      -- risk unit
  exit_px numeric,
  bench_exit numeric,
  exit_at timestamptz,
  exit_reason text check (exit_reason in ('stop', 'target', 'horizon')),
  ret_pct numeric,
  excess_pct numeric,
  p numeric,                           -- outcome score, see services/ideas/src/papertrade.ts
  brier numeric
);
create index paper_trades_open on paper_trades (horizon_at) where exit_at is null;

create table author_ratings (
  user_id uuid primary key references users(id),
  mu numeric not null default 1500,
  phi numeric not null default 350,
  sigma numeric not null default 0.06,
  n int not null default 0,
  updated_at timestamptz not null default now()
);

alter table idea_commits add column if not exists hashes jsonb not null default '[]';
alter table idea_commits add column if not exists network text;
alter table idea_commits add column if not exists error text;

-- distillation progress per chat (last message id already read)
alter table chats add column if not exists distilled_upto bigint not null default 0;
