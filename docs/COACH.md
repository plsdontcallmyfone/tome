# Coach: tome visibly watches you trade, flags when you break your own rules, and learns from it

## Context

The owner wants tome-in-Chrome to also act as a trading companion you "teach". It visibly watches you trade, tells you when you're being high risk, overleveraged, breaking your own rules or closing positions early, and it treats all of it as data to refine tome's models. Rewards come later.

Owner decisions (2026-11-09):
- **Sites:** Hyperliquid's site first, checked against your real HL account. Any other site you allow gets general page watching.
- **When:** while the side panel is open, and also in the background if you allow that site. Watching is always visible.
- **Intervene:** speak up live, plus a check before you place an order. You can always go ahead.
- **Learning:** your own profile, plus tome's shared models, where each person's data counts by their proven track record.

**Depends on M2 (the extension, docs/M2-EXTENSION.md), which is being built now.** The coach reuses its side panel, per-site permissions, page tools, wallet and sign-in. This plan starts after M2 lands.

**Gap found while exploring:** today tome knows nothing about trades you place yourself. It records only orders tome placed, it wraps no fills/history endpoints for HL (no WebSocket either), reads no Solana history, has no per-user rules, and the web app never listens to `/api/events`. So the coach is mostly new code, but it plugs into existing loops, notify/SSE, merkle commits, `outcomeP` and the refit gate.

**Mainnet reads:** people trade with real money on HL mainnet, so the coach *reads* mainnet account data (public, read-only, by address). tome still never places mainnet orders; the testnet rule for execution is unchanged.

## What "visibly watching" means

- **Turning it on:** you press "Watch me trade" in the side panel, or allow a site for background watching. It's a new per-site permission kind `watch` (off / panel open / background), listed in settings, revocable in one click.
- **While tome watches a tab, you can always see it:**
  - a thin tome-colored border around the page;
  - a small pill in the corner ("tome is watching · Pause"), injected in a closed shadow DOM;
  - a toolbar badge.
- **The side panel's Live tab** shows a running log of what tome sees ("Opened ETH long 0.5 at 3,412, 10x") and what it says.
- **Background watching:**
  - It runs through content scripts registered only for the origins you allowed, via `chrome.scripting.registerContentScripts`.
  - The border and pill still show.
  - Comments arrive as Chrome notifications while the panel is closed.
- **Never hidden, never sensitive:** no watching without the pill. No password, seed or private-key fields are ever read. Nothing is watched on a site you haven't allowed.

## How it sees your trading (three sources, one timeline)

1. **HL account (ground truth).**
   - Server-side ingestion by address: `userFillsByTime` (paged), `historicalOrders`, `frontendOpenOrders` (stops and TP triggers), `clearinghouseState` (leverage, equity) and `userFunding`.
   - Polled every 60 s for every linked address, and every 10 s while a watch session is open.
   - Works even when you trade on HL's own site with its own 1-click agent key.
2. **HL page adapter** (app.hyperliquid.xyz, and the testnet site).
   - Reads the order form before you submit: coin, side, size, leverage, order type, and whether TP/SL is filled in.
   - Catches the click on the submit button (capture listener) and runs the pre-trade check first (see Intervene).
   - Each DOM reader is a small file with fixture tests. When HL's page changes, the adapter falls back to generic mode instead of guessing.
3. **Generic adapter** (any other allowed site).
   - On a meaningful change (form submit, a URL change, a new toast), it takes a throttled `page_read` snapshot.
   - The model pulls out a structured event (venue, market, side, size, leverage if shown), marked `confidence: page` and kept separate from HL's exact data.
   - At most N model calls per minute.

**Linking addresses:**
- Your tome wallet's EVM address links automatically.
- You can link others too. To count toward ratings and shared models, an address must be proven by signing with it.
- Unproven addresses get coaching only.

**The timeline:** fills are rebuilt into round trips (open, adds, partial closes, close), each with:
- entry and exit;
- the stop in effect over time;
- max adverse and max favorable move;
- funding paid;
- P&L;
- excess return in daily-vol units, using the same `outcomeP` maths as paper trades.

## Your rules ("teach tome")

- **`user_rules`**, set in chat ("teach tome your rules", through a `set_rules` tool that shows a card to confirm) or on the Coach page:
  - max leverage;
  - max risk per trade (% of equity at the stop);
  - stop required within N minutes;
  - max position % of equity;
  - daily loss limit;
  - max trades a day;
  - cool-off after N losses in a row;
  - allowed markets;
  - no new positions within X minutes of FOMC or CPI (from `data/catalysts`);
  - minimum hold or max hold.
