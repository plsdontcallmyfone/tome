-- W6 (docs/WORKFLOW.md): branches. An action may name the triggers it waits on (`when`), so the actions of
-- one strategy no longer fire together and a single run counter is not enough. action_runs counts, per
-- action id, how many times that action has run: a trade request of it executed, or its alert was sent.
-- strategies.runs keeps its meaning (firings with something executed) and still decides for a strategy
-- without branches.
alter table strategies add column if not exists action_runs jsonb not null default '{}';
