-- Workflow polish, lane W1 (docs/WORKFLOW-POLISH.md, owner 2026-12-24).

-- Sentiment triggers: Claude reads each new matching post or headline once per subject; the answer is kept
-- here so the same item is never paid for twice, whichever strategy sees it (services/signals/src/sentiment.ts).
create table if not exists signal_sentiment (
  reader text not null,                -- the item's source: "news", "x"
  item_id text not null,               -- the source's own id (headline link, post id)
  subject text not null,               -- who or what it was judged for, lower case
  sentiment text not null check (sentiment in ('positive', 'negative', 'neutral')),
  model text not null,                 -- model id and prompt hash it came from, e.g. claude-haiku-5-5#3f2a...
  classified_at timestamptz not null default now(),
  primary key (reader, item_id, subject)
);

-- Classifications made per strategy per UTC day, against signals.sentiment_max_per_day. Cache hits are free.
create table if not exists signal_sentiment_usage (
  scope text not null,                 -- strategy id
  day date not null,
  calls int not null default 0,
  primary key (scope, day)
);

-- The latest refused firing of a strategy (not enough practice USDC, or a limit), for the workflow page.
-- {actionId, reason: "cash"|"limit", message, cashUsd?, neededUsd?, at}. Cleared by the next fill, an edit or a start.
alter table strategies add column if not exists refusal jsonb;

insert into config (key, value) values
  -- Owner 2026-12-24: sentiment triggers, "with a daily cap". The most items Claude classifies for one
  -- strategy in a UTC day; past it items stay unclassified and the trigger has no reading.
  ('signals.sentiment_max_per_day', '50'),
  -- The model that classifies (a small one: one short call per new item), through packages/model.
  ('signals.sentiment_model', '"claude-haiku-5-5"'),
  -- The most characters of an item sent to the classifier.
  ('signals.sentiment_max_chars', '1000')
on conflict (key) do nothing;
