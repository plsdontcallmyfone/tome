-- Model spend for all users together per UTC day (services/api/src/ops.ts usageToday). Every new sign-in is a new
-- user, so limits.llm_daily_usd alone does not bound the bill. 0 turns the shared cap off. Admin-editable.
insert into config (key, value) values ('limits.llm_global_daily_usd', '50') on conflict (key) do nothing;
