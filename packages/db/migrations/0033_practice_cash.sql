-- One practice USDC balance per user (owner 2026-12-23). Every practice fill debits it, every practice close
-- credits it, across all venues, with the venue's own fees. Keyed by user, never by account: practice accounts
-- are one bookkeeping row per venue, the cash is one number. services/executor/src/practice-cash.ts owns it.
create table if not exists practice_cash (
  user_id uuid primary key references users(id) on delete cascade,
  balance_usd numeric not null check (balance_usd >= 0),
  updated_at timestamptz not null default now()
);

-- Every change to a balance, signed (a debit is negative). balance_after is the balance once this row applied.
-- A fee is always its own row next to the open or close it belongs to.
create table if not exists practice_ledger (
  id bigserial primary key,
  user_id uuid not null references users(id) on delete cascade,
  kind text not null check (kind in ('seed', 'open', 'close', 'fee', 'settle', 'reset', 'adjust', 'liquidation')),
  amount_usd numeric not null,
  position_id uuid references positions(id) on delete set null,
  order_id uuid references orders(id) on delete set null,
  balance_after numeric not null,
  note text,
  created_at timestamptz not null default now()
);
create index if not exists practice_ledger_user on practice_ledger (user_id, id desc);

-- What a practice open took from the cash, fee excluded: the margin for a perp, the spend for spot and shares.
-- Null on positions opened before this migration (never charged): their close moves no cash.
alter table positions add column if not exists cost_usd numeric;
-- A practice perp's simulated liquidation price (Hyperliquid's isolated margin formula), watched by the engine.
alter table positions add column if not exists liq_px numeric;

-- Practice Hyperliquid perps and Solana devnet positions never recorded their network: take the account's.
update positions p set network = a.network from accounts a
  where a.id = p.account_id and p.network is null and p.mode = 'practice';

insert into config (key, value) values
  ('practice.starting_usd', '10000'),   -- practice USDC a new account starts with, and what a reset puts back
  ('practice.allow_reset', 'true'),     -- POST /api/practice/reset is allowed
  ('practice.ledger_limit', '50'),      -- GET /api/practice/ledger rows when no limit is asked
  ('practice.ledger_max', '500'),       -- the most rows one ledger read returns
  -- Hyperliquid: "The maintenance margin is half of the initial margin at max leverage"
  -- (https://hyperliquid.gitbook.io/hyperliquid-docs/trading/liquidations). A practice perp's maintenance margin
  -- is this share of 1 / (the market's max leverage), of the position's value.
  ('practice.maintenance_margin_frac', '0.5'),
  -- Fees charged in practice, in basis points, as each venue charges them live:
  -- Hyperliquid perps, base tier (tier 0) taker 0.045% on the position value, at open and at close
  -- (https://hyperliquid.gitbook.io/hyperliquid-docs/trading/fees). Practice fills cross the book, so taker.
  -- HIP-3 markets may set their own fee; the base rate is used for them too.
  ('fees.practice_hl_taker_bps', '4.5'),
  -- Hyperliquid prediction markets: "Outcome trading only charges fees when closing or settling, not when opening
  -- outcome positions" (https://hyperliquid.gitbook.io/hyperliquid-docs/trading/fees). The rate itself is not
  -- published there, on the HIP-4 page or in the contract specifications (checked 2026-12-24), so it is 0 until it is.
  ('fees.practice_hl_outcome_close_bps', '0'),
  -- Solana devnet testamm: the pool charges no fee (programs/testamm/src/lib.rs swap: out = r_out * in / (r_in + in)),
  -- and the quote is that same formula, so there is nothing to add.
  ('fees.practice_sol_devnet_bps', '0'),
  -- Uniswap v3 on the EVM testnets: the pool fee tier is already taken inside the QuoterV2 quote practice fills
  -- at (https://docs.uniswap.org/contracts/v3/reference/periphery/lens/QuoterV2). Adding it again would count it twice.
  ('fees.practice_evm_bps', '0')
  -- Jupiter (Solana mainnet): route pool fees are inside the quote; tome's own platform fee is the existing
  -- fees.jup_platform_bps, charged in practice exactly when it is charged live (fees.jup_fee_account set).
on conflict (key) do nothing;
