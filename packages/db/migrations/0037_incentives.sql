-- The companion incentives program (owner 2026-12-25, docs/INCENTIVES.md).
--
-- 1. Activity from the companion: while "Teach tome" is in force, on sites the user allowed the extension to
--    see, the side panel sends batches of pointer samples (normalized to the viewport, with the kind of thing
--    under the pointer) and page research (domain, path, title, trading pairs seen, time on page). Never
--    keystrokes, form values, private fields, full page text or cookies. One row per batch.
-- 2. A receipt kind for those batches, `activity`, with no URL, pair or coordinate in it (receipts are public).
-- 3. The weekly pool: an amount and currency the admin sets (null until then: the page shows no figure), a
--    weight per receipt kind, and when a week starts. A person's share is their weighted receipts this week
--    over everyone's. No payout code reads these yet.
-- 4. Limits for the new route, and the capture settings the extension reads (sample spacing, flush interval).
-- Every value is a config row, editable through /api/admin/config and audited.

alter table data_receipts drop constraint if exists data_receipts_kind_check;
alter table data_receipts add constraint data_receipts_kind_check check (kind in ('idea', 'trade', 'decision', 'feedback', 'activity'));

create table contributions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id),
  origin text not null,                    -- https://host[:port], one of the sites the user allowed
  path text not null,                      -- the page path only: no query, no fragment
  title text not null default '',
  pairs text[] not null default '{}',      -- trading pairs or tickers seen on the page (e.g. BTC/USDC, $SOL)
  dwell_ms int not null default 0,         -- time the page was visible since the last batch
  points jsonb not null default '[]',      -- [{t, x, y, over}]: ms offset, 0..1 of the viewport, element kind
  n_points int not null default 0,
  content_sha256 text not null,            -- fingerprint of the stored batch (the receipt's content hash)
  receipt_id uuid references data_receipts(id),
  created_at timestamptz not null default now()
);
create index contributions_user on contributions (user_id, created_at desc);

insert into config (key, value) values
  -- the pool: nothing is shown or owed until the admin sets an amount
  ('incentives.pool_amount', 'null'),
  ('incentives.pool_currency', 'null'),
  -- a week starts on this ISO weekday (1 = Monday) at this hour, UTC
  ('incentives.week_starts', '{"weekday": 1, "hour_utc": 0}'),
  -- how much one receipt of each kind counts toward a share (equal until the admin decides otherwise)
  ('incentives.weights.idea', '1'),
  ('incentives.weights.trade', '1'),
  ('incentives.weights.decision', '1'),
  ('incentives.weights.feedback', '1'),
  ('incentives.weights.activity', '1'),
  -- the kill switch for the companion's capture (the extension stops sending when false)
  ('incentives.capture_enabled', 'true'),
  -- the extension keeps at most one pointer sample per this many ms, and sends a batch this often
  ('incentives.capture_sample_ms', '250'),
  ('incentives.capture_flush_secs', '30'),
  -- the route's limits: batches per user per minute, body size, samples and pairs per batch, title length
  ('limits.contrib_per_min', '12'),
  ('limits.contrib_max_body_kb', '64'),
  ('limits.contrib_max_points', '600'),
  ('limits.contrib_max_pairs', '20'),
  ('limits.contrib_max_title', '200'),
  -- the public program state, per IP
  ('limits.incentives_public_per_min', '60')
on conflict (key) do nothing;
