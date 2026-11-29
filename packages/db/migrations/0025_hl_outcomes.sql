-- Hyperliquid prediction markets (HIP-4 outcome markets), venue plugin hl-outcomes
-- (services/executor/src/venues/hl-outcomes.ts, packages/hl/src/outcomes.ts). Testnet only.
insert into config (key, value) values
  ('hl.outcome_max_slippage_bps', '200'),   -- how far a live outcome IOC order may cross the mid (bps of the price)
  ('hl.outcome_sz_decimals', '0'),          -- decimals of an outcome share size. UNVERIFIED: observed sizes are whole shares, one SDK says 5; confirm on a real fill
  ('hl.outcome_min_usd', '10'),             -- the least USD one outcome buy may spend (Hyperliquid's general $10 minimum order value; not confirmed for outcomes)
  ('hl.outcome_settle_every_secs', '60'),   -- how often open outcome positions are checked for settlement
  ('hl.outcome_meta_cache_secs', '60')      -- how long the outcome market list is kept before it is read again
on conflict (key) do nothing;
