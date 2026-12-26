-- Go live (owner 2026-12-26): testing is over and practice mode is removed completely. Every trade is live: real
-- money, mainnet, approved by the user and signed on their device. Nothing here moves money.

-- 1. Open practice positions are closed at their entry price: no profit or loss, history kept.
update positions set closed_at = now(), exit_px = entry_px, pnl_usd = 0
  where mode = 'practice' and closed_at is null;

-- 2. Practice trade requests still waiting for an answer or a signature end; they can never fill now.
update trade_requests set status = 'expired', result = '{"ok": false, "reason": "practice mode was removed; every trade is live now"}'
  where "order"->>'mode' = 'practice' and (status = 'pending' or (status = 'approved' and submitted_at is null));

-- 3. Practice strategies and agents move to alerts, so nothing starts trading real money by surprise. A running one
--    keeps running in alerts (it only tells the user); the user picks Live (asks before every trade) themselves.
update strategies set mode = 'alerts' where mode = 'practice';
update agents set mode = 'alerts' where mode = 'practice';

alter table strategies drop constraint if exists strategies_mode_check;
alter table strategies add constraint strategies_mode_check check (mode in ('alerts', 'live'));
alter table agents drop constraint if exists agents_mode_check;
alter table agents alter column mode set default 'alerts';
alter table agents add constraint agents_mode_check check (mode in ('alerts', 'live'));

-- 4. Practice settings go.
delete from config where key like 'practice.%' or key like 'fees.practice\_%' or key like '%.practice\_slippage\_bps';

-- 5. The practice USDC balance and its ledger go.
drop table if exists practice_ledger;
drop table if exists practice_cash;
