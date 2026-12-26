# The companion incentives program

Owner's direction, 2026-12-23. The sign-up flow shows the short version (`Rewards` in
`apps/web/components/onboarding.tsx`); this is the reasoning behind it and what still has to be decided.

## The idea

Trading is moving to AI agents. Agents are only as good as the data they learn from, and the data that exists
today is the wrong half of the picture:

- **What is public:** prices, order books, fills, wallet histories. Every lab and every fund can download them,
  so nobody gets an edge from them.
- **What nobody has:** the reasoning around a trade. What the person was looking at when the idea came, what
  they asked for in their own words, the plan they were shown, whether they approved it or turned it down (and
  why), and how it turned out, including the trades they passed on.

That second half is the data an agent needs to learn judgement rather than price patterns, and it cannot be
scraped. It only exists where a person and a trading assistant work together, with the person's consent.

The tome companion (the Chrome extension) sits exactly there. It sees the page the person trades from, the chat,
the plan, the ask, the yes or no, and the result. We think this is some of the most valuable data going into
2027, because the agent wave needs it and almost nobody is set up to collect it honestly. Our view is that the
people who produce it should be paid for it, and the program is how.

## How it works

It reuses what tome already has (CLAUDE.md, "Data receipts and consent"):

1. **Opt in, once, on purpose.** "Teach tome" on the Data page. Nothing is used before it is on, there are no
   pre-ticked boxes, and turning it off stops all future use at once.
2. **Every contribution gets a receipt.** Ideas, trade fingerprints, decisions (approve, reject, expire) and
   feedback each get a public trace-v1.0 receipt: a hash that proves the item was counted, with no content,
   amounts, markets, addresses or names. Anyone can check one on `/verify`.
3. **Rewards are credited against receipts.** A credit is stamped on the receipt itself
   (`payment_credited`), so a contributor can prove what was counted and when it was paid.
4. **The companion counts most.** The extension captures the full loop (page, ask, decision, outcome), so its
   contributions are the richest. That is why the program is tied to the companion, and why the sign-up flow
   points to it.

## Why people can trust it

- Consent is versioned: each receipt names the terms version the person accepted.
- Receipts are public and anchored (Solana devnet today, Trace when keys arrive), and they can only be appended
  to, never changed.
- Keys never leave the person's device, and tome still asks before every trade. The program adds nothing that
  could move money.

## The program as built (owner 2026-12-25)

Owner's decisions: collection is opt-in and only on allowed sites; rewards are a weekly pool split by share;
the program has its own page, `/incentives` (the Rewards menu entry and footer link point to it, `/rewards`
redirects there), and the essay `/incentives/live-trading-data`.

