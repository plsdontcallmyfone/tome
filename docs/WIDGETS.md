# Widgets: the contract between the API and the cards (follow-up to docs/WORKFLOW.md, owner 2026-11-11)

Free, keyless data only. Every card names its source. No invented numbers: a value that cannot be read is
null and the card says so. tome always asks before a trade: nothing here places an order by itself.
Tools live in `services/api/src/widget-data.ts` and `widget-trade.ts` (their own defs, runner and routes);
cards live in `packages/ui-chat/src/market-cards.tsx` (research cards) and `widgets.tsx` (ticket, watch, chart parts). A tool returns `{ result, card: { kind, data } }`.

## Data side (`widget-data.ts`, plus signal detail)

- **Signal detail (part D).** `Reading` (ok) gains optional `detail: { items?: Item[]; question?: string; url?: string; label?: string }`
  with `Item = { title: string; by?: string; url?: string; at: string }` (ISO time).
  news: items (headline, feed name as `by`, link); x_posts / x_mentions: items (text as `title`, `@handle`
  as `by`, `https://x.com/<handle>/status/<id>`); forecast / polymarket: `question` and `url`;
  fear_greed: `label` (e.g. "Greed"). The engine stores it: `evaluations.detail jsonb` = `{ [signalId]: detail }`
  (newest few items per signal, capped by config). `GET /api/strategies/:id` `lastEval` gains `detail`;
  the `evaluation` event gains `detail`. The `read_signal` tool result and its `signal` card data gain
  `reading.detail`.
- **`fear_greed` tool** (no input) -> card `{ kind: "fear_greed", data: { value, label, at, source: "alternative.me" } }`.
  `GET /api/market/fear-greed?range=1M|3M|1Y|ALL` -> `{ range, latest: { value, label, at }, points: [[tMs, value]], source }`.
- **`news` tool** `{ query?: string, limit?: number }` -> card `{ kind: "news", data: { query: string | null, items: Item[] } }`
  (Item.by = feed name), newest first, from the configured RSS feeds (`signals.news_feeds`). Headlines and links only.
- **`posts` tool** `{ handle: string, limit?: number }` -> card `{ kind: "posts", data: { handle, items: Item[], error?: string } }`
  through the existing Apify reader; `error` says plainly when the token is missing.
- **`top_traders` tool** `{ venue: "polymarket" | "hyperliquid", period: "day" | "week" | "month" | "all" }` ->
  card `{ kind: "traders", data: { venue, period, rows: { rank, name: string | null, address, pnlUsd, volumeUsd: number | null }[], source } }` (top 20).
  `GET /api/traders/trades?venue=polymarket&address=0x..` -> `{ rows: { side, outcome, title, sizeUsd, price, at, url }[] }`.
  The Hyperliquid leaderboard file is about 40 MB: fetch server-side, keep only what is needed, cache (config TTL).

## Trading side (`widget-trade.ts`)

- `GET /api/market/perp?coin=` -> `{ coin, mark, mid, oracle, basisPct, fundingPctPerHour, openInterestUsd, volume24hUsd, change24hPct, maxLeverage, source }`
  (basisPct = (mark - oracle) / oracle * 100). 404 `{ error }` when not listed.
- `GET /api/market/search?q=&limit=` -> `{ rows: { coin, mark, maxLeverage, volume24hUsd }[] }` (prefix and substring match, by volume).
- `GET /api/market/candles` (exists in server.ts) gains `&full=1` -> `points: [[t, o, h, l, c]]`; without it, closes as today.
- **Ticket.** `quick_trade` tool `{ market, side?: "long" | "short", sizeUsd?, leverage?, stopPct?, targetPct?, mode?: "practice" | "live" }`
  -> card `{ kind: "ticket", data: { market, side, sizeUsd, leverage, stopPct, targetPct, mode } }` (unset fields null). It places nothing.
  `GET /api/trades/ticket-info` -> `{ slippageBps: { practice, live }, userMaxLeverage: number | null, maxPerTradeUsd: number | null }` (from config and the user's account limits).
  `POST /api/trades` `{ venue: "hyperliquid", market, side, sizeUsd, leverage, stopPct?, targetPct?, mode }` -> 200 `{ id, request }`
  exactly as `propose_trade` builds it (a pending trade request, source "ticket"); 400 `{ error }` on a limit or bad input.
  The card then shows the normal `TradeRequest` card for that id, so approval, signing and expiry are unchanged.
- **Watch.** `watch` tool `{ name, signal: Signal, trigger: { op, value?, windowSecs?, label }, frequency: "once" | "every_time" }`
  -> saves a strategy whose draft has `watch: true`, one signal, one trigger and no actions, and returns card
  `{ kind: "watch", data: { id, draft } }`. A watch can only run in alerts mode (start refuses practice and live);
  when its trigger holds the engine sends an alert notification and counts a run (`limits.maxRuns`: 1 for once,
  config `watch.every_time_max_runs` for every time). The card starts and stops it with the existing
  `/api/strategies/:id/start` (mode alerts) and `/stop`, and reads `/api/strategies/:id` for the live value.
- **Portfolio.** `GET /api/portfolio?mode=practice|live` -> `{ mode, realisedUsd, unrealisedUsd: number | null, closed, points: [[tMs, cumulativeUsd]],
  open: { id, strategyId: string | null, strategyName: string | null, market, side, size, entryPx, stopPx, targetPx, markPx: number | null, unrealisedUsd: number | null, openedAt }[],
  activity: (the rows of /api/strategies/:id/activity plus strategyId, strategyName)[] }` across strategies and one-off trades. Never mixes modes.

## Research cards (2026-12-24)

The landing page's widget design (`.wx` in `packages/ui-chat/src/styles.css`), filled with tool results.

- **Prediction markets.** `find_outcomes` `{ query?, limit?, network? }` -> card `{ kind: "outcomes", data: { network, markets } }`. Mainnet by
  default (reading only), most traded today first; testnet odds are labelled as not real. A row opens the market:
  `GET /api/outcomes/<id>?network=` every 10 s and `GET /api/outcomes/<id>/history?range=1D|1W|1M|ALL&network=` ->
  `{ range, points: [[tMs, yesPrice]] }`. Yes and No send a chat message; the trade is still asked for as usual.
- **Portfolio.** `my_portfolio` `{ mode? }` -> card `{ kind: "portfolio", data: GET /api/portfolio's answer }`.
- Options flow and ETF flows from the landing page have no card: no free source.
- Look at them: `services/api/evals/cards-serve.ts` with `apps/extension/scripts/cards-look.mjs`.
