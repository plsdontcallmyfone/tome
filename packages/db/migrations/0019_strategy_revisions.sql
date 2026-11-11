-- W1 (docs/WORKFLOW.md): a strategy keeps every draft it ever had. Editing (the workflow page, the
-- revise_strategy chat tool, restoring an old one) writes a new revision; nothing is overwritten.

create table strategy_revisions (
  id uuid primary key default gen_random_uuid(),
  strategy_id uuid not null references strategies(id) on delete cascade,
  n int not null,                      -- 1 is the draft as created
  draft jsonb not null,                -- StrategyDraft
  note text,                           -- what changed, in a few words
  source text not null check (source in ('chat', 'edit', 'restore', 'created')),
  created_at timestamptz not null default now(),
  unique (strategy_id, n)
);

alter table strategies add column if not exists revision int not null default 1;

-- every strategy that exists today gets its draft as revision 1
insert into strategy_revisions (strategy_id, n, draft, source, created_at)
  select id, 1, draft, 'created', created_at from strategies
on conflict (strategy_id, n) do nothing;

create index if not exists positions_strategy_closed on positions (strategy_id, closed_at) where strategy_id is not null;

insert into config (key, value) values
  ('strategy.evaluations_limit', '200'),      -- readings returned for the node sparklines when no limit is asked for
  ('strategy.evaluations_max', '1000'),       -- the most readings one call may ask for
  ('strategy.activity_limit', '100'),         -- orders and trade requests returned when no limit is asked for
  ('strategy.activity_max', '500'),           -- the most activity rows one call may ask for
  ('strategy.revisions_list_max', '200'),     -- how many revisions the list returns (newest first)
  ('strategy.note_max_chars', '200')          -- longest note kept with a revision
on conflict (key) do nothing;
