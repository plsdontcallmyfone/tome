# Chrome Web Store listing: tome 0.1.3

Everything the store form asks for, ready to paste. Drafted 2026-12-20 from the code and the draft privacy policy;
the owner approves before submitting. Screenshots: `screenshots/` (1280x800, real data, made by
`node scripts/store-shots.mjs`). Package: `store/tome-0.1.3.zip` (built by `scripts/build-store.sh`).

## Store listing tab

**Name:** tome

**Summary** (132 characters at most; this is 115):

> Say the trade beside any page. tome reads the page when you allow it, drafts the order and asks before every trade.

**Category:** Productivity (alternative: Tools)

**Language:** English

**Description:**

> tome is a chat for trading that lives in Chrome's side panel, next to the page you are reading.
>
> Say the trade in plain words. Ask about a coin, a stock or a prediction market and the answer comes back as live prices, charts, funding and news right in the chat. tome drafts the trade with its size, stop and target and puts it in front of you. Nothing happens until you press Approve.
>
> Trade where you already are. Crypto and stock perps and prediction markets on Hyperliquid, Solana tokens through Jupiter, and tokens on Arbitrum, Base and Ethereum through Uniswap, all from your own wallets.
>
> Ask about the page you are on. After you allow a site, tome reads it and answers from what is there: a chart, a token page, an article, a pair on a DEX screener. Nothing is read on a site you have not allowed, and you can take a site back at any time in Settings.
>
> Turn an idea into a strategy. Describe a setup once and tome watches for it, then asks you when it is time to act.
>
> Your keys stay on your device. Live trades are signed by a password-locked vault inside the extension when you press Approve. tome's server prepares the order and checks the signature, and never receives a private key. Practice mode, with practice USDC at real prices, is one switch away.
>
> Rewards, only if you opt in. Turn on Teach tome and the extension can share how you research on the sites you allowed: where your cursor rests (price, chart or order form), the page path and title with addresses removed, the pairs you look at and how long you stay. It never sends what you type, field values, page text, cookies or anything from other sites. The panel shows when it is collecting, with a Pause button, and you can withdraw at any time. Contributors share a weekly reward pool by their share of the week. Details at /incentives on the tome site.
>
> Private by design: tome never reads or types into password fields or other private inputs, and never types passwords, seed phrases or keys.
>
> Open it from the toolbar icon or with Ctrl+Shift+Y (Control+Shift+Y on Mac). Sign in by connecting this browser to your tome account, or with an access key.

**Screenshots** (in this order):
1. `1-start.png`: the panel beside a page
2. `2-reads-the-page.png`: tome asks before using a site, then answers from the page
3. `3-live-market.png`: live market data in the chat
4. `4-asks-before-trading.png`: a trade waiting for approval (practice)

**Small promo tile (440x280):** not made. Logo and brand visuals come from the owner's logo pack only; make it
from the TOME face if the form requires one.

**Icon:** 128x128 from the package (`public/assets/icons/128.png`).

**Official URL / homepage:** https://plsdontcallmyfone.github.io/tome/ (until there is a real domain)

**Support URL:** https://github.com/plsdontcallmyfone/tome/issues (or a support email, owner's choice)

## Privacy practices tab

**Single purpose:**

> tome is a side-panel chat that helps the user research and place their own trades, using the page they are on when they allow it.

**Permission justifications:**

| Permission | Why tome needs it |
| --- | --- |
| `sidePanel` | tome is a side panel: the chat opens beside the page from the toolbar icon or the shortcut. |
| `storage` | Keeps the user's session, the sites they allowed, their open chat and their password-locked key vault on the device. |
| `tabs` | Knows which tab the user is looking at, so tome reads the right page and the "Sees" line names it. The list of all open tabs is shared with tome only after the user says yes in the chat. |
| `scripting` | Runs tome's small page scripts (read the page text, click or type when asked, the glow that shows which page tome sees, Explore's cursors, and, only when the user opted in to Teach tome, the rewards program's cursor and page-research sampler) only on sites the user allowed. |
| `activeTab` | Lets tome read and take a screenshot of the tab the user opened tome on, without asking for access to every site. |
| Optional host permissions (`*://*/*`) | Asked one site at a time, only when the user says yes in the chat ("Always on this site" or "Allow for now"). No site is granted at install, and the user can remove any site in Settings. |

**Remote code:** No. All code ships in the package (three.js included); the extension loads no remote scripts.

**Data usage** (tick these; based on the draft privacy policy and the code):

| Category | Collected? | What |
| --- | --- | --- |
| Personally identifiable information | No | The extension holds an access token, not a name or email. |
| Health information | No | |
| Financial and payment information | Yes | Trade requests, trades, positions and public wallet addresses the user trades with. No card or bank details. |
| Authentication information | Yes | tome's access token for the user's account (stored on the device; the server keeps only its hash). Private keys never leave the device. |
| Personal communications | Yes | The user's chat messages with tome. |
| Location | No | |
| Web history | Yes | The address of a page the user asked tome to use. With Teach tome on (opt in), the site, page path (no query) and title of pages on sites the user allowed, and time on page, for the rewards program. |
| User activity | Yes | Clicks and typing tome performs on an allowed page when the user asks it to. With Teach tome on (opt in), sampled mouse position (as a share of the window) and the kind of element under it, on sites the user allowed. Never keystrokes or field values. |
| Website content | Yes | Text and screenshots of pages on sites the user allowed, sent to answer the user's request. With Teach tome on, the trading pairs and tickers written on the page (pattern matches only, never the page text). |

**Prominent disclosure (rewards program, DRAFT 2026-12-25, owner to approve).** Chrome asks for an in-product
disclosure before collecting browsing activity that is not needed for the core feature. The Data page's Teach tome
consent and the panel's collecting line carry it; this is the text to show at opt-in (and to paste into the listing):

> With Teach tome on, the tome companion collects how you trade on the sites you allowed it to see: sampled
> mouse position (as a share of the window) and the kind of thing under it (a price, a chart, an order form, a
> button, a link or text), the site, page path and title, the trading pairs written on the page, and how long the
> page was in front of you. It never collects keystrokes, what you type in any field, password or private fields,
> the text of a page, cookies, or anything from a site you did not allow. It is used to train tome and to count
> your share of the weekly rewards pool. Pause it in the side panel at any time; withdraw on the Data page to stop
> it for good.

**Certifications** (all three are true for tome):
- I do not sell or transfer user data to third parties, outside of the approved use cases.
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- I do not use or transfer user data to determine creditworthiness or for lending purposes.

**Privacy policy URL:** https://plsdontcallmyfone.github.io/tome/privacy/
(still a draft: approve it and fill the bracketed items before submitting)

## Distribution tab

**Visibility:** Public (or Unlisted while you test with a few people)

**Regions:** All regions

## Before you press Submit

- [ ] Privy allowed domains include the live web address (`node scripts/privy-check.mjs` says OK)
- [ ] Privacy policy and terms approved, bracketed items filled, "draft" banner removed
- [ ] The reviewer can sign in: give them an access key in the "Test instructions" field (make one on the Keys page of your account), with "Open tome, choose Use an access key, paste it"
- [ ] `store/tome-0.1.3.zip` is the one built with the current server and the pointer (`scripts/build-store.sh`)
