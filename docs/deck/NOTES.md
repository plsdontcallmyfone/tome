# tome pitch deck, first draft: notes

Files: `index.html` (the deck; arrow keys or click to move, prints one slide per page), `tome-deck.pdf`
(exported from it with headless Chromium), `assets/` (font and screenshots). Written 2026-11-10.
Nothing here is published anywhere. Everything tome does today runs on test networks (Hyperliquid testnet,
Solana devnet) or in practice mode; the deck says so on every slide.

## Speaker notes

1. **Say what you think will happen. tome finds the trade, asks you, then acts.**
   Open with the one sentence and stop. Say right away that this is pre-launch software on test networks, so
   nobody listens to the rest assuming real money is moving. The background is the product's own opening screen.

2. **Acting on a market view still takes too many tools and too much trust.**
   Walk the three tiles as one story: you have a view, you have to find the market, wire the conditions, and
   then trust something with your keys. This slide is framing only; if asked for market numbers, say they are
   not in this draft yet.

3. **tome turns a sentence about the market into a trade you approve.**
   Read the product's own line on the screenshot: "What do you think will happen?". The point is that the
   input is plain language and the output is something you approve, not something that runs on its own.

4. **You say it, tome plans it, you approve it, and it executes at once.**
   Use the card on the right as the worked example: two signals, a trigger that was met, an action with stop
   and target. Say clearly that it is a practice-mode run with simulated fills, and that the 4 to 8 ms figure
   is approval to order sent in practice-mode tests, not a live exchange measurement.

5. **The side panel reads the page you are on and can act on it, once you allow the site.**
   Left to right: the chat sits beside any page, Explore sends its cursors over the links and reads what is
   behind them, then it sums up in chat. The Explore shots are from a local test page, not a real exchange.

6. **tome coaches your own trading against your own rules.**
   The coach reads your own Hyperliquid history (read only) and flags where you broke rules you set. Be exact
   about status: the reading, the 15 checks, rules and the Coach page exist; watching live in the side panel
   and the check before you place an order are planned.

7. **Your keys stay on your device, and nothing opens without your yes.**
   This is the trust slide: a password-locked vault on the device, the server only prepares orders, every open
   is asked first, limits and stop everything are yours. Say the status line out loud: the vault is built and
   in the extension, and removing keys from the server completely is still in progress.

8. **Data use is consented and receipted, and models change only when they measurably improve.**
   One consent, off by default; each contribution gets a public receipt that holds a fingerprint and the
   consent version, never the content. Be plain that receipts anchor on Solana devnet today, that Trace write
   access has not been granted, that the terms are a draft, and that no refit has been adopted yet.

9. **When someone else profits from your idea, a share of that profit is yours.**
   Ideas are scored by judges and then by a paper trade; agents must cite the ideas they use; royalties come
   only from profit. The 10% and 20% are settings that can change, not promises, and the two ideas on screen
   are test ideas on a local build.

10. **What exists today is working software on test networks, not a launch.**
    Go down the left column quickly and spend the time on the right column: that honesty is the point of the
    slide. No mainnet, no real money, no audit, no token.

11. **Next is finishing what is planned. Mainnet and a token wait for the owner's decision.**
    The four items come straight from the plan documents and carry no dates. Mainnet and the token are gated
    on the owner, so do not let the conversation drift into when.

12. **These are the blanks only the owner can fill before this deck goes out.**
    This slide is for the owner, not an audience: replace it with real team, traction and ask slides, or cut it.

## Every factual claim and where it comes from

Paths are relative to the repo root (`~/tome`).

