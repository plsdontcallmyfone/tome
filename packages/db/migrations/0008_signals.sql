-- B3 signals (docs/BACKEND.md): cursors for "new since last tick" readers, a spend ledger for paid
-- sources, and the admin-editable budgets and cache times.

-- one row per (strategy or other scope, signal): what that scope has already seen
create table signal_state (
  scope text not null,                 -- strategy id, or another caller's own scope
  key text not null,                   -- signal id within the scope
  cursor jsonb not null default '{}',  -- reader-specific: {seen: [ids], at: ms}
  updated_at timestamptz not null default now(),
  primary key (scope, key)
);

-- what paid sources cost per UTC day (estimates from the reader's own price config)
create table signal_spend (
  day date not null,
  source text not null,                -- apify_x
  usd numeric not null default 0,
  calls int not null default 0,
  primary key (day, source)
);

insert into config (key, value) values
  ('signals.x_ttl_secs', '300'),               -- one X fetch per query serves every strategy for this long
  ('signals.x_max_items', '20'),               -- tweets per fetch
  ('signals.x_run_cap_usd', '0.05'),           -- hard cap passed to Apify per run
  ('signals.x_daily_budget_usd', '2'),         -- readers refuse once the day's estimate reaches this
  ('signals.x_usd_per_tweet', '0.0004'),       -- price used for the estimate
  ('signals.news_ttl_secs', '120'),
  ('signals.news_feeds', '[
    {"name":"CoinDesk","url":"https://www.coindesk.com/arc/outboundfeeds/rss"},
    {"name":"Cointelegraph","url":"https://cointelegraph.com/rss"},
    {"name":"Decrypt","url":"https://decrypt.co/feed"},
    {"name":"The Block","url":"https://www.theblock.co/rss.xml"},
    {"name":"CNBC Economy","url":"https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=20910258"}
  ]'),
  ('signals.wallet_ttl_secs', '20'),
  ('signals.sol_price_ttl_secs', '5'),
  ('signals.fear_greed_ttl_secs', '300'),
  ('signals.polymarket_ttl_secs', '30'),
  ('signals.candles_ttl_secs', '20')
on conflict (key) do nothing;
