-- N5 (docs/KEYS.md): tome always asks before a trade. Every open (strategy, agent, chat) and every
-- discretionary close becomes a row here first; nothing is sent until the user approves it. Stops,
-- targets and stop-everything never wait.

create table trade_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id),
  source text not null check (source in ('chat', 'strategy', 'agent')),
  strategy_id uuid references strategies(id),
  agent_id uuid references agents(id),
  chat_id uuid references chats(id),
  kind text not null check (kind in ('open', 'close')),
  "order" jsonb not null,              -- fully resolved: venue, network, mode, market, side, size_usd, leverage, account_id, max_slippage_bps (+ the validated action and limits the executor runs)
  plan text not null,                  -- tome's reasoning, a few short lines
  quote jsonb,                         -- price at request time, estimated fee and slippage, route when on chain
  exits jsonb,                         -- stop and target that approving pre-approves
  meta jsonb not null default '{}',    -- bookkeeping for the source (strategy firing, agent citations)
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'expired', 'executed', 'failed')),
  expires_at timestamptz not null,
  decided_at timestamptz,
  executed_at timestamptz,
  result jsonb,
  latency_ms int,                      -- approve received to order sent
  created_at timestamptz not null default now()
);
create index trade_requests_user_status on trade_requests (user_id, status);
create index trade_requests_strategy on trade_requests (strategy_id, created_at desc) where strategy_id is not null;
-- a firing trigger cannot stack requests: one unanswered request per strategy action
create unique index trade_requests_one_pending on trade_requests (strategy_id, ("order"->'action'->>'id')) where status = 'pending' and strategy_id is not null;

insert into config (key, value) values
  ('trade.approval_ttl_secs', '120'),      -- how long a trade request waits for an answer before it expires
  ('trade.max_drift_bps', '50'),           -- approve is refused when the price moved more than this from the quote
  ('trade.reask_cooldown_secs', '300'),    -- after a rejected, expired or failed request a strategy waits this long before asking again
  ('trade.stuck_after_secs', '120'),       -- an approved request that never finished (the process died) is marked failed after this
  ('hl.max_slippage_bps', '100'),          -- how far a live Hyperliquid IOC order may cross the book
  ('hl.practice_slippage_bps', '5')        -- slippage applied to practice fills
on conflict (key) do nothing;
