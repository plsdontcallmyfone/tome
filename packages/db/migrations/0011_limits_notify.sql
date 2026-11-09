-- B2: limits that are enforced (strategy budget, daily loss, expiry; account limits), and notifications.

-- margin committed when the position opened (USD), so a strategy's budget can be checked exactly
alter table positions add column if not exists margin_usd numeric;

-- the user's own account-wide limits; a null column falls back to the config default (which may be none)
create table account_limits (
  user_id uuid primary key references users(id),
  daily_loss_usd numeric check (daily_loss_usd > 0),
  max_exposure_usd numeric check (max_exposure_usd > 0),
  max_running_strategies int check (max_running_strategies > 0),
  updated_at timestamptz not null default now()
);

create table notifications (
  id bigserial primary key,
  user_id uuid not null references users(id),
  kind text not null,                  -- trade, alert, exit, rejected, error, limit, kill, coach
  title text not null,
  body text not null default '',
  data jsonb not null default '{}',
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index notifications_user on notifications (user_id, id desc);
create index notifications_unread on notifications (user_id) where read_at is null;

-- where a user's notifications also go, and which kinds they muted there
create table notify_settings (
  user_id uuid primary key references users(id),
  telegram_chat_id text,
  telegram_name text,
  telegram_linked_at timestamptz,
  link_code text unique,
  link_expires timestamptz,
  muted jsonb not null default '[]',   -- kinds not sent to Telegram (the in-app list keeps everything)
  updated_at timestamptz not null default now()
);

insert into config (key, value) values
  ('limits.account_daily_loss_usd', 'null'),          -- default account daily loss limit; null = none until the user sets one
  ('limits.account_max_exposure_usd', 'null'),        -- default cap on open position value; null = none
  ('limits.account_max_running_strategies', '25'),    -- default cap on strategies running at once
  ('notify.telegram_link_ttl_secs', '900')            -- how long a Telegram link code stays valid
on conflict (key) do nothing;
