-- Builder that collects tome's Hyperliquid fee. Testnet: the tome master wallet. Editable like every fee.
insert into config (key, value) values ('fees.builder_address', '"0x408430d0a5ef8b117407f561f3905f47e0b492f7"')
on conflict (key) do nothing;

-- Engine bookkeeping: when a strategy was last evaluated.
alter table strategies add column if not exists last_eval_at timestamptz;
alter table strategies add column if not exists last_error text;