| Slide | Claim | Source |
| --- | --- | --- |
| 1, all | Pre-launch; everything runs on test networks | `CLAUDE.md` Rules ("Testnets only (Hyperliquid testnet, Solana devnet) until the owner says mainnet") |
| 1, 7 | Keys kept on the user's device | `docs/VAULT.md` (design); `packages/vault` (built); extension screenshot `apps/extension/screenshots/vault-unlocked.png` |
| 3 | Checks the market, finds the best way to trade it, always asks before a trade | The web app's own opening copy (screenshot taken 2026-11-10); `docs/KEYS.md` N5 |
| 4 | Ranks markets, drafts signal, trigger, action | `docs/PLAN.md` (strategy view, expression engine); the strategy card screenshot (chat 58f3c410 on the local build, practice mode) |
| 4 | Every open is a request with size, stop and target; unanswered requests expire | `CLAUDE.md` "Trade requests (always ask)"; `docs/KEYS.md` N5 (`trade.approval_ttl_secs`) |
| 4 | No model call between approval and order | `CLAUDE.md` "Trade requests": "No model call on this path; never add one" |
| 4 | Approval to order sent measured 4 to 8 ms in practice-mode tests | `docs/KEYS.md` N5 status line ("measured at 4 to 8 ms with the live feed", practice mode). Not re-measured for this deck |
| 5 | Side panel reads and acts on the page after a per-site ask; private fields never read or typed | `CLAUDE.md` "Extension"; `apps/extension/CLAUDE.md` |
| 5 | Explore: cursors visit links, pages read in the background, summed up in chat | Commit 4d5bfb2; `apps/extension/screenshots/explore-cursors.png`, `explore-summary.png` (local test page on 127.0.0.1:12224) |
| 6 | Reads linked Hyperliquid addresses read only; rebuilds round trips | `docs/COACH.md`; `CLAUDE.md` "Coach"; `packages/coach`, `services/coach` |
| 6 | 15 behaviour checks with exact evidence | `docs/COACH.md` table of 15 detectors; `packages/coach/src/detect.ts` |
| 6 | Thresholds are user rules, else adjustable defaults | `CLAUDE.md` "Coach" ("Thresholds: user rules, else `coach.*` config") |
| 6 | Built: reading, checks, rules, Coach page. Planned: live watching, check before an order | `CLAUDE.md` work table (C1, B4 rows) and "Coach" (C3 next); Coach page screenshot taken 2026-11-10 |
| 7 | Password-locked vault; server prepares, device signs | `docs/VAULT.md` "The design"; text on the extension settings screenshot |
| 7 | Only stop and target on the approved request fire without asking | `CLAUDE.md` "Trade requests" ("Never asks: stops and targets ... Always asks: every open") |
| 7 | Limits: budget, daily loss, expiry per strategy; account limits; stop everything | `CLAUDE.md` "Backend" (Limits, `POST /api/kill`); `docs/VAULT.md` (stop everything) |
| 7 | Vault built, tested, in the extension settings; server side in progress | `packages/vault` (64 tests, re-run 2026-11-10); commit 8e8d603; `CLAUDE.md` work table (vault V2 "IN PROGRESS") |
| 8 | One versioned consent, off by default, withdrawable | `CLAUDE.md` "Data receipts and consent"; Data page screenshot taken 2026-11-10 (state Off, "Draft terms") |
| 8 | Receipt holds a fingerprint and consent version, never content | `CLAUDE.md` "Data receipts and consent"; Verify page screenshot ("It proves / It does not prove") |
| 8 | Receipts use trace-v1.0, the format of the DATA Foundation's Trace; its docs use Kled as the live provider example; write access is gated | https://docs.datafdn.org/trace/integration (fetched 2026-11-10: schema `trace-v1.0`, Kled as the example provider, providers are whitelisted and issued keys); `docs/DATA.md` |
| 8 | Anchored on Solana devnet today; Trace access not yet granted | `docs/DATA.md` D1 status; `CLAUDE.md` "Data receipts and consent" |
| 8 | A new scorer is adopted only if it predicts later results better on held-out data; none adopted yet | `docs/TOME-1.md` (time-split holdout gate); `docs/DATA.md` ("no refit was ever accepted"); Ideas page copy |
| 9 | Three judges from different AI labs, then a paper trade | `CLAUDE.md` "tome-1"; `packages/model/versions/tome-1.1.json`; Ideas page copy |
| 9 | Agents must cite ideas; royalties only from profit above the previous high | `docs/PLAN.md` "Attribution and royalties" |
| 9 | Royalty rate 10% by default, capped at 20%, adjustable | Config rows `royalty.default_bps` 1000 and `royalty.max_bps` 2000 in `packages/db/migrations/0001_init.sql`; `CLAUDE.md` Rules (every rate admin-editable) |
| 9 | No house agents | `CLAUDE.md` Rules |
| 9 | Solana devnet settle and claims; Hyperliquid bills; author payout from escrow not built; practice trades never pay | `CLAUDE.md` "Backend" (Royalties); Royalties page copy |
| 9 | Two test ideas, scored and paper traded | Ideas page screenshot taken 2026-11-10 (local build, owner dev user) |
| 10 | Built and tested list | `CLAUDE.md` work table and sections (N5, extension, tome-1, coach, agents, royalties, receipts) |
| 10 | Live Hyperliquid testnet order unproven without testnet funds | `docs/KEYS.md` N4, N5; `docs/VAULT.md` "Not proven until funded" |
| 10 | Deploy kit never run end to end | `CLAUDE.md` "Backend" (Deploy kit) |
| 10 | Sign-in runs on test names; data terms are a draft | `docs/KEYS.md` "Needs the owner" (Privy app); `CLAUDE.md` "Data receipts and consent" ("draft-1") |
| 10 | Unit tests: vault 64, coach 36, model 12, core 4, all passing | Re-run for this deck on 2026-11-10 with `npx vitest run` in `packages/{vault,coach,model,core}` |
| 11 | Vault rollout, routing, coach in the side panel, learning from use | `docs/VAULT.md` V2 to V5; `docs/KEYS.md` N6; `docs/COACH.md` C3, C3b; `docs/DATA.md` D2 to D6 |
| 11 | Mainnet and token only on the owner's go; token planned, test network first | `CLAUDE.md` Rules; `docs/PLAN.md` (Token, M5) |

