# tome: the workflow view (strategy as a live node graph)

## Context

The owner asked for "the workflow part that catalyst.app has" and marked it important, with a screenshot of
Catalyst's strategy page: a node graph (Signal, Trigger, Action) under "Workflow History", and a right column
with a PnL chart, holdings and transactions. Research of Catalyst's public demos and blog (the app is behind
a waitlist) shows: the graph is built from a chat prompt, nodes carry live widgets and status, values on
action nodes are editable in place, a side chat takes "ask for a workflow change", and past revisions are
listed.

tome already stores exactly this structure. A strategy draft (`packages/core/src/strategy.ts`) is signals,
triggers (each watching one signal) and actions; the engine evaluates it and writes `evaluations`; actions
raise trade requests the user approves. Today it is drawn as a vertical chain inside a card
(`Strategy` in `packages/ui-chat/src/cards.tsx`), there is no strategy page, a draft cannot be edited, and
every `draft_strategy` call makes a new row. So this is mostly a new way to draw, edit and follow what
exists, plus a few missing routes.

Rules that stay in force: tome always asks before a trade; testnets only; no invented numbers (every figure
traced to a stored row or a live read); no em dashes, no caps eyebrows, no monospace; the owner's TOME face
only; motion is welcome on tome.

## What gets built

### 1. Strategy page with the graph (`apps/web/app/strategies/[id]/page.tsx`)
- Layout as in the reference: graph canvas on the left under a "Workflow" header with the revision switcher;
  right column with PnL, Holdings / Transactions tabs; a collapsible side chat at the bottom right
  ("Ask for a change").
- The strategies list rows link here; the chat's strategy card gets an "Open workflow" link.
- Narrow screens and the extension panel keep the vertical chain (the panel is too narrow for a canvas) with
  the same link to the web page.

### 2. The graph (`packages/ui-chat/src/workflow.tsx`, new; no graph library)
- Three columns left to right: Signals, Triggers, Actions, on a dotted-grid canvas with pan and zoom
  (buttons and trackpad). Layout is computed, not dragged: rows are ordered so edges cross as little as
  possible; edges are right-angle rounded SVG paths.
- Edges come from the data: each trigger connects to the signal it names (`Trigger.signal`); triggers
  connect to actions. Today all triggers must hold for every action, so every trigger connects to every
  action through one "all of these" join. Section 6 adds per-action triggers.
- Signal node: tab header "Signal", label, and a live body by kind:
  - price, indicator: the existing `PriceChart` (`packages/ui-chat/src/price-chart.tsx`);
  - funding, open interest, fear and greed, polymarket, forecast, counts: current value plus a small line
    of this strategy's own readings from `evaluations.values` (only what was actually recorded);
  - x_posts, news: the latest matching item with a "Match" tag when the reader returns one, otherwise the
    count. A kind that is not wired (liquidations) says so on the node.
- Trigger node: the sentence with chips for value and threshold in words ("greater than"), and a status
  pill: Met, Not yet, Checking, or No reading.
- Action node: "Long ETH on Hyperliquid", Margin, Take, Stop (each with a pencil for in-place edit), the
  price chart, leverage footer, and a status pill: Waiting, Asked (a trade request is pending, with Approve
  right there using the existing `TradeRequest` card), Filled, Practice fill, Refused (with the reason).
- Live updates come from the existing events stream (`GET /api/events`: `evaluation`, `action`, `exit`,
  `trade_request`, `trade_update`) instead of polling. A node pulses once when its state changes, and the
  edge into an action lights when its triggers are met.

### 3. Editing and revisions
- New table `strategy_revisions` (id, strategy_id, n, draft, note, source: chat | edit, created_at) and a
  `revision` column on `strategies`. The first revision is the draft as created.
- `POST /api/strategies/:id/draft` saves a new revision after `StrategyDraft` validation and the same
  leverage and market checks `draft_strategy` runs. A running strategy must be stopped first; the page
  offers "Stop and edit". Nothing changes what is running without the user pressing Start again.
- In-place edits (margin, leverage, take, stop, threshold, check interval, budget) call that route.
- "Ask for a change" side chat: the chat gets the current draft as context and a new tool `revise_strategy`
  (strategy id + full new draft) that saves a revision instead of creating a new strategy. `draft_strategy`
  keeps creating new ones.
- Revision switcher: newest first, each with its number, date, note and run count; choosing an old one
  shows its graph read-only with "Restore as new revision".

