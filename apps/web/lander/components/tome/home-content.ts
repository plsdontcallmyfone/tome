// Copy and links for the homepage. Every claim matches what tome does today
// (live trades on mainnet by default once a wallet is on, each approved and signed on your device; practice USDC stays a switch).

/** The tome web app: the chat, served by this same app behind the sign-in gate. */
export const APP_URL = "/chat";

/** The extension's Chrome Web Store page. Empty until the listing is live; the page then says it is coming. */
export const EXTENSION_URL = "";

/** One row of a menu island: an icon (drawn in NavIslands.tsx), a title and one line about it. */
export type NavRow = { icon: NavIcon; title: string; body: string; href: string };
export type NavIcon =
  | "chat" | "page" | "check" | "wallet" | "signal" | "trigger" | "action" | "list" | "explore" | "file"
  | "sync" | "teach" | "receipt" | "steps" | "gem" | "vault" | "sign" | "limits" | "data"
  | "trophy" | "book" | "start" | "agent" | "help";

/** The picture card on the right of an island. */
export type NavCard = { tag: string; title: string; image: string; href: string };

export type NavLink = { label: string; href: string; rows: NavRow[]; card: NavCard };

// The picture cards are placeholders for now: swap the image, tag and title when there are real stories to show.
export const navLinks: NavLink[] = [
  {
    label: "Product",
    href: "/#product",
    rows: [
      { icon: "chat", title: "Chat about markets", body: "Ask about a coin, a stock or a headline.", href: APP_URL },
      { icon: "wallet", title: "Live or practice", body: "Trade from your own wallet, or practice USDC at real prices.", href: APP_URL },
      { icon: "check", title: "Approve every trade", body: "See the exact order and fee before you say yes.", href: "/security#signing" },
      { icon: "list", title: "Every market in one place", body: "Perps, stocks, predictions and tokens.", href: "/#product" },
    ],
    card: { tag: "Web app", title: "Say the trade", image: "/site/nav/product.webp", href: APP_URL },
  },
  {
    label: "Strategies",
    href: "/#strategies",
    rows: [
      { icon: "signal", title: "Signal", body: "What to watch: prices, news, posts or forecasts.", href: "/#strategies" },
      { icon: "trigger", title: "Trigger", body: "The condition that has to come true.", href: "/#strategies" },
      { icon: "action", title: "Action", body: "The order tome prepares for you to approve.", href: "/#strategies" },
      { icon: "steps", title: "Your strategies", body: "Read, edit and start them in the app.", href: "/strategies" },
    ],
    card: { tag: "Example", title: "Buy Nvidia when the news turns bullish", image: "/site/nav/strategies.webp", href: "/#strategies" },
  },
  {
    label: "Extension",
    href: "/extension",
    rows: [
      { icon: "page", title: "Reads the page", body: "Turn a post or a chart into a trade.", href: "/extension#what" },
      { icon: "explore", title: "Explore", body: "Follow the links on a page before you decide.", href: "/extension#what" },
      { icon: "file", title: "Files and photos", body: "Drop in a screenshot, a PDF or a spreadsheet.", href: "/extension#what" },
      { icon: "sync", title: "Same account as the web", body: "Your chats and positions in both places.", href: "/extension#start" },
    ],
    card: { tag: EXTENSION_URL ? "For Chrome" : "Coming soon", title: "tome in your side panel", image: "/site/nav/extension.webp", href: "/extension" },
  },
  {
    label: "Rewards",
    href: "/incentives",
    rows: [
      { icon: "teach", title: "How it works", body: "Install the companion, opt in, trade as usual.", href: "/incentives#how" },
      { icon: "data", title: "What is collected", body: "Cursor and page research, on sites you allowed.", href: "/incentives#collected" },
      { icon: "receipt", title: "Public receipts", body: "Proof it was counted, with no content in it.", href: "/incentives#trust" },
      { icon: "trophy", title: "Leaderboard", body: "Points and payouts by username, this week and all time.", href: "/leaderboard" },
      { icon: "gem", title: "Live trading data", body: "Why we think it is the data that matters most.", href: "/incentives/live-trading-data" },
    ],
    card: { tag: "Weekly pool", title: "Get paid for how you trade", image: "/site/nav/rewards.webp", href: "/incentives" },
  },
  {
    label: "Security",
    href: "/security",
    rows: [
      { icon: "vault", title: "The vault", body: "Your keys, locked with a password on your device.", href: "/security#vault" },
      { icon: "sign", title: "How a trade is signed", body: "tome prepares it. Your device signs it.", href: "/security#signing" },
      { icon: "limits", title: "Limits that hold", body: "Stop everything with one button.", href: "/security#limits" },
      { icon: "data", title: "Your data", body: "What is shared, and only when you opt in.", href: "/security#data" },
    ],
    card: { tag: "How it works", title: "Your keys never leave your device", image: "/site/nav/security.webp", href: "/security" },
  },
  {
    label: "Docs",
    href: "/docs",
    rows: [
      { icon: "start", title: "Getting started", body: "Sign up, pick a username, set up your wallets.", href: "/docs#start" },
      { icon: "chat", title: "Chat and trading", body: "Say the trade, approve it, your device signs it.", href: "/docs#trading" },
      { icon: "agent", title: "Strategies and agents", body: "Signal, trigger, action, and agents you brief.", href: "/docs#strategies" },
      { icon: "help", title: "Rewards and points", body: "How points are counted and what pays out.", href: "/docs#rewards" },
    ],
    card: { tag: "Docs", title: "How tome works, start to finish", image: "/site/detail-workflow.webp", href: "/docs" },
  },
];

export const footerColumns = [
  {
    title: "Product",
    links: [
      { label: "Open tome", href: APP_URL },
      { label: "tome for Chrome", href: "/extension" },
      { label: "Strategies", href: "/#strategies" },
      { label: "Rewards", href: "/incentives" },
      { label: "Leaderboard", href: "/leaderboard" },
      { label: "Security", href: "/security" },
      { label: "Docs", href: "/docs" },
    ],
  },
  {
    title: "Legal",
    links: [
      { label: "Privacy policy", href: "/privacy-policy" },
      { label: "Terms", href: "/terms" },
    ],
  },
];
