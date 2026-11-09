-- Operations: admins, config edits with an audit trail, model usage per user and day, request limits.

alter table users add column if not exists is_admin boolean not null default false;

create table config_audit (
  id bigserial primary key,
  key text not null,
  old_value jsonb,
  new_value jsonb not null,
  by_user uuid references users(id),
  at timestamptz not null default now()
);
create index config_audit_key on config_audit (key, at desc);

-- one row per user, day (UTC), model and purpose; cost_usd is null when the provider lists no price
create table llm_usage (
  user_id uuid not null references users(id),
  day date not null,
  model text not null,
  purpose text not null,               -- chat, distill, judge, agent, coach
  calls int not null default 0,
  input_tokens bigint not null default 0,
  cached_tokens bigint not null default 0,
  output_tokens bigint not null default 0,
  cost_usd numeric,
  primary key (user_id, day, model, purpose)
);

insert into config (key, value) values
  ('limits.chat_per_min', '12'),              -- chat turns a user may start per minute
  ('limits.api_per_min', '240'),              -- other API calls per user per minute
  ('limits.llm_daily_usd', '25')              -- model spend per user per UTC day before chat pauses until tomorrow
on conflict (key) do nothing;
