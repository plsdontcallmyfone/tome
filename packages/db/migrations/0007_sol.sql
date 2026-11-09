-- B1 (docs/BACKEND.md): Solana trading through the mandate vault, devnet only.

-- The vault a user opened: accounts.mandate holds the mandate address once it is confirmed on chain.
alter table accounts add column if not exists mandate_id numeric;          -- the u64 id in the mandate's address
alter table accounts add column if not exists mandate_opened_at timestamptz; -- set by /api/sol/connect/finish after the on-chain check

insert into config (key, value) values
  ('sol.agent_fee_lamports', '10000000'),      -- SOL the user sends tome's trading key at open, for network fees (0.01 SOL)
  ('sol.max_slippage_bps', '100'),             -- least output accepted = fresh pool quote less this
  ('sol.practice_slippage_bps', '5'),          -- practice fills, same as Hyperliquid practice
  ('sol.perf_fee_bps', '1000'),                -- performance fee written into a new mandate's terms (program cap 5000)
  ('sol.settle_interval_secs', '86400'),       -- least time between settles, written into a new mandate's terms
  ('sol.fee_to', '"J4zfTyDwwm8x1mAMVvnXCwFQk1NG1zUuDH2RKSPU42V4"'), -- receives the performance fee (devnet treasury)
  ('sol.min_deposit_lamports', '50000000'),    -- smallest first deposit (0.05 SOL)
  ('sol.max_trades_per_window', '200'),        -- cap on the trades-per-window a user may set
  ('sol.min_agent_lamports', '2000000')        -- below this the trading key cannot pay fees; status says so
on conflict (key) do nothing;

-- The program charges no fee per swap (only the performance fee and royalty at settle), so this key is
-- not used by any code. Kept, and labelled, so nobody assumes it is charged.
update config set updated_by = 'unused: the mandate program has no per-swap fee (see 0007_sol.sql)' where key = 'fees.sol_swap_bps';