- **Seeded from what you already told tome:** strategy draft limits (`packages/core/src/strategy.ts` Limits: maxLeverage, dailyLossUsd, maxPerTradeUsd) and `agents.risk`.
- **Learned suggestions:** tome proposes rules from your own history ("after 3 losses in a row your next trade loses 2x more on average; add a cool-off?"). You approve or ignore them, and every number traces to your round trips.

## What it flags (deterministic detectors in `packages/coach`, each with exact evidence)

| # | Behaviour | Definition (all thresholds are rule or config values, admin-editable) |
| --- | --- | --- |
| 1 | Overleveraged | position leverage or notional/equity above your rule |
| 2 | No stop | open position with no reduce-only trigger after N minutes |
| 3 | Stop moved away | stop trigger cancelled and replaced further from entry while losing |
| 4 | Too much risk per trade | (entry - stop) x size / equity above rule; no stop counts as the full position at risk |
| 5 | Revenge trade | new position within X minutes of a realised loss, size at least 1.5x your median |
| 6 | Tilt | trading on after N losses in a row, or past the daily loss limit |
| 7 | Overtrading | trades per day above rule or 2x your own 30-day baseline |
| 8 | Cutting winners early | winner closed before your own target or idea target while the thesis still holds; your winners' hold time vs losers' |
| 9 | Holding losers | price past your stated invalidation (rule, idea or strategy) and still open |
| 10 | Averaging down | adding to a losing position |
| 11 | Against your own plan | trade opposite to your live idea or strategy on that market, or a market outside your list |
| 12 | Event risk | new or larger position within X minutes of a scheduled FOMC or CPI |
| 13 | Concentration | one market, or one direction across correlated coins, above X% of equity |
| 14 | Chasing | entry after a move larger than k x daily vol in the last hour |
| 15 | Funding bleed | holding a position that pays more than X% a day in funding for more than Y hours |

Each flag stores `{kind, severity, evidence (numbers from the data), rule, round_trip}`. Live lines come from templates, so they are fast and every number traces. The model writes only the session review and longer explanations, and those are trace-checked like the chat evals.

## Intervene

- **Live:** a short line in the panel's Live tab and on the page pill (amber). Repeats are throttled. A notification when the panel is closed.
- **Before you place an order:**
  - On HL's site the adapter catches the submit and shows an inline check over the form: "12x is above your 5x rule. Risk at stop is 4.1% of equity (your rule: 1%). Place anyway / Edit". Place anyway lets the original click through.
  - When the tome wallet itself is asked to sign a trade, the approval window shows the same checks.
  - *Limit, said plainly:* HL's 1-click trading signs with the site's own key, so the wallet doesn't see those orders. The form check is what covers them.
- **Session review:** when you stop watching or the day ends, the Live tab shows a review: trades, rules kept or broken, money it cost or saved, measured against your own baseline. It's also saved as a chat you can continue.

## Learning (teaching tome)

- **Consent:** a separate switch, "Teach tome with my trading", off by default and apart from chat training. A data page shows every stored event, with delete-all.
- **Your profile** (`trader_profiles`, recomputed nightly):
  - win rate and payoff ratio;
  - hold time for winners vs losers (disposition ratio);
  - average leverage;
  - best and worst markets and hours;
  - which flags cost you money (your P&L after each flag kind vs your baseline).

  It feeds the coach's comments now, and your own agents later (M4: "trades like you, minus the flagged habits").