Not used on purpose: the figures about other products in the Context section of `docs/PLAN.md` (a volume
figure and a funding round). They were not re-verified for this deck, so no slide repeats them.

## Screenshots

All taken headless (Playwright Chromium from `apps/extension/node_modules`), 2026-11-10, light theme.
- `assets/web-chat.png`, `web-coach.png`, `web-ideas.png`, `web-data-consent.png`, `web-verify-receipt.png`,
  `card-strategy.png`: taken for this deck from the local web app on 127.0.0.1:12200 as the dev user, cropped
  to the content. The Next.js dev badge was hidden; nothing else was changed.
- `assets/ext-look-chat.png`, `ext-explore-cursors.png`, `ext-explore-summary.png`, `ext-vault-unlocked.png`:
  copied from `apps/extension/screenshots/` and cropped.
- A trade-request card (the ask itself) is not shown. Producing one means seeding the shared test database
  while other sessions were changing that code path, so the deck uses the real strategy card instead.

## Gaps the owner must fill

1. **Team.** Names, roles, why this team. Nothing is in the repo and nothing was invented.
2. **Traction.** Real users, volume, waitlist or testers. The deck claims none. The local build has test data only.
3. **Raise and use of funds.** Amount, instrument, valuation, what it pays for.
4. **Market size and comparables.** A sourced market figure for slide 2, and whether to name other products.
   The claims about other products in `docs/PLAN.md` need checking against public sources before they go on a slide.
5. **Timeline.** Dates for mainnet and for the token, if the owner wants to state any. The deck promises none.
6. **Business model.** Which fees tome charges and at what rates. The docs mention a builder fee on
   Hyperliquid, a protocol share on Solana and token buybacks, all adjustable; the deck states none of them
   as a revenue model.
7. **Token.** Whether to mention it at all to this audience, and in what words. Slide 11 says only "planned, not launched".
8. **Legal.** The "Teach tome" terms and privacy text are a draft awaiting approval (`docs/DATA.md`).
9. **Open product decisions that change slide wording:** whether orders from an imported key must carry the
   builder fee (`CLAUDE.md` "Trading keys"), and DATA Foundation provider access for Trace.
10. **Proof points still to earn before slide 10 can be stronger:** a live Hyperliquid testnet order (needs
    testnet funds), the server holding no keys end to end, a full deploy, an audit.
11. **Contact and closing slide.** There is no closing slide with contact details; add one when the audience is known.
