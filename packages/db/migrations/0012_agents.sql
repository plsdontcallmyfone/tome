-- B5: user-owned agents. Every agent belongs to one user and trades only that user's accounts.

alter table agents add column if not exists venue text not null default 'hyperliquid' check (venue in ('hyperliquid', 'solana'));
alter table agents add column if not exists mode text not null default 'practice' check (mode in ('practice', 'live'));
alter table agents add column if not exists budget_usd numeric not null default 0;
alter table agents add column if not exists max_leverage numeric not null default 3;
alter table agents add column if not exists tick_secs int not null default 900;
alter table agents add column if not exists last_tick_at timestamptz;
alter table agents add column if not exists strategy_id uuid references strategies(id);   -- the row its orders and positions hang from
alter table agents add column if not exists peak_equity_usd numeric;                       -- best budget + P&L seen, for the drawdown halt
alter table agents add column if not exists halted_reason text;
alter table agents add column if not exists deleted_at timestamptz;
alter table agents add column if not exists updated_at timestamptz not null default now();
create index if not exists agents_user on agents (user_id, created_at desc);

-- one row per decision tick: what the agent saw, what the model said, what the checks did with it
create table agent_ticks (
  id bigserial primary key,
  agent_id uuid not null references agents(id) on delete cascade,
  at timestamptz not null default now(),
  context jsonb not null default '{}',     -- markets, positions, risk room (summary, not the prompt)
  retrieved jsonb not null default '[]',   -- idea ids shown to the model this tick
  decision jsonb,                          -- the model's raw answer
  checks jsonb not null default '[]',      -- [{check, ok, note}]
  cites jsonb not null default '[]',       -- citations that survived the checks
  outcome text not null,                   -- none, opened, closed, refused, skipped, error, halted
  detail text not null default '',
  position_id uuid references positions(id),
  model_version text,
  usage jsonb not null default '{}'
);
create index agent_ticks_agent on agent_ticks (agent_id, id desc);

insert into config (key, value) values
  ('agents.min_tick_secs', '300'),             -- fastest an owner may set an agent to think
  ('agents.default_tick_secs', '900'),
  ('agents.max_per_user', '5'),
  ('agents.daily_model_calls', '150'),         -- decision + checker calls per agent per UTC day
  ('agents.default_per_trade_pct', '1'),       -- risk defaults, percent of the agent's budget
  ('agents.default_daily_loss_pct', '2'),
  ('agents.default_max_drawdown_pct', '10'),
  ('agents.retrieval_limit', '6'),             -- ideas shown to the model per tick
  ('agents.checker_model', '"claude-haiku-5-5"')
on conflict (key) do nothing;