**What the companion collects** (apps/extension `src/shared/tome/page-capture.ts`, `src/sidepanel/collect.ts`),
only while the panel is open and signed in, Teach tome is in force (`GET /api/consent`), the program switch
`incentives.capture_enabled` is on, the user has not paused it (`tome:collect-paused`), and the tab is on a site
the user allowed (tome's "always" sites and this panel's "Allow for now" ones, with Chrome's access):

- pointer samples: `t` (ms since the batch began), `x`, `y` (share of the viewport, 3 decimals), `over`
  (price, chart, order_form, button, link, text, other; decided in the page, from tags, roles and class names
  and the element's own short text matched against a price pattern; nothing of it is sent). At most one per
  `incentives.capture_sample_ms`, at most `limits.contrib_max_points` per batch.
- page research: `origin`, `path` (no query or fragment; id, address, hash and email segments become `*`),
  `title` (addresses, hashes and emails become `*`), `pairs` (pairs like BTC/USDC, ETH-USD, SOL-PERP and
  cashtags like $SOL matched in the title, path and visible text nodes; only the matches leave the page, at
  most `limits.contrib_max_pairs`), `dwellMs` (time the page was visible since the last batch).
- `allowedSites`: the user's allowed origins, which the server checks the batch's origin against.

Never: keystrokes, any field's value, password or hidden fields (not even classified), page text, cookies or
storage, anything from a site not allowed. A batch is sent every `incentives.capture_flush_secs`.

**Server** (`services/api/src/incentives-routes.ts`, migration 0037, table `contributions`):
`POST /api/contributions` (access token or web sign-in; 400 for anything that looks like a key, with the signer
registry's sentence; 409 without consent in force or with the program switch off; 403 when the origin is not in
the reported allowed list; 400 off-shape, including a query in the path or any extra field; 413 over
`limits.contrib_max_body_kb`; 429 over `limits.contrib_per_min`). Each stored batch gets an `activity` receipt
whose public fields are only `source`, `pointer`, `research` (no URL, pair or coordinate). `GET /api/incentives`
(public, `limits.incentives_public_per_min` per IP): pool (null until `incentives.pool_amount` is set; currency
`incentives.pool_currency`), weights (`incentives.weights.<idea|trade|decision|feedback|activity>`), this week's
window (`incentives.week_starts` {weekday, hour_utc}, UTC) and how many people have counted receipts, plus the
capture settings the extension reads. `GET /api/incentives/me`: the caller's counted receipts this week by kind,
weighted points, everyone's total and the share (null while nobody has any). A receipt whose consent was
withdrawn is not counted. There is no payout code.

**Shown in the panel:** a line under "Sees": "Collecting on <site>" with a Pause button (the dot pulses when the
page script has kept new samples), "Collection paused" with Resume, "Not collecting on <site>: only on sites you
allowed", or "Not collecting. Turn on Teach tome". The Sees dot is grey on a site not allowed.

Checks: `services/api/test/incentives.it.test.ts` (11), the receipts test for the new kind,
`apps/extension/src/sidepanel/collect.spec.ts` (9), `apps/extension/scripts/collect-check.mjs` (38, headless:
watching glow, collecting, pause, a never-allowed site, consent withdrawn, panel close).

## Built and open

Built: consent and withdrawal, receipts for ideas, trade fingerprints, royalty credits and companion activity,
public verify, the sign-up flow's explanation, the weekly pool's state and shares, the incentives page and essay.

Open, for the owner to decide before the program pays anything:

- **What a reward is:** the currency or token, and where it is paid (`incentives.pool_currency`).
- **How much:** `incentives.pool_amount` per week (null: the page says the first pool size is announced at launch).
- **Weights:** every kind counts 1 until the admin changes `incentives.weights.*`.
- **Payout:** nothing pays yet; a payout would credit each receipt (`payment_credited`) and send the share.
- **Store disclosure:** the Chrome Web Store data answers and an in-product disclosure are drafted in
  `apps/extension/store-listing/LISTING.md`; Chrome's single-purpose policy should be read against the program.
- **Receipts not built yet:** decisions (D3) and chat feedback (D4) are designed in docs/DATA.md but not issued.
- **Terms:** the data terms are still "draft-1" and do not yet name the companion's cursor and page-research
  collection or the pool. A new terms version (a new `terms_versions` row) should say so before launch; the Data
  page's accept step already lists it.
- **Trace write access:** by invitation from the DATA Foundation (ask for provider keys, staging first).

## Leaderboard, usernames and X (2026-12-26, migration 0038)

`GET /api/incentives/leaderboard?week=current|all` is public (per IP `limits.leaderboard_per_min`, at most
`incentives.leaderboard_max_rows` rows): rank, username, points (the same weighted counted receipts as a share),
payout and the X handle only when the person linked X and switched "Show my X on the leaderboard" on. Payout is the
real sum of `incentive_payouts` for the window; no code writes that table yet, so every payout is $0 until a payout
step is built and records what it paid. Shown on /incentives and /leaderboard. Everyone has a username (picked at
sign-up or autogenerated); X is linked through Privy and read by the server with the app secret (services/api/src/x-link.ts).

## Store disclosure for the collection update (kept for later)

Extension 0.1.4 ships without the rewards companion (built only with `TOME_COLLECT=1`). When collection returns as its own update, the Chrome Web Store listing and the opt-in need this disclosure, and the Web history and User activity answers go back to Yes:

> With Teach tome on, the tome companion collects how you trade on the sites you allowed it to see: sampled
> mouse position (as a share of the window) and the kind of thing under it (a price, a chart, an order form, a
> button, a link or text), the site, page path and title, the trading pairs written on the page, and how long the
> page was in front of you. It never collects keystrokes, what you type in any field, password or private fields,
> the text of a page, cookies, or anything from a site you did not allow. It is used to train tome and to count
> your share of the weekly rewards pool. Pause it in the side panel at any time; withdraw on the Data page to stop
> it for good.
