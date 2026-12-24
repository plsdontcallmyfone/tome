# Workflow polish (owner 2026-12-24)

Target look: `docs/refs/workflow-target-2026-12-24.png`. The graph runs left to right on a dotted canvas:
- a Signal card that shows the matched post (source icon, name, handle, time, Match tag, View post);
- Trigger nodes with Positive and Negative sentiment chips and a Met or Not met status;
- rich Action cards written as a sentence with the trigger inline ("If [Positive: Good news for Anthropic?] says yes, buy ≤ $5 of ANTHROPIC.YES"), each with:
  - a live price chart, showing price and change %, with range tabs 1H 6H 1D 1W 1M;
  - a footer such as Allocate $20, Perpetual 5x;
  - a status chip: Waiting, or Completed N×;
- a collapse chevron on each node;
- a Replay button that plays the last firing along the edges.

Owner decisions:
- Sentiment triggers: yes, Claude classifies each new matching post, with a daily cap.
- Stop: both choices, "Stop watching" (positions stay open) and "Stop and close".
- Narrow screens (under 700px): the same cards stacked vertically.

Review findings: the strategy-review agent's report from 2026-12-24 (not saved as a file).

## Contracts between the lanes

Lane W1 owns backend and data; Lane W2 owns UI. W2 builds against these shapes and stubs them if W1 has not landed yet.

- **`GET /api/strategies/:id`**:
  - `pending[]` items gain `actionId` (from the request's `order.action.id`).
  - `actionRuns` stays.
  - New `spend: { budgetUsd, perTradeUsd, maxRuns, runs, dailyLossUsd, expiresAt, checkEverySecs, usedUsd }` (null where unset).
  - New `lastCheckedAt`.
  - New `refusal: { actionId, reason: "cash"|"limit", message, cashUsd?, neededUsd? } | null`: the latest refused firing, held until the next fill or edit.
- **`GET /api/strategies/:id/pnl`** gains `feesUsd` and `netUsd` (practice ledger `fee` rows joined via position, plus live fees where recorded).
- **`POST /api/strategies/:id/start`** in practice refuses with `{ error, cashUsd, neededUsd }` when cash is below the first open's margin plus its estimated fee.
- **`POST /api/strategies/:id/stop {close: boolean}`**:
  - `close: false` stops watching and leaves positions open, with their stop and target still managed (practice by the engine watcher, live resting on the venue).
  - `close: true` is today's behaviour.
- **A refused practice firing (`PracticeCashError`)** is treated like a limit:
  - a "limit" notification titled "Not enough practice USDC";
  - a hold or cooldown (reuse `trade.reask_cooldown_secs`), so it does not retry every evaluation;
  - `refusal` is set for the page;
  - no `last_error` flicker.
- **Signal detail items** gain optional `source` ("x" | "news" | other reader kinds), `handle`, `avatar` (only when the reader has them), `match: boolean` (the item that satisfied the trigger), and `sentiment?: "positive"|"negative"|"neutral"`.
- **Sentiment:**
  - New trigger operators `sentiment_positive` and `sentiment_negative` on news and x_posts signals, in packages/core/src/strategy.ts and services/signals/src/triggers.ts.
  - A classifier step in the news and X readers calls Claude through packages/model, once per new item, and caches the result per item id.
  - Config caps (admin-editable): `signals.sentiment_max_per_day` per strategy, plus the model id. Past the cap, items stay unclassified and the trigger reads "No reading".
  - The chat tools (draft_strategy) can draft these triggers; add one line to chat.md.
- **Charts:**
  - `GET /api/market/candles` accepts `outcome:<id>:<side>` (mapped with `outcomeCoin`), or a new `/api/outcomes/:id/history` if Hyperliquid has no candles for `#` coins. Verify against the testnet info API and say which.
  - Ranges gain 1H and 6H.
- **Migrations:** 0034 is taken by the attachments lane. W1 uses 0035, for the sentiment cache table, config rows, and anything else needed.

## Lane W2 (UI) scope

- **packages/ui-chat/src/workflow.tsx redesign** to the reference:
  - source icons and post card;
  - sentiment chips;
  - the action sentence with an inline trigger chip;
  - a compact chart variant with price, change % and range tabs (price-chart.tsx), and outcome cards (question, cents);
  - "Completed N×" for every strategy;
  - the Allocate and type footer;
  - collapse chevrons;
  - Replay, driven by `/evaluations` history and lighting edges in order. This is motion from real data, so it is allowed; no hover-lift.
- Fix "Asked" and fills matching by index: use `actionId`. Render the waiting TradeRequest inside its action node, with `cashAfterUsd`. Show `refusal` on its action node.
- **apps/web/app/strategies/[id]/page.tsx:**
  - a Spends strip with practice cash (`usePracticeBalance`), warning when the budget is above cash, and showing when an edit raised the budget;
  - a watching line ("Checking every N, last checked X ago");
  - the mode remembered from `st.mode`, with a one-line explainer for each mode and a Live readiness check before Start;
  - the Stop choices;
  - friendly copy for `last_error`, statuses and market names;
  - retry links and skeletons;
  - narrow screens (under 700px) show vertical steps, with the controls on a second row and pending requests pinned above.
- **strategy-side.tsx:** P&L "after fees" in practice USDC (`feesUsd`, `netUsd`), and friendly transaction lines.
- **The list page:** P&L and mode on each row.

## Rules

No em or en dashes anywhere. Geist sans, no monospace, no tiny uppercase eyebrows, no hover-lift or fade-up. Every number from data. Every cap is a config row.

## Strategies list (owner 2026-12-24)

Target: `docs/refs/strategies-list-target-2026-12-24.png`. Page title "Strategies." with the subtitle "Track holdings, review activity, and compare performance."
- A toolbar with search, a status filter ("All statuses") and a sort ("Newest first").
- A 3-column grid of cards (2 on tablets, 1 on phones). Each card has:
  - the name;
  - a one-sentence description;
  - the asset icons, overlapping, top right;
  - a live miniature of the strategy's graph (the Workflow component in a compact, non-interactive mode with real charts);
  - two tiles: Holdings (current value in USD) and All-time PnL (USD and %, green or red).
- A paused strategy shows a pause icon in place of the gear.

Contract (Lane W1): `GET /api/strategies` items gain:
- `description` (one plain sentence from the draft; generated deterministically from signals, triggers and actions, no model call);
- `assets[]` (tickers or market ids for icons);
- `holdingsUsd` (open positions at live mark, practice or live per the strategy's mode, null if unpriced);
- `pnlUsd` (all-time, after fees) and `pnlPct` (pnlUsd divided by the cost basis of all its positions, null when there is none).

Add query params `q`, `status`, `sort` (newest, oldest, pnl, holdings), or filter on the client if the list is small. Say which.