- **Shared models, weighted by track record:**
  - **Trader rating:** a Glicko-2 track kept separate from the idea-author rating. Each closed round trip is one game, using `outcomeP` on real entry and exit, and only proven addresses count. A person's weight in shared data = conservative rating (μ - 2φ) mapped to 0..1, so unproven or losing records count for about 0.
  - **Habit cost model:** across users, ridge regression on next-trade excess return vs flags present. It sits behind the same time-split holdout gate as the scorer (`refitGate`) and is weighted as above. Coach claims like "this habit costs traders about X" appear only once it passes the gate; until then the app says the data isn't there yet.
  - **Idea scorer:** real trades that express an idea (same market and direction, opened after the idea's commit timestamp) go in `trade_links`. They add outcome rows to the scorer refit, weighted by trader rating, alongside paper trades.
- **Proof:** round-trip fingerprints go into the devnet merkle memo as a separate batch (`tome-trades:<batch>:<root>`). Hashes only; the trades stay private.
- **Rewards:** deferred, as the owner said. The data model keeps per-user contribution and outcome so a reward rule can be added later. Rewards should pay for outcomes, never volume.

## Build pieces

- **packages/hl:**
  - info wrappers `userFillsByTime` (paged), `historicalOrders`, `frontendOpenOrders`, `userFunding`, `portfolio`;
  - mainnet read allowed for `InfoClient` (no order path);
  - an HL order-action decoder so the wallet approval can run the checks.
- **packages/coach (new, pure, unit-tested):**
  - `roundtrips(fills, orders)`;
  - `detect(ctx)` for the 15 detectors;
  - `checkOrder(draft, rules, account)` for the pre-trade check;
  - `profile(roundtrips)`;
  - `habitFeatures`;
  - templates.
- **services/coach (new):**
  - ingestion loop per linked address (60 s, or 10 s during a watch session);
  - detectors to `coach_flags` to `notify(userId, {type: "coach"})`;
  - nightly jobs: profiles, trader ratings, habit-model refit, trade commits;
  - started from server.ts like `startIdeaLoops`.
- **packages/db migration 0006:** `user_rules`, `linked_addresses` (proven flag), `venue_fills` (unique venue+network+tid), `venue_orders`, `round_trips`, `coach_events` (raw page events), `coach_flags`, `trader_profiles`, `trader_ratings`, `trade_links`, `trade_commits`, and `users.teach_opt_in`.
- **API:**
  - routes `/api/coach/{rules,addresses,events,flags,profile,session,review,data}`;
  - chat tools `my_trading` (profile and recent round trips), `set_rules` (card to confirm) and `review_session`;
  - `prompts/coach.md`, making the model **tome-1.2**, with eval cases for coach comments.
- **Extension:**
  - the `watch` permission kind;
  - dynamic content scripts;
  - border, pill and badge;
  - `notifications` permission;
  - HL adapter (form reader and submit check);
  - generic adapter;
  - the Live tab;
  - pre-sign checks in the approval window.
- **Web:**
  - Coach page (rules, linked addresses, profile, flag history, review list, data and delete);
  - a shell listener on `/api/events` for coach and engine events.

## Research while you browse (owner idea, 2026-11-09)

- **Turning it on:** a toggle in the side panel ("Research what I'm looking at"), off by default. It runs only on sites allowed for watching.
- **What triggers it:** the same site adapters that watch your trading also spot a ticker or trade on the page: the HL market in the URL or order form, a token page, a cashtag on X, a stock page.
- **What it does:** a background research run per ticker, made of tool calls only, no page actions:
  - `market_quote` and `read_signal` (funding, OI, RSI);
  - upcoming FOMC and CPI from `data/catalysts`, plus that market's measured moves around them (catalyst betas);
  - `find_ideas` (tome ideas on it, yours included);
  - your open position and the rules that apply.
- **The result** is a compact card in the panel's Live tab, and the page pill shows "research ready". Every number traces to a tool result.
- **Cost control:**
  - each ticker is cached for 15 minutes (config `research.ticker_ttl_secs`);
  - at most N runs per hour (config `research.max_per_hour`);
  - the model writes only the 2 to 3 line summary;
  - the data parts are templated.
- **Not wired yet:** news and X posts. The card says so rather than guessing.
- **When:** built with C3, since it needs the adapters and Live tab, as **C3b**.

## Order

- **C1:** HL ingestion, round trips and detectors, all server-side.
  - Testable with no browser: link an address and see its flags.
- **C2:** rules (chat and page), coach flags in web and chat, consent switch, data page.
- **C3:** extension watch mode: border, pill, badge, Live tab, HL adapter with the pre-trade check, background mode and notifications.
- **C3b:** research while you browse (needs the C3 adapters and the Live tab).
- **C4:** generic adapter for other sites.
- **C5:** learning: profiles, trader rating, habit model behind the gate, trade links into the scorer, trade commits, tome-1.2 evals.

## Verification

- **Unit tests (packages/coach):** test-only synthetic fill sequences, never shown in the UI.
  - one per detector, firing and not firing;
  - round-trip rebuild through partial closes and flips;
  - `checkOrder` against each rule;
  - profile maths;
  - habit-model gate rejects a worse fit.
- **Ingestion against real HL data:**
  - mainnet read-only on one public, active address, with paging past 2000 fills and round trips that add up to HL's own `closedPnl`;
  - the testnet master address 0x4084...92f7.
- **Headless e2e** (Playwright Chromium, ports 12220-12229, never the owner's Chrome). A local HL-like test page with an order form, then:
  1. Allow watch: the border and pill appear.
  2. Type 12x with a 5x rule: a live line appears.
  3. Press submit: the pre-trade check overlay appears, and Place anyway passes the click through.
  4. Close the panel with background on: the badge stays and a notification fires.
  5. Revoke: the border disappears.
- **API tests on tome_test:** flags reach `/api/events`, rules apply, delete-all empties every coach table for the user.
- **Screenshots:** Live tab, pill, pre-trade overlay, Coach page, light and dark, no console errors.
- **Evals:** coach comment cases (numbers trace to evidence, no invented figures), run before the tome-1.2 bump.
