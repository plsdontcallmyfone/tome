-- docs/WIDGETS.md, data side. A reading can now say what it was made of (the newest headlines or posts,
-- the market's question, the index label); the engine keeps that next to the numbers so the workflow
-- page can show it: evaluations.detail = { [signalId]: detail }, null when no signal had any.
alter table evaluations add column if not exists detail jsonb;

insert into config (key, value) values
  ('signals.detail_max_items', '5'),              -- newest headlines or posts kept with one reading
  ('signals.http_timeout_ms', '8000'),            -- one RSS feed may take this long before it is skipped
  ('widgets.http_timeout_ms', '8000'),            -- a card's call to an outside source gives up after this
  ('widgets.fear_greed_history_ttl_secs', '3600'),-- the index updates once a day; its history is fetched at most this often
  ('widgets.news_limit', '8'),                    -- headlines on the news card when the model asks for no number
  ('widgets.news_max', '30'),                     -- the most headlines one call may ask for
  ('widgets.posts_limit', '5'),                   -- posts on the posts card when the model asks for no number
  ('widgets.posts_max', '20'),                    -- the most posts one call may ask for (never more than signals.x_max_items are fetched)
  ('widgets.posts_wait_ms', '60000'),             -- a first fetch of an account's posts may take this long
  ('widgets.traders_top', '20'),                  -- rows on the top traders card
  ('widgets.traders_ttl_secs', '600'),            -- a Polymarket leaderboard is fetched at most this often
  ('widgets.hl_leaderboard_ttl_secs', '1800'),    -- the Hyperliquid leaderboard file (about 40 MB) is fetched at most this often
  ('widgets.hl_leaderboard_timeout_ms', '60000'), -- and may take this long to download
  ('widgets.trader_trades_limit', '20'),          -- a trader's most recent trades shown
  ('widgets.trader_trades_ttl_secs', '60')        -- one trader's trades are fetched at most this often
on conflict (key) do nothing;