### 4. Right column (real data only)
- PnL: realised PnL from this strategy's closed `positions.pnl_usd` as a cumulative step line over time,
  ending in a live point that adds today's unrealised from the existing `dayPnl({strategyId})`
  (`services/executor/src/guard.ts`). Range switch 1D, 1W, 1M, ALL. With no closed positions it says so
  instead of drawing a flat line. Practice and live are never mixed: a Practice / Live switch, labelled.
- Holdings: open positions by market with entry, size, stop, target and unrealised result, and a
  part-of-whole bar of exposure by market (a bar reads better than a donut at 2 to 4 holdings; one holding
  shows just the row).
- Transactions: this strategy's orders and trade requests, newest first: what, size, price, status,
  time, and for a refused or expired request the reason.
- New routes: `GET /api/strategies/:id/evaluations?limit=` (readings for the node sparklines),
  `GET /api/strategies/:id/pnl?mode=&range=`, `GET /api/strategies/:id/activity` (orders + requests).

### 5. From chat
- When tome drafts a strategy in the web chat, the card shows the graph in compact form when the column is
  wide enough, else the chain, plus "Open workflow".
- The step lines tome shows while working ("Reading the market", "Drafting the workflow") already exist as
  act lines; they are reworded to match.

### 6. Branches (after 1 to 5 work)
- Catalyst's graphs branch: one trigger leads to one action, another trigger to a different action.
- Add optional `when: string[]` (trigger ids) to `Action` in `packages/core/src/strategy.ts`; absent means
  all triggers, so every stored draft keeps its meaning. The engine fires each action when its own triggers
  hold (`services/engine/src/engine.ts`, `services/signals/src/triggers.ts`), still through
  `requestTrade`, still asking first. The graph then draws real fan-out. The model prompt and the
  `draft_strategy` schema description are updated to use it.

## Phases (each ends with tests passing, screenshots looked at, and a commit)
- W1. Routes and migration: revisions, save draft, evaluations, pnl, activity; `revise_strategy` tool.
- W2. Graph component, read-only, live from the events stream; strategy page with the graph.
- W3. Right column: PnL, holdings, transactions.
- W4. Editing in place, revision switcher, side chat for changes.
- W5. Chat card compact graph and links; extension card link.
- W6. Branches (`Action.when`), engine and tests.

## Not in this plan
The other Catalyst widgets (perp card with candles, options flow, ETF flows, news feed, X posts feed, top
traders, quick-trade ticket, watch card). Listed for a later pass; the quick-trade ticket and the watch card
are the two that fit tome best.

## Verification
- API: tests for save-draft validation (bad leverage, unknown signal id refused), revision numbering,
  restore, refusing an edit while running, pnl series against seeded positions (sum equals `pnl_usd`),
  activity ordering; `Action.when` engine tests (only the action whose triggers hold raises a request).
- Headless (never the owner's Chrome): open a seeded strategy page, check node count and edges match the
  draft, start it in practice mode, watch a trigger flip to Met and an action to Asked, approve, see Filled
  and the transaction row; edit the stop, see a new revision; ask the side chat for a change and see the
  graph update; restore an old revision. Screenshots at 1280 and 390 wide, looked at.
- Full run: `TOME_DATABASE_URL=postgres:///tome_test TOME_SETTLE=0 TOME_AGENTS=0 pnpm -r --workspace-concurrency=1 test`.

## Workflow polish, lane W1 (built 2026-12-24, docs/WORKFLOW-POLISH.md)
Backend and data for the polish pass; migration 0035 (sentiment cache and daily usage, `strategies.refusal`,
config `signals.sentiment_max_per_day`, `signals.sentiment_model`, `signals.sentiment_max_chars`).
- Sentiment triggers: ops `sentiment_positive` / `sentiment_negative` (optional `subject`, `value` = how many
  items, default 1) on news and x_posts signals. The step runs in the engine after the reads
  (`judgeSentiment` in services/signals/src/sentiment.ts), not inside the readers, because the subject comes
  from the trigger and the reader cache is shared by every strategy. The classifier (packages/model
  `classifySentiment`, prompt `prompts/sentiment.md`, hashed on its own) is registered by the API at start
  and records usage as purpose `sentiment`. Tallies are stored in `evaluations.met._sentiment`.
- Outcome charts: Hyperliquid answers `candleSnapshot` for the outcome book coin `#<enc>` (testnet, checked
  2026-12-24), so `GET /api/market/candles?coin=outcome:<id>:<side>` maps with `outcomeCoin` and reads the
  outcome's network (testnet unless `network=mainnet`). No separate history route.
- Live fees: only `orders.fee_builder` is a recorded live fee, and nothing writes it yet, so live `feesUsd`
  and `netUsd` are null.
