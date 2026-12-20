-- Real money is off unless someone turns it on (owner 2026-12-20). 0024 and 0028 seeded sol/hl/evm
-- .mainnet_enabled as true for the owner's capped test, so every fresh database (a new server included) came up
-- able to trade real money. From here they start false; an admin turns one on through /api/admin/config (audited).
-- Tests that need a switch on turn it on for their own run in tome_test and put it back.
insert into config_audit (key, old_value, new_value)
  select key, value, 'false'::jsonb from config
  where key in ('sol.mainnet_enabled', 'hl.mainnet_enabled', 'evm.mainnet_enabled') and value <> 'false'::jsonb;
update config set value = 'false'::jsonb
  where key in ('sol.mainnet_enabled', 'hl.mainnet_enabled', 'evm.mainnet_enabled');
