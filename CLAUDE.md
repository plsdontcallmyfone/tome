# tome

Chat for trade ideas, your own agents, and paid ideas. Plan: `docs/PLAN.md` (approved 2026-11-05).

Sign up on the web through a short flow (username, optional email, connect or make EVM + Solana wallets, then extension or web; Google still works under Log in); the extension signs in by connecting the browser or with an access key. Chat about markets and
turn an idea into a Signal -> Trigger -> Action strategy that trades with a key kept in a vault on your own device
(Hyperliquid perps, Solana spot): tome prepares each order, you approve it, your device signs it. Or create your own agent, funded only by you. Opted-in
chats become scored ideas; when another user's agent profits from your idea, you get a share of that profit.

## Who is working on what

Add your row before you write a file. Update it when you start, not when you finish.

| Who | Started | Working on | Files / area |
| --- | --- | --- | --- |
| Claude Code session (privacy fixes) | 2026-12-28 | DONE 2026-12-28: privacy policy version 2 (real sign-in methods, attached files, Circle; Google and Privy wallets taken out), team@tome.fi removed from privacy and terms because the domain is not registered (contact is now the GitHub issues page), "(draft)" off both page titles, site/ rebuilt. OPEN for the owner: a private contact address, and /privacy-policy (the older policy the landing page links to) | apps/web/app/(app)/{privacy,terms}, scripts/build-site.mjs, site |
| Claude Code session (web copy on Vercel) | 2026-12-28 | Latest main (4e2caf5) redeployed to the Vercel copy, https://tome-web-sand.vercel.app: docs, leaderboard, usernames, Connect X, deposit and withdraw, new landing. No code changes. The live server does not list that address in TOME_WEB_ORIGINS, so signed-in pages there cannot reach the API until it is added | CLAUDE.md |
| Claude Code session (bd084a76, store fix: no prediction markets in the extension) | 2026-12-28 | DONE 2026-12-28: Chrome Web Store rejected the extension for prediction markets. The server knows the extension by its tome_ access token or chrome-extension:// origin (services/api/src/surface.ts, gate in server.ts route loop): 403 on /api/outcomes/*, /api/traders/trades, outcome candles, approve/submit of an outcome request, and any POST body naming an outcome market or polymarket (pre-read before the handler; /api/chat excluded); JSON replies to it drop outcome rows; chat tools refuse find_outcomes and any input naming one (ctx.ext). Prompt tome-1.5 (browser.md line, evals not run). ui-chat `setPredictionMarkets(false)` (extension index.tsx) hides outcome, Polymarket trader, polymarket signal and outcome trade cards. Extension 0.1.7, listing text fixed. Test services/api/test/extension-surface.it.test.ts (5) | services/api/src/{surface.ts,server.ts,chat.ts,tools.ts,widget-data.ts,widget-trade.ts,trade-routes.ts,strategy-routes.ts}, packages/model/prompts, packages/ui-chat (surface flag), apps/extension |
| Claude subagent (deposit via CCTP) | 2026-12-27 | DONE 2026-12-27, NOT merged or deployed (lead merges): "Move USDC to Hyperliquid" uses Circle CCTP V2 by default (hl.deposit_route 'cctp'; 'bridge2' keeps the legacy Bridge2 transfer, Arbitrum only). From Arbitrum, Base or Ethereum: USDC approve of exactly the amount to TokenMessengerV2 (only when the allowance is short; the device waits for its receipt), then depositForBurnWithHook(destinationDomain 19, mintRecipient = destinationCaller = Circle's CctpForwarder on HyperEVM, hook "cctp-forward" v0 naming the signing key's own address, dex 0 = perps), maxFee from Circle's Iris fee API (forward=true&hyperCoreDeposit=true) plus cctp.fee_buffer_pct, Fast Transfer 1000. Signed and sent by the device only (`quoteHlDeposit`, `cctpBurnData`, `assertCctpPlanMatches`, `waitForEvmReceipt` in packages/vault/src/withdraw.ts; `withdrawer.moveChains/quoteMove/moveToHyperliquid({chain})` in ui.tsx). Contracts and domains are pinned in the device (`CCTP_PINNED`) AND in config: the signer refuses another TokenMessengerV2, forwarder, domain, or a recipient that is not the key's own address. Migration 0041 (cctp.* rows, hl.deposit_route, hl.activation_fee_usdc; sources and on-chain checks in its header), checked on a throwaway DB (dropped), applied to no shared DB. wallet-config gives a `cctp` block (none on a server without 0041: the device then uses Bridge2). CSP connect-src adds https://iris-api.circle.com. Deposit sheet: one "Move $X to Hyperliquid" per chain holding USDC, with fee, network fee, "At least" amount and Circle's average time from the quote. Tests: vault 138 (cctp.test.ts 20), ui-chat 16, headless check.mjs 25/25. Read-only mainnet check: the burn calldata simulates (eth_estimateGas with a USDC state override) on Arbitrum, Base and Ethereum. No transaction sent | packages/vault/src/{withdraw.ts,ui.tsx,index.ts}, packages/vault/test/cctp.test.ts, packages/ui-chat/src/{deposit,money}.tsx, packages/ui-chat/e2e/money/check.mjs, packages/db/migrations/0041_cctp_deposit.sql, services/api/src/wallet-config.ts, apps/web/proxy.ts |
| Claude subagent of bd084a76 (Lane A, practice removal) | 2026-12-26 | DONE 2026-12-26, NOT merged or deployed (lead merges): practice mode removed completely. Migration 0039_go_live (applied to tome_test_laneA only): open practice positions closed at entry, waiting practice requests expired, strategies/agents practice to alerts, mode checks ('alerts','live'), agents default alerts, practice config rows deleted, practice_cash and practice_ledger dropped; /api/practice/* gone. Executor: live only, `venueReady`/`readyVenues`/`defaultModeForDraft` (default-mode.ts), `liveBalances`/`spendableFor` (balances.ts), `checkFunds`/`FundsError` ("You have $X on Hyperliquid. Deposit or size down.", an unread balance never blocks). API: trade-mode {venues, balances, totalUsd, at}, account block and my_account from real balances, propose_trade cashAfterUsd from the venue's spendable, portfolio live mainnet only, strategy start refuses a first trade the venue cannot fund. Prompt tome-1.4 (evals not run). Tests on live paths: API tests sign up a read-only signer at the HLP vault address (services/api/test/live-key.ts, services/engine/test/live.ts) so funds checks pass; nothing is signed or sent. evals/trade-seed.ts needs rework (marked) | services/{executor,engine,api,notify,agents,settle}, packages/{core,db,model,ui-chat}, apps/{web,extension} (not deposit/withdraw files) |
| Claude subagent of bd084a76 (Lane B deposit + withdraw) | 2026-12-26 | DONE 2026-12-27, NOT merged (lead wires the sheets into shell/portfolio/extension): plan Parts 2 and 3. `packages/vault/src/withdraw.ts` is a separate signing path (trade allowlists unchanged): quote reads the venue (HL withdrawable, EVM nonce/gas/fees + Base L1 data fee, Solana blockhash/fee/rent), `Vault.signWithdrawal({keyId,password,plan})` asks the password every time and refuses hl_api keys and keys of another network, `broadcastWithdrawal` sends from the device to Hyperliquid /exchange or the public RPC. `createVaultUi(...).withdrawer` (also exported from apps/web/lib/vault.ts and the extension vault.ts) is what `DepositSheet` / `WithdrawSheet` (packages/ui-chat, styles in money.css, imported at the top of styles.css) take as `backend`. `GET /api/wallet-config` (public settings only). Migration 0040 (hl.bridge2_address = Bridge2 0x2Df1...3dF7 per HL docs, hl.min_deposit_usdc 5, hl.withdraw_fee_usd 1, hl.signature_chain_id 0xa4b1, sol.public_rpc, explorers), applied to no shared DB (checked on a throwaway copy, since dropped). CSP connect-src adds the venue hosts (+ TOME_WALLET_CONNECT). The Keys rule "no transfer or withdraw payload" still holds for the SERVER: withdrawals are built, signed and sent by the device only. Tests: vault withdraw.test.ts 18 (vault 118), headless `node packages/ui-chat/e2e/money/check.mjs` 17 (real vault in the page, venues intercepted, nothing sent) | packages/vault/src/{withdraw.ts,vault.ts,ui.tsx,index.ts}, packages/vault/test/withdraw.test.ts, packages/ui-chat/src/{money,deposit,withdraw}.tsx + money.css + styles.css (one @import line) + index.ts + package.json (qrcode), packages/ui-chat/e2e/money/**, packages/db/migrations/0040_deposit_withdraw.sql, services/api/src/{wallet-config.ts,server.ts (2 lines)}, apps/web/{proxy.ts,lib/vault.ts}, apps/extension/src/sidepanel/vault.ts (one line) |
| Claude subagent of bd084a76 (docs + leaderboard + usernames + X) | 2026-12-26 | DONE 2026-12-26, NOT merged or deployed (lead merges): migration 0038 (applied to tome_test and tome_test_lb only). Usernames: sign-up asks for a username (prefilled autogenerated adjective_noun + 2 to 4 digits, checked live, public `GET /api/username/check?u=` and `/api/username/suggest`, per IP `limits.username_check_per_min`), `POST /api/me/username` (lowercase a-z 0-9 _, `username.min_len`/`max_len`, `username.reserved` + `reserved_prefixes` + every TOME_ADMIN name refused, cooldown `username.change_cooldown_secs` after a pick, first pick after an autogenerated name free); every user without one is named at API start (`backfillUsernames`) and when a Privy user is first seen; display_name kept, no longer asked. Leaderboard: public `GET /api/incentives/leaderboard?week=current\|all` (rank, username, points = weighted counted receipts, payoutUsd = real sum of new table `incentive_payouts`, which nothing writes, so $0; X handle only when linked AND `x_public`; never ids, emails, addresses; caller row `you`), shown on /incentives (top 10) and /leaderboard, linked from the Rewards island and footer. Connect X: Settings > Account (username editor + Connect X via Privy `useLinkAccount().linkTwitter`, server reads `GET https://auth.privy.io/api/v1/users/<did>` with PRIVY_APP_SECRET and stores x_subject/x_username; switch "Show my X on the leaderboard" default off; Disconnect). /docs page with a scroll-tracking table of contents, "Docs" after Security in the menu and footer. Tests: services/api/test/usernames-leaderboard.it.test.ts (13). Screens by hand: API against tome_test_lb + `npx tsx evals/leaderboard-seed.ts`. OWNER: enable Twitter/X in the Privy dashboard; put PRIVY_APP_SECRET in the box deploy/.env (compose passes it). In local test mode renaming yourself changes the dev sign-in name (the x-tome-user header then makes a new user) | packages/db/migrations/0038_usernames_leaderboard_x.sql, services/api/src/{usernames,leaderboard,x-link}.ts + {server,auth,ops,incentives-routes}.ts, services/api/test/usernames-leaderboard.it.test.ts, services/api/evals/leaderboard-seed.ts, apps/web/components/{onboarding,shell,account-card,privy-on}.tsx, apps/web/app/(app)/{settings/page.tsx,onboarding.css,notify.css}, apps/web/app/(site)/{docs,leaderboard,incentives}/**, apps/web/app/(site)/extension/page.tsx (one word), apps/web/lander/components/tome/{home-content.ts,NavIslands.tsx,subpage.css}, deploy/{compose.yml,env.example} |
| Claude subagent of bd084a76 (live by default) | 2026-12-25 | DONE 2026-12-25, merged ee6a8c3 and DEPLOYED: Live is the default. Rule `defaultModeFor`/`defaultModes`/`defaultModeForDraft` (services/executor/src/default-mode.ts): live when the venue's network is a mainnet, its kill switch is on and a signer is on for it (liveAccount); else practice with a reason. `GET /api/trade-mode` (services/api/src/trade-mode.ts): default per venue plus real wallet balances read from the venues (HL perps account + spot USDC, Solana SOL + USDC, EVM ETH + USDC; SOL/ETH at the HL mid; total only when every read worked). propose_trade/quick_trade mode optional (default + modeNote on the card), my_portfolio and GET /api/portfolio default to the user's mode, live portfolio is mainnet only, GET /api/strategies/:id has defaultMode, account block line, prompt tome-1.3 (evals not run: no model key). UI: trade card and ticket reason (ModeNote), Start control and Result panel open on the default, portfolio opens on Live with wallets, header pill Live total or Practice cash (web + extension), copy on landing/onboarding/security/extension pages and public/mirror. Tests: executor default-mode 6, api live-default 6, widget-trade updated, ui-chat live-default 4. Screenshots seed: services/api/evals/live-default-seed.ts | services/executor/src/{default-mode.ts,index.ts,plugins.ts,venues/uniswap.ts (evmBalances)}, services/api/src/{trade-mode.ts,tools.ts,widget-trade.ts,account.ts,server.ts}, packages/model (chat.md, tome-1.3), packages/ui-chat (cards, cash, widgets, market-cards, chat, workflow, styles), apps/web (portfolio, strategies/[id], shell, strategy-side, onboarding, lander copy, (site) pages, public/mirror copy), apps/extension/src/sidepanel/app.tsx |
| Claude subagent of bd084a76 (incentives) | 2026-12-25 | DONE 2026-12-25, merged 84dce97 and DEPLOYED (migration 0037 on prod; extension 0.1.3 zip + ~/Desktop/tome-extension): /incentives page (live state from GET /api/incentives) + essay /incentives/live-trading-data; Rewards menu and footer point to /incentives, /rewards redirects; weekly pool by share (incentives.* config, pool null until set); extension collects cursor samples and page research only on allowed sites and only while Teach tome is on (POST /api/contributions, `activity` receipts, migration 0037 applied to tome_test only); panel collecting line with Pause; watching glow checked per state (collect-check 38). Details docs/INCENTIVES.md | apps/web/app/(site)/incentives/**, apps/web/lander (nav/footer links), apps/extension (capture), services/api (contribution routes), services/receipts (new kind), packages/db/migrations (new file), docs/INCENTIVES.md |
| Claude Code session (scroll lab) | 2026-12-25 | DONE 2026-12-25, deployed: owner picked "five prompts"; fit-to-screen version (checked fitting at 1920x1080, 1440x900, 1280x720, 1024x768, 768x1024, 390x844) replaces SiteWidgets on the landing (apps/web/lander/components/tome/five-prompts.tsx, app/(site)/page.tsx); header turns dark with the dark prompt (html[data-header-tone]); FAQ section before the closing call to action (lander/components/tome/faq.tsx, answers from Rules/Venues only, no config figures). Five prompts open with title + composer together, composer travels down on scroll. The old weft "New strategy" demo is removed (owner 2026-12-25); a workflow example was tried and removed the same day. Lab was: test page /scroll-lab with five scroll styles for the landing widgets (sticky list, chat-driven, horizontal track, zoom out, stacking cards), same widget components; not linked from the site | apps/web/app/(site)/scroll-lab/** (new), one export line at the end of apps/web/lander/components/widgets/widgets.jsx |
| Claude Code session (trade card + portfolio look) | 2026-12-25 | DONE 2026-12-25: new look for the trade request card (hero amounts, stop and target, details, folded safety checks with readable values) and a new portfolio layout; tokens `--raised` and `--soft`; known token addresses read as their ticker in marketName; no plus icons in the landing menu | packages/ui-chat/src/{cards,coin,workflow}.tsx + styles.css, apps/web/app/(app)/portfolio/**, workflow.css, globals.css, components/strategy-side.tsx (PnlLine height), lander NavIslands.tsx + tome.css |
| Claude Code session (menu islands) | 2026-12-25 | DONE 2026-12-25: hover islands on every option of the landing page's top menu (four links and a picture card each; the picture cards are placeholders), section ids on the Extension, Rewards and Security pages; subpage.tsx uses the app font too | apps/web/lander/components/tome/{NavIslands.tsx (new),Header.tsx,home-content.ts,tome.css,subpage.*}, apps/web/app/(site)/{extension,rewards,security}/page.tsx, apps/web/public/site/nav |
| Claude Code session (landing font) | 2026-12-25 | DONE 2026-12-25: the whole landing page uses the app's font, bdoGrotesk (was Inter, ABC Diatype, Marist, Instrument Sans and Newsreader). In `public/mirror` and `public/weft` the old family names stay in the CSS but every `@font-face` loads `/fonts/bdo-grotesk.woff2`; their own font files are deleted, and their `ss02`/`ss07` features are off (in bdoGrotesk they turn each o into an eye). Checked at 1280 and 390 px | apps/web/app/(site), apps/web/lander/components/tome/{base,tome}.css, apps/web/public/{mirror,weft} |
| Claude Code session (whole flow live) | 2026-12-25 | DONE 2026-12-25, DEPLOYED (backup tome-20261225T121048Z; the server kept the old pre-(app) page folders, moved aside to /opt/tome/apps-web-app-old-20261225, so a plain git archive over /opt/tome leaves stale files: clear moved folders first). Extension store zip tome-0.1.1 built against the live API. Embedded mirror/weft pages each log one React #418 on their own (prebuilt, harmless): deploy landing + sign-up + app together; bring the Extension, Rewards and Security pages from ~/tome-lander into apps/web; mainnet copy fixes on the landing; extension fitted to the new flow | apps/web/app/(site)/{extension,rewards,security}, apps/web/lander/components/tome/{subpage.*,home-content.ts,sections.tsx}, apps/web/public/mirror (one line of copy), apps/extension (sign-in links/copy) |
| Claude Code session (coin logos) | 2026-12-25 | DONE 2026-12-25, deployed: real coin logos (Hyperliquid coin icons, letter fallback) on strategy cards and the Strategies list | packages/ui-chat/src/coin.tsx (new), workflow.tsx action ticker, market-cards.tsx CoinLogo, apps/web/app/(app)/strategies/page.tsx + list.css |
| Claude Code session (bd084a76, go-live) | 2026-12-26 | DONE 2026-12-27, DEPLOYED (migrations 0039 + 0040 on prod, extension 0.1.5 zip on the Desktop): legal pages filled; removing test features (/flows, /scroll-lab, practice mode); deposit to own addresses with one combined balance; withdraw signed on device and sent straight to the network, never through the server | apps/web, apps/extension, services/{api,executor,engine}, packages/{ui-chat,model,db} |
| Claude Code session (merge and web deploy) | 2026-12-24 | DONE 2026-12-24, not pushed (chazpawar has no write access). Web app on Vercel: https://tome-web-sand.vercel.app (team chazcore, project tome-web, root apps/web, deployed with the CLI from a clean `git archive` export, not linked to GitHub). Sign-in there needs that address in the server's TOME_WEB_ORIGINS and in Privy's allowed domains. origin/main (practice USDC + chat, tome-1.2) merged into landing-page. Both card sets kept: account, choices, research and trading cards beside the market cards; `my_portfolio` (performance) and `my_account` (cash, waiting, keys) have distinct descriptions. The chat lives at `/chat`, so the e2e scripts open it there. Second merge 2026-12-25 (origin/main eb159c3: attachments, workflow polish, Live = mainnet): prompts/chat.md is main's text unchanged; find_outcomes is mainnet only and keeps the card (most traded first, query optional); the outcome history route takes `side`; web CSP allows both app.hyperliquid.xyz and pbs.twimg.com. The Vercel copy still runs the 2026-12-24 build. Tests that call a live model were not run (no key here) | CLAUDE.md, packages/{ui-chat,model}, services/api/src/{tools,step-labels}.ts, apps/{web,extension} |
| Claude Code session (chat cards) | 2026-12-24 | DONE 2026-12-24 (c36a4c3; the server side is NOT DEPLOYED): the landing page's widget cards as chat answers, with real data (web and extension): packages/ui-chat/src/market-cards.tsx (perps and stocks, prediction markets with a detail view, fear and greed, news, posts, top traders, portfolio; `.wx` styles at the end of styles.css). A card's Yes/No button only sends a chat message (`SendContext`). Server: `find_outcomes` reads mainnet by default (reading only; trading switches unchanged), most traded first, and its result names the network; new `GET /api/outcomes/<id>/history?range=&network=`; new tool `my_portfolio`; tournament questions named by competition. Reopened chats rebuild these cards (`cardFrom`). Web CSP img-src gained app.hyperliquid.xyz (market logos). No options or ETF flow card: no free source. The earlier widgets section under the empty chat was removed. Checked: ui-chat 14, hl outcomes 7, api widget-data + widget-trade + outcome-routes 30, executor hl-outcomes 8, extension unit 32, `apps/extension/scripts/cards-look.mjs` 25 (real data, no model: `services/api/evals/cards-serve.ts`; Polymarket is blocked on this network, its cards ran on recorded answers). Not run: a real model turn (no key here), so which tool the model picks is unproven | packages/ui-chat, packages/hl/src/outcomes.ts, services/executor/src/{venues/hl-outcomes,plugins}.ts, services/api/src/{tools,widget-trade,outcome-routes}.ts, apps/web/proxy.ts, apps/{web,extension} example prompts |
| Claude Code session (landing page) | 2026-12-24 | DONE 2026-12-24 (d471236, branch landing-page, not pushed: no write access yet): the landing page from the separate project ~/projects/guy/tomi (commit 8084b6b) now lives in apps/web. `/` is the landing page, `/privacy-policy` its privacy page, and the chat moved from `/` to `/chat` (an old `/?c=<id>` link redirects, proxy.ts). Two root layouts: `app/(site)` (landing, Tailwind v4 through `@tailwindcss/turbopack`, source in `apps/web/lander`, alias `@lander/*`) and `app/(app)` (every existing page, unchanged addresses). The product and strategy sections are prebuilt static pages in `public/mirror` and `public/weft`, shown in frames; proxy.ts gives them their own policy (this origin only, so their outside calls are blocked). Only the files the two pages use were brought over (not the mock chat, the waitlist site or the quick trade demo). Checked headless: every route 200, landing and privacy pages render, typecheck and `next build` pass. OPEN for the owner: two privacy pages now exist (`/privacy` draft-1 and `/privacy-policy`), and `public/mirror` holds another company's site build and ABC Diatype fonts (this repo is public: decide before committing) | apps/web/app/{(site),(app),mirror}, apps/web/lander/**, apps/web/public/{mirror,weft,site,images,tokens,fonts}, apps/web/{proxy.ts,next.config.ts,tsconfig.json,package.json}, apps/web/components/{shell,onboarding}.tsx (links only), apps/web/e2e (chat address), scripts/build-site.mjs (paths) |
| Claude Code session (mainnet switch) | 2026-12-25 | DONE 2026-12-25: Live = mainnet everywhere per docs/MAINNET.md (merged 6e7f39e, ccfda8d). Migration 0036: hl/sol network mainnet, evm default arbitrum, switches on, ALL tome caps deleted, Base + Ethereum Uniswap rows (addresses verified on chain by both lanes, identical), keys.allowed_networks = five mainnets; sol.services_network devnet keeps royalties/receipts/commits on devnet; HL_ALLOW_MAINNET=1 in compose. Explicit testnet opens still work only with pre-2026-12-25 keys. No real mainnet tx sent by tests | services/{executor,api,engine}, packages/{vault,ui-chat,core}, apps/{web,extension} network code, migration 0036 |
| Claude Code session (attachments + workflow polish) | 2026-12-24 | DONE 2026-12-24: chat attachments (photos, PDF, text; migration 0034, services/api/src/attachments.ts, packages/ui-chat/src/attach.ts), workflow polish per docs/WORKFLOW-POLISH.md (sentiment triggers with daily cap, stop choices, practice cash at start/firing, refusal, spends, fees in P&L, outcome and 1H/6H candles, graph to docs/refs/workflow-target, strategies list to docs/refs/strategies-list-target; migration 0035). Not live-tested with a model (OpenRouter key over limit): attachments through OpenRouter, sentiment classifier. X avatars fall back to initials (CSP img-src self) | services/api, services/{engine,signals,executor,notify}, packages/{core,model,ui-chat}, apps/web strategies + composer, migrations 0034-0035 |
| Claude Code session (practice USDC + chat) | 2026-12-23 | DONE 2026-12-24 (merged lanes P1, A, B; fresh start run at deploy with services/api/scripts/practice-fresh-start.ts). Paid evals for tome-1.2 NOT run: OpenRouter key over its $250 limit. Was: plan ~/.claude/plans/rustling-gliding-eagle-of-bd084a76-ceb7-47b2-b200-b2a8f31da752.md. One practice USDC balance ($10,000 start, real venue fees, fresh start) as a ledger every practice fill debits/credits; chat knows the account, asks with chips, step status, friendly errors, prompt rewrite tome-1.2, evals. Lanes in worktrees: P1 ledger, B (fast/clear + smarter), A (knows money + chips) | migration 0033, services/executor (practice-cash.ts + practice fill/close sites), services/engine (practice liquidation), services/api (chat.ts, tools.ts, practice routes, widget-trade.ts), packages/ui-chat (chat.tsx, cards.tsx), packages/model (prompts, versions), apps/web (header pill, portfolio, page.tsx), apps/extension (panel header), services/api/evals |
| Claude Code session (onboarding) | 2026-12-23 | DONE 2026-12-23: sign-up flow (apps/web/components/onboarding.tsx, shown by both sign-in gates in shell.tsx): hello, name + optional email, connect a wallet (Privy wallet login, EVM + Solana) or make wallets: a 12-word recovery phrase made in the browser (packages/vault/src/mnemonic.ts, MetaMask and Phantom paths, tested), keys put in the device vault under a password, then registered and switched on for hyperliquid:testnet, evm:sepolia, evm:base-sepolia, solana:devnet (apps/web/lib/wallet-setup.ts); sign-in by email code if given, else Sign-In with Ethereum signed by the phrase key; Log in also takes the phrase. Privy embedded wallets off (createOnLogin off), then pick extension (TOME_EXTENSION_URL, else "Coming soon") or web; progress in sessionStorage `tome-onboarding`. Name saved by `POST /api/me/profile` into `users.display_name` (migration 0032, applied to tome and tome_test); no email stored server side. Incentives write-up docs/INCENTIVES.md. Checked headless in local test mode (web 12246, API 12247): phrase sign-up registers all four keys on, phrase restore in a fresh browser gives the same addresses. DEPLOYED 2026-12-23 and checked on the live site (headless): phrase sign-up through Privy SIWE registers all four keys, phrase log-in, the Privy wallet window opens, the extension Connect approved from the web session returns the same user and keys. Not checked live: email code (needs an inbox), Google and a real wallet extension (need a person). Also: /flows previews every screen whatever your sign-in state; lines type out; Keys (web and extension) "Add from a recovery phrase" (packages/vault/src/phrase-import.ts, shared with sign-up); the Privy token is set during render (a page's first request went out unsigned; /connect showed "sign in first") | apps/web/components/{shell.tsx,onboarding.tsx}, apps/web/app/onboarding.css, services/api/src/server.ts (me routes), packages/db/migrations (new file only), docs/INCENTIVES.md |
| Claude Code session (wireframes) | 2026-12-21 | DONE 2026-12-21, owner reviewing: wireframes (docs/wireframes/index.html, rebuild with python3 docs/wireframes/build.py): every main page in three layout directions, mapped to the owner's UI libraries (feedback_ui_libraries memory); static HTML, owner reviews | docs/wireframes/** |
| Claude Code session (ops builds) | 2026-12-20 | DONE 2026-12-21 (see docs/DEPLOY.md): one-command server move, proven on a throwaway box then deleted; (deploy/move.sh), nightly off-box backups to the Mac, uptime alerts (GitHub Actions), real-money switches off by default (migration), store listing materials, Privy domain check; full test run + browser checks | deploy/{move.sh,pull-backup.sh,provision-box.sh}, .github/workflows/uptime.yml, packages/db/migrations (new file only), scripts/privy-check.mjs, store-listing/** |
| Claude Code session (server move) | 2026-12-20 | DONE 2026-12-20: old box 64.94.85.215 was gone from BitLaunch (data lost, backups were on the box). New box tome-prod-2 64.95.10.163 (BitLaunch id 6b276dc5187c7b01f37ba901, nibble-4096 dal1, same ssh key ~/.ssh/tome_vps), web https://tome.64-95-10-163.sslip.io, API https://api.tome.64-95-10-163.sslip.io, mainnet switches set off (audited), backup cron 03:17, pointer moved. Local DNS hijacks app.bitlaunch.io: call the API with --resolve to 172.66.41.25. Open: Privy allowed domains, TOME_ADMIN | deploy, site/tome.json, docs/DEPLOY.md |
| Claude Code session (hotswap 2) | 2026-12-20 | DONE 2026-12-20: everything hotswappable. LIVE https://plsdontcallmyfone.github.io/tome/ (tome.json, privacy/, terms/): pointer tome.json + static privacy/terms on GitHub Pages (owner chose 2026-12-20), store build requires TOME_CONFIG_URL, zip rebuilt with the pointer | site/**, scripts/build-site.mjs, .github/workflows/pages.yml, apps/extension/scripts/build-store.sh, docs/DEPLOY.md |
| Claude subagent (privacy and terms) | 2026-12-01 | DONE 2026-12-01: draft Privacy Policy and Terms of Service pages (marked draft, owner to approve), public routes /privacy and /terms, links from the sign-in screen and account menu | apps/web/app/{privacy,terms}/**, apps/web/app/legal.css, apps/web/components/shell.tsx (PUBLIC set + links only) |
| Claude subagent (store fixes) | 2026-12-01 | DONE 2026-12-01: Chrome Web Store readiness. No host access at install (optional_host_permissions), each site asked in chat then chrome.permissions.request in the click gesture, Settings remove gives it back, "Allow for now" given back on next panel; glow only on allowed sites; open-tabs ask (`tome:see-tabs`); pointer tracker only during Explore; shortcut Ctrl+Shift+Y; no prod source maps; scripts/build-store.sh -> store/tome-<version>.zip; THIRD-PARTY-NOTICES in every build. Screenshot tool needs activeTab (Chrome refuses per-site capture). Checks: unit 32, open-check 29/29, explore-check 12/12, panel-check 6/7 (OpenRouter 402) | apps/extension/** |
| Claude Code session (hotswap) | 2026-12-01 | DONE 2026-12-01: production box LIVE. BitLaunch 64.94.85.215 (nibble-4096 Dallas, server id 6b0f0f954a4e523b87d519e1, ssh -i ~/.ssh/tome_vps root@), stack in /opt/tome (deploy/compose.yml, .env and secrets on the box only), Caddy TLS: web https://tome.64-94-85-215.sslip.io, API https://api.tome.64-94-85-215.sslip.io. Privy on, dev auth off, TOME_ADMIN unset. Deploy update: git archive HEAD into /opt/tome, then compose up -d --build. Open: Privy allowed domains, extension pointer file, OpenRouter credits | deploy, docs/DEPLOY.md |
| Claude Code session (hotswap) | 2026-11-30 | DONE 2026-11-30: server address set at run time, not build time: extension (settings override, optional remote pointer, build default) and web app (runtime env injected by the layout); deploy files and docs to match. Repo github.com/plsdontcallmyfone/tome, PUBLIC since 2026-12-01 (history rewritten to the no-reply author email first; bundle backup ~/tome-backup-before-email-rewrite-2026-12-01.bundle), chazpawar invited (write). Also fixed: the pending-trades list blanked the whole panel (and web page) on any reply without a trades list. Checks: extension unit 23, open-check 29/29, explore-check 12/12, web build ok, runtime address proven with next start | apps/extension/src/sidepanel/{session,app}.ts(x), apps/extension/webpack, apps/web/{lib/api.ts,proxy.ts,app/layout.tsx,components/shell.tsx}, deploy, docs/DEPLOY.md |
| Claude subagent of 2a44a394 (HL outcomes mainnet) | 2026-11-29 | DONE 2026-11-29 (be4de55, 3dd60c3): hl-outcomes network-aware: testnet default, mainnet only while hl.mainnet_enabled (checkMainnetGate at request and prepare), live mainnet buy refused when spot USDC is below the order value, sign payload network, verify isMainnet, positions record network, closes/marks/settlement per position network, outcomeVenue seam {info, relay}(net); findOutcomes/outcomeDetail and /api/outcomes/* take network; find_outcomes tool network input. Tests: hl-outcomes 8, testnet read 1, mainnet (fakes 12248/12249) 4, real mainnet read 1, api outcome-routes 2. No real mainnet order sent | services/executor/src/venues/hl-outcomes.ts, services/api/src/{outcome-routes,tools}.ts (outcomes parts), tests for these |
| Claude subagent of 2a44a394 (lane 2a HL outcomes) | 2026-11-29 | Lane 2a DONE 2026-11-29 (7757d55, 9e9d8c9): Hyperliquid prediction markets (HIP-4 outcomes) as venue plugin hl-outcomes, testnet only, proven against the fake exchange with the real vault signer: outcomes reader (packages/hl outcomes.ts), buy shares with USD, sell = close of held shares, local stops (urgent close), settleOutcomePositions + startOutcomeSettleLoop, findOutcomes/outcomeDetail, outcome-routes.ts, migration 0025 (applied to tome and tome_test). Tests: hl 17 (outcomes 6), executor 44 (hl-outcomes 8, real testnet read 1), api outcome-routes 1. Share size decimals UNVERIFIED (hl.outcome_sz_decimals 0) until a real fill. Lead wires: routes, chat tools, settle loop, cards | packages/hl/src/outcomes.ts (+ one export line in index.ts), packages/hl/test/fake-hl.ts (additive only), services/executor/src/venues/hl-outcomes.ts, services/executor/src/plugins.ts (its line), services/api/src/outcome-routes.ts, packages/db/migrations/0025_hl_outcomes.sql, tests for these |
| Claude subagent of 2a44a394 (lane 2b Jupiter) | 2026-11-29 | Lane 2b DONE 2026-11-29 (6573510, 8bcc167, 3bf4218, 7f9faeb, 9c7285c, 92a70e2): Solana MAINNET spot through Jupiter Swap API v2 /build as venue plugin `jupiter` (caps + switch at request and prepare, rug checks in the quote, server-compiled v0 with an instruction allowlist, byte-exact signed tx check, relay through TOME_SOL_MAINNET_RPC, fill from balance changes, blockhash expiry refusal, practice on Jupiter quotes); packages/route (interface + jupiter); api jupiter-routes.ts (not yet spread into server.ts); migration 0026 applied to tome and tome_test. packages/vault/src/solana.ts already signed v0, unchanged. Tests: route 10 jupiter units, executor jupiter.it 5 (real mainnet build, vault signature, simulation; nothing sent) + fill 3, full executor 69 pass, api jupiter-routes.it 4, vault 85, sol 7. No mainnet tx sent, no real key used | packages/route (not src/uniswap.ts), services/executor/src/venues/jupiter.ts, services/executor/src/plugins.ts (jupiter line only), services/api/src/jupiter-routes.ts, packages/db/migrations/0026_jupiter.sql, tests + fixtures for these |
| Claude subagent of 2a44a394 (lane 2c EVM) | 2026-11-29 | Lane 2c DONE 2026-11-29 (e2e6155, 8870b61, ec0ed93, d19cbbd, 410f5c9, 2ad754f): EVM testnet spot swaps (Sepolia, Base Sepolia) through Uniswap v3. Route provider uniswap-v3 (QuoterV2 per tier, dust tiers dropped against the deepest pool, best net of gas), executor plugin uniswap (ETH in via msg.value, USDC in for WETH, approve pre-tx, unwrapWETH9 on sells, verify fields + signer, relay prepared fields, fill from Transfer logs, chain allowlist in code), vault signEvmTx (router multicall swaps paying the key, approve of the router, nothing else), migration 0027 (applied to tome and tome_test), services/api/src/evm-routes.ts (not wired). Tests: route uniswap 8, vault 85 (evm 18), executor uniswap unit 10 + anvil fork e2e 7 (real signed swaps both chains, ports 12241/12242; a fork upstream can stall, rerun) | packages/route/src/uniswap.ts (+ one export line in index.ts), services/executor/src/venues/uniswap.ts + plugins.ts (its line), packages/vault/src/{evm,vault,ui}.ts(x) (evm parts), services/api/src/evm-routes.ts, packages/db/migrations/0027_evm.sql, tests, viem in executor/api/vault package.json |
| Claude Code session 2a44a394 | 2026-11-29 | Trading on everything DONE 2026-11-29 (see "Venues" below): venue plugin registry, fake Hyperliquid, strategy close per market and side, close your own position, waiting lists (web, extension), web CSP, HIP-3 live price fix, lanes 2a/2b/2c wired (routes, tools, cards, settlement loop), vault network check. Checks: extension venues-check 24/24, web venues-sign 15/15. docs/ARTICLE.md draft saved (owner to send the AI-advisor link) | services/executor, packages/{hl,vault,core,ui-chat,route}, services/api, apps/web, apps/extension, docs |
| Claude Code session 2a44a394 | 2026-11-28 | Explore windows DONE 2026-11-28: each explore cursor opens a matching coloured window in the panel showing the page it is reading and the exact text tome takes in (no real clicks on the user's page). Check: apps/extension/scripts/explore-check.mjs (12, mock API, no model). panel-check could not run: OpenRouter answered 402 (out of credits) | apps/extension/src/sidepanel/{explore-page,tools}.ts, packages/ui-chat/src/{chat.tsx,explore-windows.tsx,styles.css}, apps/extension/scripts/panel-check.mjs |
| Claude subagent of f86b265f (widgets data) | 2026-11-11 | docs/WIDGETS.md data side DONE 2026-11-11 (7b2da44): signal detail (`Reading.detail` from the news, X, forecast, polymarket and fear_greed readers; `evaluations.detail`; `lastEval.detail`; the `evaluation` event; `read_signal` passes it through unchanged), tools `fear_greed`, `news`, `posts`, `top_traders`, routes `GET /api/market/fear-greed` and `GET /api/traders/trades`, migration 0021 (applied to tome and tome_test; config `signals.detail_max_items`, `signals.http_timeout_ms`, `widgets.*`). Tests: signals 42 pass (1 skipped), engine 25, api 91. The dev API must be restarted to serve the new tools and routes | services/api/src/widget-data.ts, services/signals/src/readers/* + tests + fixtures, services/engine/src/engine.ts (evaluation insert and event only), services/api/src/server.ts (lastEval select only), services/api/test/widget-data.test.ts, services/engine/test/detail.it.test.ts, packages/db/migrations/0021 |
| Claude Code session f86b265f | 2026-11-11 | docs/WORKFLOW.md and docs/WIDGETS.md DONE through the widgets pass: workflow page (graph, edit, revisions, change chat, results), branches, graph in the chat card, face hover colours, chat widgets (ticket, watch, tiles, candles, fear and greed, news, posts, top traders), portfolio page. Checks: apps/extension/scripts/workflow-check (13), workflow-trade-check (10), workflow-branch-check (8), widgets-look (14), widgets-panel-look. Open: web trade-card signing check, signal detail not yet looked at on a news or X strategy, the two coach tests that read a live mainnet account still fail on and off | packages/ui-chat (workflow.tsx, widgets.tsx, face*.ts*, price-chart.tsx, styles.css), apps/web/app/{strategies,portfolio}, apps/web/components/{shell,strategy-side}.tsx, apps/extension panel and scripts |
| Claude subagent of f86b265f (widgets trade) | 2026-11-11 | docs/WIDGETS.md "Trading side" DONE 2026-11-11 (f87a4d5): routes `GET /api/market/perp`, `GET /api/market/search`, `GET /api/market/candles?full=1`, `GET /api/trades/ticket-info`, `POST /api/trades` (one pending trade request through `requestTrade`, source "ticket", never an order), `GET /api/portfolio`; tools `quick_trade` (a ticket card, places nothing) and `watch` (a strategy with `watch: true`, one signal, one trigger, no actions; alerts mode only, the start route refuses practice and live and resets its runs; the engine alerts when the trigger starts to hold and finishes it at `limits.maxRuns`); migration 0022 (applied to tome and tome_test: trade request source "ticket", config `watch.*`, `market.search_*`). `ticket-info.maxPerTradeUsd` is the account max exposure limit (position value), `userMaxLeverage` the user's own coach rule. Tests: core 11, engine 25, api 91 pass. The dev API must be restarted to serve the new tools and routes | services/api/src/widget-trade.ts, packages/core/src/strategy.ts (watch flag), services/signals/src/triggers.ts (a watch fires on its trigger), services/engine/src/engine.ts (fireWatch only), services/executor/src/request.ts (TradeSource "ticket" only), services/api/src/server.ts (candles full=1, start refusal), services/api/test/widget-trade.it.test.ts, services/engine/test/watch.it.test.ts, packages/db/migrations/0022 |
| Claude subagent of f86b265f (workflow W1) | 2026-11-11 | docs/WORKFLOW.md W1 DONE 2026-11-11 (17ff8d3): strategy revisions (migration 0019, applied to tome and tome_test), save-draft and restore routes, evaluations / pnl / activity routes, `revise_strategy` chat tool, optional `strategyId` on POST /api/chat; strategy-routes tests 10, api suite 65, full repo run 391 pass (5 skipped). The dev API must be restarted to serve the new routes | services/api/src/{strategy-routes.ts,server.ts,tools.ts,chat.ts}, services/api/test/strategy-routes.it.test.ts, packages/db/migrations/0019 |
| Claude subagent of f86b265f (workflow W6) | 2026-11-11 | docs/WORKFLOW.md W6 DONE 2026-11-11 (core 8, triggers 6, engine 14, api 65 pass; migration 0020 applied to tome and tome_test): branches (`Action.when`), per-action firing in the engine, tests | packages/core/src/strategy.ts, services/signals/src/triggers.ts, services/engine/src/engine.ts, services/executor/src/request.ts (run counting, hold), services/api/src/tools.ts + prompt text, tests, migration 0020 |
| Claude Code session f86b265f | 2026-11-10 | docs/KEYS.md (owner direction change): N1 pixel opening screen done; next N2 remove the wallet from apps/extension, N3 connect-browser sign-in + access keys, N4 imported trading keys, N5 always-ask trade requests, N6 routing | apps/extension, packages/ui-chat, services/api auth, services/executor, apps/web keys + connect pages |
| Claude subagent of f86b265f (keys N2) | 2026-11-10 | docs/KEYS.md N2 + extension half of N3: remove the wallet from apps/extension, token sign-in (connect this browser, access key), glow follows the panel, checks rewritten (DONE 2026-11-10: unit 21, open-check 29, panel-check 26 pass) | apps/extension only (plus the Extension section here and the N2 status line in docs/KEYS.md) |
| Claude subagent of f86b265f (keys N3) | 2026-11-10 | docs/KEYS.md N3 server + web: access tokens, connect-browser flow, access keys, wallet login removed, /connect and /keys pages, migration 0014 (DONE 2026-11-10; api access tests 10 pass; the extension side of N3 is the session row's) | services/api/src/{auth,auth-wallet,access-routes,server,ops}.ts, services/api/test/access*, apps/web/app/{connect,keys}, apps/web/components/shell.tsx, migration 0014 |
| Claude Code session f86b265f | 2026-11-10 | Backend B1 to B7 built and wired (docs/BACKEND.md), all repo tests pass. Open: Docker stack test (disk was full), admin web page, extension watch mode (coach C3), tome-1.1 evals, B8 token plan; owner still owes Privy app, HL testnet USDC, Telegram bot token | services/api wiring, docs |
| Claude subagent of f86b265f (coach C1) | 2026-11-09 | coach C1 (docs/COACH.md): HL info wrappers, packages/coach (round trips, 15 detectors, checkOrder), services/coach ingestion loop, migration 0006 (DONE 2026-11-09: 7110d79; wired into the API by the session row, 5435e05) | packages/hl, packages/coach, services/coach, packages/db/migrations/0006 |
| Claude subagent of f86b265f (backend B1) | 2026-11-09 | docs/BACKEND.md B1: Solana trading through the mandate vault (packages/sol client, executor Solana branch, connect flow functions, migration 0007) (DONE 2026-11-09: ca2c7a3, 55482d1; devnet e2e 7/7; routes not yet wired into server.ts, that is the session row's job) | packages/sol, services/executor, services/engine (venue branch only), services/api/src/sol.ts + sol-routes.ts, migration 0007 |
| Claude subagent of f86b265f (backend B3) | 2026-11-09 | docs/BACKEND.md B3: signal reader registry + new readers (Solana price, indicators, calendar, news, X, wallet, forecast), HL websocket, migration 0008 | services/signals, packages/hl (ws.ts only), packages/core signal params, migration 0008 |
| Claude subagent of f86b265f (backend B4) | 2026-11-09 | docs/BACKEND.md B4: coach C2 + C5 server side (rules tool, address proof, profiles, trader rating, habit model, trade links, trade commits, research endpoint), Coach web page, migration 0009 | services/coach, packages/coach, packages/model (generic refitGate), services/ideas/src/commit.ts, apps/web/app/coach, migration 0009 |
| Claude subagent of f86b265f (backend B2) | 2026-11-09 | docs/BACKEND.md B2: enforce strategy limits (budget, daily loss, expiry), account limits, kill-all, partial-close fix, notifications (stored + SSE + Telegram), migration 0011 (DONE 2026-11-09: 1913b07, d14d07e, de61bfc, 1fcc1f5; executor 14, engine 7, notify 3, api limits 3 + sol devnet 7 pass; routes and web components await wiring by the session row) | services/executor, services/engine, services/notify, services/api/src/limits-routes.ts, apps/web/components/{notifications,account-limits}.tsx, apps/web/app/notify.css, migration 0011 |
| Claude subagent of f86b265f (backend B5) | 2026-11-09 | docs/BACKEND.md B5: user-owned agents (services/agents tick loop with cited ideas and deterministic checks, core Agent type, agents routes, Agents web pages, migration 0012) (DONE 2026-11-09: 83a5df1, 20f6bdb; unit 19, integration 7 live in practice; routes and loop not yet wired into server.ts) | services/agents, packages/core/src/agent.ts, services/api/src/agents-routes.ts, apps/web/app/agents, migration 0012 |
| Claude subagent of f86b265f (backend B6) | 2026-11-09 | docs/BACKEND.md B6 DONE 2026-11-09 (a6a5f2b, 249f66e, 3370e25, 7275190; routes and loops not yet wired into server.ts): royalties (mandate settle fix + devnet upgrade at slot 520534492, services/settle accrual/epochs/claims/HL bills, royalty routes, Royalties page, migration 0013) | programs/mandate, programs/tests, packages/sol (IDL + epoch helpers), services/settle, services/api/src/royalty-routes.ts, apps/web/app/royalties, migration 0013 |
| Claude subagent of f86b265f (keys N5) | 2026-11-10 | docs/KEYS.md N5 DONE 2026-11-10: always-ask trade requests (requestTrade/approveTrade gate, trade routes, propose_trade chat tool, TradeRequest card, pending strip, migration 0016); see "Trade requests (always ask)" below | services/executor, services/engine, services/agents, services/notify (describe/KINDS), services/api/src/{trade-routes,tools,chat,server}.ts, packages/ui-chat/src/cards.tsx, packages/model/prompts/chat.md, apps/web/components (pending strip), migration 0016 |
| Claude subagent of f86b265f (keys N4) | 2026-11-10 | docs/KEYS.md N4 DONE 2026-11-10: imported trading keys (trade_keys, import/toggle/remove routes, executor key selection, direct Solana swaps, Keys page section, settings cleanup, migration 0015); see "Trading keys" below | packages/db/migrations/0015, services/api/src/{trade-keys,server}.ts, services/executor/src/{execute,sol,guard,keys}.ts, apps/web/app/{keys,settings}, apps/web/components/trade-keys.tsx |
| Claude subagent of f86b265f (data D1) | 2026-11-10 | docs/DATA.md D1 DONE 2026-11-10: consent versions, data receipts (trace-v1.0), Solana + Trace anchors, verify API, /verify and /data pages, migration 0017; see "Data receipts and consent" below | services/receipts, packages/db/migrations/0017, services/api/src/{receipts-routes,server,ops}.ts, hooks in services/{ideas,coach,settle}, apps/web/app/{verify,data,settings,coach}, apps/web/components/shell.tsx |
| Claude subagent of f86b265f (vault V2) | 2026-11-10 | docs/VAULT.md V2 DONE 2026-11-10: the server never holds a key. Signer registry (public data + signed challenge), prepare/sign/submit for every live trade and close, stop and target resting on Hyperliquid, engine reconcile, stop-everything and Solana exits as urgent close requests, migration 0018; see "Trading keys" and "Trade requests" below | packages/db/migrations/0018, services/{executor,engine,agents}, services/api/src/{trade-keys,trade-routes,hl,sol,sol-routes,server,limits-routes}.ts, packages/hl + packages/sol (small additions), packages/ui-chat/src/cards.tsx (TradeRequest, SignerContext), apps/web keys notice, tests, docs. NOT packages/vault, NOT apps/extension |
| Claude subagent of f86b265f (vault V1) | 2026-11-10 | docs/VAULT.md V1 DONE 2026-11-10: packages/vault, the password-locked key vault on the device (WebCrypto, storage adapters, idle lock, Hyperliquid and Solana signers, React hook; 64 tests; API in packages/vault/README.md) | packages/vault only (plus pnpm-lock.yaml entries for it) |

## Rules

- MAINNET (owner 2026-12-25, supersedes the testnet-only rule): Live = mainnet only. Hyperliquid mainnet, Solana
  mainnet (Jupiter), EVM Arbitrum, Base and Ethereum (Uniswap). tome adds NO per-trade or daily caps of its own; each
  user's own optional account limits still apply, and every live trade still needs the user's approval and their
  device's signature. EVERY TRADE IS LIVE (owner 2026-12-26): practice mode is gone (migration 0039). A venue
  without a signer switched on, or not open for live trading, is refused with one plain reason (`venueReady` in
  services/executor/src/default-mode.ts); a size above what the user can spend on the venue is refused with
  `FundsError`. Strategies and agents run in Alerts or Live. Testnets are no longer used for live trades. The
  venue switches (`*.mainnet_enabled`) stay as admin kill switches. Plan: docs/MAINNET.md. Token launch only on the
  owner's go.
- Every agent belongs to a user and trades only that user's money. No house agents.
- The model never builds raw transactions. A deterministic executor checks limits and prepares the order; the
  user's device signs it.
- Keys (docs/VAULT.md): tome is not a wallet, and THE SERVER NEVER RECEIVES A PRIVATE KEY. Keys live in a
  password-locked vault on the user's device. The server knows public data only (the signer registry), prepares
  the exact payload, checks that the registered key signed exactly that, and relays it. No route may accept a
  secret, no column may hold one, and nothing may be added that signs on the server with a user's key. There is
  no transfer or withdraw payload ON THE SERVER and none may be added (owner 2026-12-26: withdrawals and the USDC to Hyperliquid deposit move (Circle CCTP from Arbitrum, Base or Ethereum, or the legacy Bridge2) are built, signed and sent by the DEVICE only, `packages/vault/src/withdraw.ts`, from the Withdraw/Deposit sheets after the user types the destination; the trade allowlists stay closed); the model never sees a key or builds a transaction. A
  key that is switched off is never asked to sign.
- Every fee, split, royalty rate and limit is admin-editable (on chain where it lives on chain); never hardcoded.
- No em dashes or en dashes anywhere (code, copy, commits). Geist sans in UI, no monospace, no tiny uppercase
  eyebrows, no hover-lift/fade-up motion.
- No invented numbers in the UI: every figure traces to data or the screen says it does not exist yet.
- Secrets: never print, log, return or commit a key. LLM keys are read from `TOME_PROVIDERS_ENV`, then `~/.config/units/model.env`, then
  `~/.config/units/providers.env`.
  Privy from `~/.config/tome/privy.env`. Testnet wallets in `~/.config/tome/`.
- Never `pkill` by pattern; kill by PID after checking what it is. `solana config` is global: pass `-k`/`--url`.

## Ports

12200-12249 (checked free 2026-11-05). 12200 web, 12201 api, 12202 engine/signals ws, 12210-12219 local validator.
Checks: 12240 fake Hyperliquid, 12241 anvil fork of Sepolia, 12242 anvil fork of Base Sepolia, 12243 the outcome
lane's fake, 12248/12249 the outcome mainnet test's two fakes, 12244 Jupiter lane, 12245 EVM lane, 12246 web dev for checks, 12247 API for checks.

## Layout

apps/web (Next 16), apps/extension (MV3 side panel with the device vault), packages/{core,db,hl,sol,model,coach,ui-chat,vault,route},
services/{api,signals,engine,executor,ideas,coach,notify,agents,settle,receipts}, programs/{mandate,testamm} (Anchor).

## Programs (programs/, Anchor 0.31.1)

- `mandate` 7bpbmne9GuzU56r6Sw1LycGBJBkH2yQH8dzPmM4HBQzh, `testamm` GQtJAEEi72u8UDa2aUEms2b1iWqgT6wnKohNChfkQ7Jt (test-only venue
  with hostile modes). Program keypairs live in `~/.config/tome/*-program-keypair.json`; copy them into
  `programs/target/deploy/` before building. Never `cargo clean` / delete target/ without that backup.
- Tests: `cd programs && anchor build && cd tests && npm install && npm test` (LiteSVM, no ports).
- MAINNET GATE: the generic swap has no on-chain price reference (pearl-sol's PumpSwap version quoted the pool
  itself). Before mainnet, add a Pyth (or Jupiter-quote attestation) bound on `min_out` so a bad route cannot bleed
  value inside the per-trade caps.

## Devnet (2026-11-05)

`programs/devnet.json` has every address. Deployer + upgrade authority DrDrT1s5PyRH7B1nufcotvZac9LgLXCGJgJRFcryhtBG
(`~/.config/tome/devnet-deployer.json`); attestor, treasury and test-mint keys in `~/.config/tome/devnet/`. Config
initialized (protocol 10%, royalty cap 20%, challenge 600 s, venue 0 = testamm), test token pool 1M : 10 SOL.
`cd programs/tests && node devnet.cjs cycle` runs a real open, buy, sell, settle, withdraw round trip.

## tome-1 (docs/TOME-1.md)

tome's model = Claude Opus 5.5 core + weights tome owns. One package, `packages/model` (`@tome/model`): version
manifest `versions/tome-1.1.json` (1.1 = 1.0 + `prompts/browser.md` for the extension) + `prompts/*.md` (hashed; every message, idea and score stores the version),
distiller, 3-judge panel, idea scorer (prior weights, ridge refit with a time-split holdout gate), Glicko-2,
local embeddings (bge-small via transformers.js, no API), retrieval, merkle. `services/ideas` runs the pipeline
(distill, dedupe, judge, score, paper trade, devnet memo commits, refit) and its loops start inside the API.
- Claude calls go through OpenRouter's Anthropic-compatible endpoint (owner's choice 2026-11-08: the direct key in
  `~/.config/units/model.env` was revoked). `TOME_CLAUDE_ROUTE=anthropic` switches back; the server-side fallback
  beta is sent only on the direct route.
- Judges: claude-opus-5-5, google/gemini-4-argon, deepseek/deepseek-v4-pro-0813 (OpenRouter).
- Catalyst betas: `data/catalysts/{fomc,cpi}.json` (official schedules, sources inside), rebuilt with
  `pnpm --filter @tome/ideas betas`. Refit by hand: `pnpm --filter @tome/ideas refit`.
- Evals: `cd services/api && TOME_DATABASE_URL=postgres:///tome_test TOME_ENGINE=0 TOME_IDEAS=0 npx tsx evals/run.ts`
  (costs real API money, about 16 chat turns); `npx tsx evals/recheck.ts` re-checks the last run for free.
  Results in `packages/model/evals/results/`. Run before bumping the version.
- Ideas integration test: `TOME_DATABASE_URL=postgres:///tome_test pnpm --filter @tome/ideas test` (live judges,
  live prices, one devnet memo).

## Extension (docs/KEYS.md N2, apps/extension/CLAUDE.md)

`apps/extension`: MV3 side panel only (chat, browser tools, page glow, Explore). The old wallet was removed
2026-11-10 (no content scripts, no site providers); since then the panel holds the password-locked key vault
(packages/vault, VAULT.md V3) that signs the user's own live trades on the device, and lists every trade waiting
for the user (pending.tsx). Build setup derives from Leather (MIT, Hiro notice kept).
Not in the pnpm workspace (own lockfile, pnpm 10): `cd apps/extension && pnpm build` (dist/), load unpacked.
API address: user choice in Settings > Server, else the `TOME_CONFIG_URL` pointer, else build constant `TOME_API` (docs/DEPLOY.md). The web app reads `TOME_PUBLIC_API` and `TOME_PRIVY_APP_ID` at request time (apps/web/lib/runtime.ts).
- Side panel (`src/sidepanel/`): the tome chat via `packages/ui-chat` (shared with the web app) with browser tools
  run in the user's tab after a per-site ask (`tome:agent-sites`). Private fields are never read or typed.
  Server side: `services/api/src/{client-tools,chat}.ts` (turn pauses on a browser tool, `tool-results` resumes).
- Sign-in: Connect (connect this browser: code + `/connect` tab + claim poll) or a pasted access key; see
  "Access and sign-in" below. On a dev-auth API, Connect goes straight in as `owner`.
- Glow: the tab the open, signed-in panel sees glows green (only on sites the user allowed, or the tab tome was opened on); red and gone on sign-out or panel close. Site access is per site (`optional_host_permissions`), see apps/extension/CLAUDE.md.
- Tests: `pnpm test:unit`, `node scripts/open-check.mjs` (opening + sign-in, mock API on 12227),
  `node scripts/panel-check.mjs` (side panel e2e, live model, test page 12224 + its own API on 12226 against
  tome_test). Headless only.

## Access and sign-in (docs/KEYS.md N3)

`services/api/src/access-routes.ts`, migration 0014. `authenticate()` tries, in order: a tome access token
(`Bearer tome_...`; an unknown or revoked one is refused outright), a Privy token, the dev header. Wallet login is
gone: no `/api/auth/nonce`, no `/api/auth/wallet`, no `auth-wallet.ts`, no session JWT, no `auth.env` secret (the
`auth_nonces` table and `users.sol_login` remain, unused for sign-in).
- Token: `tome_` + 32 random bytes base64url, shown once, stored as sha256 hex in `access_tokens` (kind `browser`
  or `key`), revocable. `Caller.tokenId` is set for token callers; they cannot approve a connect or make keys.
- Connect this browser: the extension keeps a secret and sends its sha256 as `challenge`.
  `POST /api/auth/connect/start {challenge}` -> `{code}` (no auth); web page `/connect?c=<challenge>` calls
  `GET /api/auth/connect/info?c=` -> `{code, status}` (pending, approved, expired; unknown reads as expired with
  a null code) and `POST /api/auth/connect/approve {challenge}`; the extension polls
  `POST /api/auth/connect/claim {verifier}` (no auth): 202 `{pending:true}`, 200 `{token, who}` once, 410 after.
- Keys page (`/keys`): `GET /api/access` -> `{tokens, maxKeys}` (never a token or hash), `POST /api/access {label}`
  -> `{id, token}`, `POST /api/access/:id/revoke`.
- Config: `auth.connect_ttl_secs`, `auth.max_access_keys`, `auth.token_touch_secs`, `limits.connect_per_min`
  (start + claim, per IP).

## Trading keys (docs/VAULT.md V2, built 2026-11-10; replaces KEYS.md N4)

The server never receives a private key. `services/api/src/trade-keys.ts` (the signer registry),
`services/executor/src/{keys,live-account,sign,reconcile}.ts`, migration 0018, web `apps/web/components/trade-keys.tsx`.
- Where keys live: a password-locked vault on the user's device (`packages/vault`, V1; UI in the extension is V3,
  in the web app V4). Migration 0018 wiped every stored key and dropped `trade_keys.key_enc` and
  `accounts.agent_key_enc`; `seal`/`unseal`, the Hyperliquid agent keys tome made (`/api/hl/connect*`) and the
  Solana vault trading keys (`/api/sol/connect*`) are gone. Signers registered before V2 were retired by the
  migration: the user adds the key to a vault and registers it again.
- Registry: `trade_keys` is public data (kind `hl_api` | `evm_pk` | `sol_pk`, label, network, address,
  main_address for an API wallet, `location` extension | web, enabled, proven_at). Networks come from config
  `keys.allowed_networks`, testnets only; mainnet is refused in code (`assertTestnet`). `keys.max_per_user` caps
  the count. EVM keys on Sepolia or Base Sepolia are registered and switched only (on-chain EVM swaps are N6).
- Routes (web sign-in OR an access token: nothing here is secret; per-user limit `limits.keys_per_min`):
  `GET /api/keys/trading` -> `{keys, max, networks}`, `GET /api/keys/trading/challenge` -> `{challenge, expiresAt}`
  (`keys.challenge_ttl_secs`), `POST /api/keys/trading {kind,label,network,address,mainAddress?,location,proof,challenge?}`,
  `POST /api/keys/trading/:id/toggle {enabled}`, `POST /api/keys/trading/:id/remove`.
- No secret gets in: any body with a field named secret / privateKey / key (and spellings) or a value that looks
  like a key (64 hex characters, an 87 or 88 character base58 string, a list of 64 bytes) is answered 400 "tome
  never accepts private keys. Keep the key in your device vault." (`hasKeyMaterial` in executor `keys.ts`). These
  handlers answer every error with a fixed sentence (never the request, never a parser message). Keep it so.
- Proof of control: `proof` is the key's signature over the challenge text. EVM and `hl_api`: personal_sign
  (EIP-191), 0x + 130 hex, recovered and compared with `address`. Solana: ed25519 over the UTF-8 bytes, base64
  (not base58: that would look like a key), verified against `address`. A challenge is single use.
- A registered signer starts off. Registering links an `accounts` row (`trade_key_id`; `agent_address` = the
  signer's address); `liveAccount()` picks the newest signer that is on, and throws "This
  key is switched off. Turn it on in Keys." when every one is off. Remove retires the row and detaches the account.
- Coach: a proven `evm_pk` marks its own linked address as proven; an `hl_api` key marks the account it trades for
  once Hyperliquid lists the API wallet (`extraAgents`). Existing linked rows only (`markAddressProven(..., false)`
  in `services/coach/src/proof.ts`); registering does not link an address. The wallet proof routes still exist.
- Hyperliquid: an `hl_api` registration asks `/info extraAgents` (`verified`, `not_listed`, `not_verified`) and
  `maxBuilderFee`. Orders carry tome's builder fee only if Hyperliquid already reports the approval (`hlBuilder`).
  OWNER DECISION PENDING: keep that, or require the approval.
- What no longer works without a device: every live open, every live close (early close, stop-everything, a
  strategy or agent stop that closes, a Solana stop or target), and anything on a key that is off. Requests for
  those wait for a device and expire.
- The mandate vault (programs/mandate) is no longer reachable for trading from the API: tome holds no trading
  key for it. The program and `packages/sol` are untouched (royalty settle still uses them); the owner of an
  older vault can still build deposit, withdraw, limits, pause and revoke transactions (`/api/sol/tx`) and sign
  them with their own wallet. `resume` is gone.
- Tests: `services/api/test/signers.it.test.ts` (10), `trade-sign.it.test.ts` (3, exchange endpoint mocked at
  fetch), `sol.it.test.ts` (6, real devnet: register, prepare, device signs, relay, close);
  `services/executor/test/sign.it.test.ts` (11); `packages/hl` and `packages/sol` unit tests for the trigger wire,
  signer recovery and the exact-transaction check.

## Venues (built 2026-11-29; plan ~/.claude/plans/goofy-tumbling-sloth-of-2a44a394-fa33-485a-ad0a-bc190c33bf62.md)

Matched to Weft's market list plus EVM. Every venue keeps the same rules: tome asks, the server prepares the exact
payload, the device vault signs, the server checks the signed bytes without a key and relays what it prepared.

| Market | Venue / network | How | Proven |
| --- | --- | --- | --- |
| Crypto perps | hyperliquid / testnet | built-in path (sign.ts) | fake exchange; signer vs vendor vectors; no real fill (no testnet USDC) |
| Stock perps (HIP-3, e.g. xyz:NVDA) | hyperliquid / testnet | built-in path; live price reads the market's own dex | fake exchange |
| Prediction markets (HIP-4) | hyperliquid / testnet or mainnet (capped, hl.mainnet_enabled, spot USDC), market `outcome:<id>:yes\|no` | plugin `hl-outcomes`, settlement loop | fake exchange; real testnet reads; share size decimals UNVERIFIED (`hl.outcome_sz_decimals` 0) |
| Solana test token | solana / devnet | built-in path, testamm pool | real devnet swaps, also signed in the extension |
| Solana tokens and stocks | solana / mainnet | plugin `jupiter` (Swap API v2 /build, server-compiled v0, rug checks) | real mainnet transactions built, vault-signed, simulated; NEVER SENT (needs the owner's key and word) |
| EVM tokens | evm / sepolia, base-sepolia | plugin `uniswap` (QuoterV2 across tiers, SwapRouter02) | real signed swaps on anvil forks; not on the real testnets (no testnet ETH used) |

- Plugins: `services/executor/src/venues.ts` (interface, `registerVenue`, `pluginFor`), registered in `plugins.ts`,
  code in `venues/{hl-outcomes,jupiter,uniswap}.ts`. Hyperliquid perps and Solana devnet stay the built-in cases.
  Positions carry `network` (migration 0023). Routing providers: `packages/route` (`jupiter`, `uniswap-v3`).
- Config: 0024 (Solana mainnet switch and caps), 0025 (`hl.outcome_*`), 0026 (`sol.jup_*`, `fees.jup_*`), 0027 (`evm.*`).
- Routes: `/api/outcomes/search`, `/api/outcomes/<id>`, `/api/jupiter/{tokens,safety,quote,caps}`, `/api/evm/{tokens,quote}`,
  `POST /api/positions/:id/close`, `GET /api/trades?status=waiting`. Chat tools: `propose_trade` (every venue, `network`,
  `pay`), `find_outcomes`, `close_position`.
- Device signer (`packages/vault/src/ui.tsx` signerFor) routes on `sign.venue`, refuses venues it does not know, and
  picks the key of the trade's network (a devnet Solana key never signs mainnet; `signEvmTx` allows only the testnet
  chain ids and the configured router or an approve to it).
- Fake Hyperliquid for whole-server checks: `TOME_HL_API_URL=http://127.0.0.1:12240` (loopback only, never mainnet),
  `packages/hl/test/fake-hl.ts`.
- Browser checks (no model): `node apps/extension/scripts/venues-check.mjs` (24: perps, stock perp, prediction
  market, Solana devnet swap, Sepolia fork swap, all signed in the panel) and `node apps/web/e2e/venues-sign.mjs`
  (15, signed in the browser vault, under the CSP). They raise requests with `services/api/evals/venue-seed.ts`.
- Jupiter keyless is 30 requests a minute; an approve then takes about 5 s. `JUPITER_API_KEY` removes the wait.
- Web app: Content Security Policy with a per-request nonce (`apps/web/proxy.ts`); the root layout renders per request.

## Coach (docs/COACH.md)

`packages/coach` (round trips, 15 detectors, pre-trade check, profile, lines) + `services/coach` (sync linked
Hyperliquid addresses read-only, mainnet included; loops start in the API, `TOME_COACH=0` turns them off).
Routes `/api/coach/*`, chat tool `my_trading`. Thresholds: user rules, else `coach.*` config. C1 done; next C2
(Coach page, rules card in chat), C3 (extension watch mode), C3b (research while you browse), C4, C5 (learning).

## Backend (docs/BACKEND.md, built 2026-11-09/10)

Everything runs inside the API process (`services/api/src/server.ts` wires routes and loops). Each loop has an
off switch: `TOME_ENGINE`, `TOME_IDEAS`, `TOME_COACH`, `TOME_AGENTS`, `TOME_SETTLE`, `TOME_TELEGRAM`, `TOME_RECEIPTS` (`=0`).
Use `TOME_SETTLE=0 TOME_AGENTS=0` for API instances started by tests (the settle loop settles on chain).
- Solana: `packages/sol` (devnet only) + executor Solana branch (live swaps are prepared and the
  device signs, see "Trading keys"); routes `/api/sol/*` (status, quote, the owner's own transactions for an older vault).
- Signals: reader registry in `services/signals` (`wiredSignals()` feeds the chat prompt). X posts cost money
  (Apify, capped by `signals.x_*` config). Live prices: `packages/hl/src/ws.ts`. Liquidations not wired.
- Limits: strategy budget / daily loss / expiry and per-user account limits (`services/executor/src/guard.ts`),
  `POST /api/kill` (stops everything on the server at once; live positions come back as `needsSignature` and
  `signRequests`, see "Trade requests"). Notifications: `services/notify` stores every event; Telegram needs
  `~/.config/tome/telegram.env` (TELEGRAM_BOT_TOKEN).
- Agents: `services/agents`. Model decides, fixed checks gate, the owner approves the request (and, live, the
  owner's device signs it). Never a house agent.
- Royalties: `services/settle`. Solana: attestor-signed `settle` (program requires it when a vault has a royalty
  rate; devnet upgrade slot 520534492), epochs, claims. Hyperliquid: bills the user pays with a signed usdSend;
  author USDC payout from escrow is NOT built. Attestor key `~/.config/tome/devnet/attestor.json` needs devnet SOL.
- Ops: `services/api/src/ops.ts` (request limits, model spend ledger + daily cap, admin routes; first admin from
  `TOME_ADMIN`). Every limit and fee is a config row; edits go through `/api/admin/config` and are audited.
- 2026-12-27: tome-prod-2 (64.95.10.163) backed up to ~/backups/tome-prod-2-2026-12-27/ (box tarball with deploy/.env + secrets, fresh dump tome-20261226T231231Z.sql.gz also in ~/Backups/tome/dumps, RESTORE.md). Owner decided to delete BitLaunch boxes when not in use; the API delete was blocked by the permission check, so the box is STILL RUNNING until the owner approves. Rebuild with deploy/move.sh, then carry over deploy/.env values from the tarball (see RESTORE.md).
- Deploy kit: `deploy/` + docs/DEPLOY.md. Running in production since 2026-12-20 on 64.95.10.163 (see the server move row above; the 2026-12-01 box is gone).
- Full test run: `TOME_DATABASE_URL=postgres:///tome_test TOME_SETTLE=0 TOME_AGENTS=0 pnpm -r --workspace-concurrency=1 test`
  (live Hyperliquid, devnet and model calls; run serially or Hyperliquid rate-limits).

## Trade requests (always ask) (docs/KEYS.md N5 + docs/VAULT.md V2, built 2026-11-10)

tome asks before every trade, after it has a plan, and a live trade is signed on the user's device.
`services/executor/src/request.ts` is the one gate, `sign.ts` builds and checks what is signed:
- `requestTrade` / `requestClose` run the limit checks, resolve the account, market metadata, size and a quote,
  store a `trade_requests` row (migrations 0016, 0018) and emit `trade_request` (bell, Telegram, events stream).
  Call sites: engine `tickStrategy`, agents `tick.ts` (the thesis is the plan), chat tool `propose_trade`
  (one-off trades; `ExecInput.strategyId` is optional, positions then have no strategy).
- Approve (`POST /api/trades/:id/approve`, `services/api/src/trade-routes.ts`): atomic, one fresh price
  (`market.midNow`: websocket mid, REST fallback), drift check against the quote. No model call on this path;
  never add one.
  - Limits (and, for Hyperliquid, funds) are checked again, then the payload is PREPARED and returned as
    `{ status: "sign", sign, summary: string[], trade }`; the row stays `approved` with `prepared` set
    (`awaitingSignature` in the view) for `trade.sign_ttl_secs`. Approving again while unsigned prepares a fresh one.
    - Hyperliquid `sign`: `{ venue, network: "testnet", keyAddress, action, nonce, vaultAddress: null, expiresAt,
      pre?: [{action, nonce}], post?: [{action, nonce}] }`. `action` is the exact L1 action (hash it as
      `signL1Action` does: vaultAddress null, expiresAfter null, testnet). With a stop and/or target and
      `hl.tpsl_on_exchange`, it is ONE order action, grouping `normalTpsl`: the entry (IOC within
      `hl.max_slippage_bps`) plus reduce-only market trigger orders (`triggerOrderWire` in `packages/hl`). `pre` is
      a leverage update, only when the venue's leverage differs. `post` (closes only) cancels the stop and
      target left resting, and is relayed only after the close filled completely.
    - Solana `sign`: `{ venue, network: "devnet", keyAddress, txBase64, expiresAt }`: an unsigned legacy
      transaction, recent blockhash, fee payer = keyAddress, built with `directSwapTestammIxs`.
    - `prepared` keeps the payload as a STRING inside the json: jsonb reorders keys and the action's hash depends
      on their order. Never store an action as jsonb and sign or relay what comes back.
- Submit (`POST /api/trades/:id/submit`): Hyperliquid `{ signature: {r,s,v}, pre?: [{r,s,v}], post?: [{r,s,v}] }`,
  Solana `{ signedTxBase64 }`. The server recovers the signer of each action (`recoverL1Signer`) or checks the
  transaction's message equals the prepared one byte for byte and `keyAddress` signed it (`checkSignedTx`), then
  relays the PREPARED payload (`ExchangeClient.relayL1`, `submitExact`) and records the fill. A wrong signer, a
  tampered transaction (400), an expired payload (410) or a request not awaiting one (409) changes nothing.
  `latency_ms` = prepare time + submit received to order sent.
- Exits. Hyperliquid live: the stop and target rest on the exchange (`positions.exits_on_venue`), fire with the
  computer off, and the engine only reconciles: it reads the account's fills (public info API, every
  `hl.reconcile_every_secs`) and records the real fill (`reconcile.ts`, `venue_fills_seen`). Live Solana, and a live Hyperliquid position whose exits the exchange did
  not take: a hit stop or target raises an URGENT close request (`urgent`, source `system`,
  `trade.urgent_ttl_secs`), because only a device can sign it. The card says so before the user approves.
- Stop-everything (`killAll`), a strategy stop that closes, an agent halt: strategies, agents and waiting
  requests stop at once on the server; each live position becomes an urgent
  close request (`closeOrAsk`). `KillResult.needsSignature` is how many still need a device.
- Always asks: every open and every close. Alerts mode never trades and never asks.
- A strategy run is counted when a request of that firing executes. One unanswered request per strategy action;
  after a rejected, expired or failed request a strategy waits `trade.reask_cooldown_secs`. Stopping a
  strategy or agent, or stop-everything, cancels its waiting requests, including approved ones nobody signed
  yet; urgent closes are left alone (a device may be signing one). An agent does not think while one waits.
- A propose_trade call ends the chat turn (`chat.ts`); the card (`TradeRequest` in `packages/ui-chat/src/cards.tsx`)
  and the side bar strip (`apps/web/components/pending-trades.tsx`) call the API directly. The card takes a
  signer from `SignerContext` (or its `signer` prop): `{ ready, lockedReason?, holds?(keyAddress), sign(sign,
  summary) => submit body }`. With none, or one that is not ready, a live request shows the reason and Approve
  stays off; with one it goes approve, "Signing", "Sending", then the fill. The host apps provide it: the extension (V3, whole panel) and the web app (V4, every page).
- Config: `trade.approval_ttl_secs` 120, `trade.sign_ttl_secs` 20, `trade.urgent_ttl_secs` 900,
  `trade.max_drift_bps` 50, `trade.reask_cooldown_secs` 300, `trade.stuck_after_secs` 120, `hl.max_slippage_bps`
  100, `hl.tpsl_on_exchange` true, `hl.reconcile_every_secs` 15.
- The live feed must be on for a fast approve: it starts with the engine, or with `TOME_LIVE=1` when the engine
  is off. Without it approve does one REST read (about 2 s).
- Card states by hand: start an API on 12233 against tome_test, `npx tsx evals/trade-seed.ts` in services/api,
  then `node apps/web/e2e/trade-cards.mjs <chatId>` (headless).
- A user closes their own position with `POST /api/positions/:id/close` or the chat tool `close_position`
  (a close request the device signs). `GET /api/trades?status=waiting` lists
  pending requests plus approved ones still waiting for a signature (the web strip and the extension list use it).
- Not proven: a real Hyperliquid fill (needs testnet USDC: the signed payload is checked for format and signer
  against a fake exchange, and the trigger wire against the vendor's own signing vector). Solana prepare, sign,
  submit is proven on devnet.

## Data receipts and consent (docs/DATA.md D1, built 2026-11-10)

`services/receipts` (`@tome/receipts`), `services/api/src/receipts-routes.ts`, migration 0017, web `/data` and `/verify`.
- One consent ("Teach tome"): `terms_versions` (kind tos or privacy, hash = sha256 of the text as served) and
  `consents`. Accept (`POST /api/consent/accept {tos_version, privacy_version}`, must be the versions in force)
  sets `users.training_opt_in` and `users.teach_opt_in`; withdraw (`POST /api/consent/withdraw`) clears both, sets
  `chats.train` false and appends `consent_withdrawn` to every receipt of the user. `GET /api/consent` gives the
  terms and the state. The older switches (`POST /api/me/training`, `/api/coach/teach`) answer 409 when asked to
  turn on without a consent in force; off always works. The web has one control, on `/data`.
- THE TERMS TEXT IS A DRAFT ("draft-1", seeded by the migration) pending the owner's approval, and marked so in
  the UI. A new version is a new `terms_versions` row; never edit a row (its hash is inside receipts).
- A receipt (`data_receipts`, history in `receipt_events`, seq 0 = registered) is trace-v1.0 metadata: content
  hash, size, `contributor.anon_id`, the consent versions and hashes, app, timestamps, `provider_payload {kind,
  schema}` plus a short per-kind list of public fields (`PUBLIC_FIELDS` in `receipt.ts`; anything else throws).
  Never content, amounts, markets, addresses, names or internal ids: anchors are public. `issueReceipt` returns
  null without a consent in force. `metadata_root` = "sha256:" + sha256 of the sorted-key compact JSON without
  the top-level `attestation` (`canonical.ts`).
- Ids: `anonId(userId)` and `sourceRecordId(kind, recordId)` are HMAC-SHA256 under the secret in
  `~/.config/tome/receipt-secret` (`TOME_RECEIPT_SECRET_FILE` overrides; made on first use, mode 0600). Never
  print it; losing it changes every id from then on. Back it up before the first real receipt.
- Updates (`updateReceipt`: `payment_credited`, `consent_withdrawn`, `corrected`) carry the full state, chain
  by `prev_metadata_root`, and stop at 100 per receipt (Trace's cap; `receipts.max_updates` can only lower it).
  Only the first payment credit is stamped, time only.
- Hooks: an idea when it is stored or published (`receiptForIdea` in `services/ideas/src/pipeline.ts`); a trade
  fingerprint of a proven address (`receiptTrades` in the coach learning pass); a royalty share credited to an
  author (`creditReceipts` in `services/settle/src/accrue.ts`). The `tome-ideas` and `tome-trades` commits are
  unchanged; their signer and devnet check now live in `services/receipts/src/memo.ts`.
- Anchors (`receipts.anchors`, loop every `receipts.batch_secs`, `TOME_RECEIPTS=0` turns it off): `solana` writes
  the merkle root of a batch's metadata roots to a devnet memo `tome-receipts:<batch>:<root>` and stores each
  receipt's merkle path in `receipt_anchors.proof` (devnet only, refused otherwise). `trace` posts to the DATA
  Foundation's Trace (docs.datafdn.org/trace/integration) and runs only when `receipts.anchors` includes
  "trace", `receipts.trace_provider` is set and `~/.config/tome/trace.env` holds `TRACE_API_KEY=`; otherwise it
  is skipped and says so once. OWNER: Trace write access is by invitation; ask the DATA Foundation for provider
  keys (staging first). The production host is refused in code. The provider policy is sent only once
  `receipts.public_base` (the API's public address, used for the terms links) is set.
- Public, no sign-in, per-IP limit `limits.verify_per_min`: `POST /api/verify {hashes}` (content hashes or
  receipt roots, at most `receipts.verify_max_hashes`) and `GET /api/terms/<kind>/<version>` (the text a hash
  names). `GET /api/receipts` is the caller's own list. `/verify` renders outside the sign-in gate (`PUBLIC` in
  `apps/web/components/shell.tsx`), hashes dropped files in the browser, and re-checks each root and merkle
  path in the browser.
- Kind `activity` (migration 0037): one per batch of companion activity for the incentives program (docs/INCENTIVES.md); public fields `source`, `pointer`, `research` only.
- Not built: decision and feedback receipts (D3, D4; the kinds exist), re-registering old records after a
  user withdraws and accepts again (their old receipts stay marked withdrawn), attestation signatures.
- Tests: `services/receipts` (27, one real devnet memo when the devnet key is present),
  `services/api/test/receipts.it.test.ts` (8, starts its own API on 12234). Pages by hand: an API on 12231
  against tome_test, `npx tsx evals/receipts-seed.ts reset|issue` in services/api, then
  `node apps/web/e2e/data-pages.mjs first|full|withdraw` (headless).

## Running locally

- api: `cd services/api && TOME_DEV_AUTH=1 npx tsx src/server.ts` (127.0.0.1:12201; runs the engine too)
- web: `cd apps/web && npx next dev --port 12200 --hostname 127.0.0.1`
- screenshots: `cd apps/web && node e2e/screens.mjs <chatId>` (headless Chromium from ~/cadre-web's playwright)
- tests: `pnpm -r test` (engine integration needs `TOME_DATABASE_URL=postgres:///tome_test`)
- Claude: via OpenRouter (`OPENROUTER_API_KEY` in providers.env). The direct Anthropic key in model.env is revoked.
