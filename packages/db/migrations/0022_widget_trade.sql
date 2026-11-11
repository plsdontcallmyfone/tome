-- docs/WIDGETS.md, trading side: the ticket and the watch.
-- A ticket is a one-off trade the user sets up by hand on a card. It becomes a trade request like any
-- other (pending, approved by the user, signed on their device when live); only its source is new.
alter table trade_requests drop constraint if exists trade_requests_source_check;
alter table trade_requests add constraint trade_requests_source_check check (source in ('chat', 'ticket', 'strategy', 'agent', 'system'));

-- A watch is a strategy with one signal, one trigger and no actions: it alerts and never trades. A draft
-- still needs valid limits, so they are small fixed values kept here, not in code.
insert into config (key, value) values
  ('watch.every_time_max_runs', '100'),   -- alerts an "every time" watch sends before it finishes (a "once" watch sends 1)
  ('watch.budget_usd', '1'),              -- limits.budgetUsd of a watch draft (never used: a watch has no actions)
  ('watch.max_per_trade_usd', '1'),       -- limits.maxPerTradeUsd of a watch draft (never used)
  ('watch.max_leverage', '1'),            -- limits.maxLeverage of a watch draft (never used)
  ('market.search_limit', '8'),           -- markets returned by /api/market/search when no limit is asked for
  ('market.search_max', '50')             -- the most markets one search may ask for
on conflict (key) do nothing;
