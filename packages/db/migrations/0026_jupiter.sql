-- Solana mainnet spot through Jupiter (lane 2b, owner 2026-11-29: small capped swaps). The switch and the caps
-- are 0024's (sol.mainnet_enabled, sol.mainnet_max_trade_usd, sol.mainnet_max_daily_usd). These are the route's
-- own rows: slippage, the token safety checks a buy must pass, the compute budget, and tome's platform fee.
-- Every value is admin-editable; the executor reads them on every request (services/executor/src/venues/jupiter.ts).
insert into config (key, value) values
  ('sol.jup_max_slippage_bps', '100'),              -- worst price a live Jupiter swap accepts, in basis points
  ('sol.jup_min_liquidity_usd', '50000'),           -- a token needs at least this much pool liquidity (Jupiter tokens v2 "liquidity")
  ('sol.jup_min_organic_score', '30'),              -- Jupiter organicScore (0 to 100) a token needs at least
  ('sol.jup_max_top_holders_pct', '50'),            -- audit.topHoldersPercentage (0 to 100) a token may have at most
  ('sol.jup_max_buys_per_sell_1h', '10'),           -- buys per sell over the last hour at most (many buys and no sells reads as a token nobody can sell)
  ('sol.jup_min_age_hours', '24'),                  -- hours since the token's first pool (firstPool.createdAt) at least
  ('sol.jup_refuse_sus', 'true'),                   -- refuse a token Jupiter marks audit.isSus
  ('sol.jup_stock_tags', '["xstocks", "prestocks"]'), -- verified tokens with one of these tags are tokenized stocks: they keep mint and freeze authorities and an issuer holds most of the supply, so those two checks are skipped for them
  ('sol.jup_fee_reserve_lamports', '10000000'),     -- SOL kept back for the network fee and the rent of token accounts the swap opens
  ('sol.jup_cu_limit_fallback', '1400000'),         -- compute unit limit when the swap could not be simulated first (otherwise 1.2 x what the simulation used)
  ('sol.jup_max_cu_price_microlamports', '200000'), -- the priority fee price Jupiter suggests is clamped to this
  ('sol.jup_min_blocks_left', '40'),                -- a quote whose blockhash has fewer blocks left than this is fetched again before it is signed
  ('fees.jup_platform_bps', '0'),                   -- tome's platform fee on a Jupiter swap, basis points (needs fees.jup_fee_account)
  ('fees.jup_fee_account', 'null')                  -- the token account that collects that fee; null means no fee
on conflict (key) do nothing;
