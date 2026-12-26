import type { Metadata } from "next";
import { APP_URL } from "@lander/components/tome/home-content";
import { SubPage } from "@lander/components/tome/subpage";
import { DocsToc } from "./toc";

export const metadata: Metadata = {
  title: "tome docs",
  description: "How tome works: signing up, chatting a trade, strategies, agents, the Chrome extension, keys and security, and rewards.",
};

// Every statement here matches what tome does today (CLAUDE.md "Rules", "Venues", "Trade requests", "Trading keys",
// "Data receipts and consent", docs/INCENTIVES.md). Figures that live in admin config (limits, fees, the practice
// balance, username lengths) are not written in; the app shows them where they apply.
const SECTIONS = [
  { id: "start", title: "Getting started" },
  { id: "trading", title: "Chat and trading" },
  { id: "strategies", title: "Strategies" },
  { id: "agents", title: "Agents" },
  { id: "extension", title: "The extension" },
  { id: "security", title: "Keys and security" },
  { id: "rewards", title: "Rewards" },
  { id: "faq", title: "Questions" },
];

export default function DocsPage() {
  return (
    <SubPage
      title="Docs"
      lede="How tome works, from signing up to your first live trade, your strategies and agents, the Chrome extension, and the rewards program."
    >
      <div className="tm-docs">
        <DocsToc items={SECTIONS} />
        <div className="tm-docs__body">
          <section id="start" className="tm-doc">
            <h2>Getting started</h2>
            <p>
              Open <a href={APP_URL}>tome</a> and press Get started. Sign-up is a short conversation with three
              questions.
            </p>
            <ol>
              <li>
                <strong>Pick a username.</strong> tome fills in one it made up (a word, another word and a few digits)
                and checks every change as you type. Use lowercase letters, numbers and underscores. It is how you
                show up on the rewards leaderboard, and you can change it later in Settings.
              </li>
              <li>
                <strong>Add an email if you like.</strong> With one you can sign back in on any device with a code.
                Without one, this browser and your recovery phrase are your way in. tome&apos;s server does not store
                the email.
              </li>
              <li>
                <strong>Set up your wallets.</strong> Connect a wallet you already have, or let tome make new ones: a
                12-word recovery phrase is made in your browser, and the EVM and Solana keys from it go into a vault on
                this device under a password you choose. Write the words down. They are the only way to get the
                wallets back, and tome never sees them.
              </li>
            </ol>
            <p>Then choose where to use tome: the web app, or the Chrome extension.</p>
            <h3>Practice or live</h3>
            <p>
              Live is the default. A trade, a strategy start or your portfolio uses live when you have a key switched
              on for that venue in Keys and the venue is open for live trading. When either is missing, tome uses
              practice and tells you why in one line.
            </p>
            <p>
              Practice is one USDC balance at real prices, charged each venue&apos;s real fees. It stays one switch
              away whenever you want to try something first.
            </p>
            <p>
              Logging back in works with your email code, Google, or your recovery phrase.
            </p>
          </section>

          <section id="trading" className="tm-doc">
            <h2>Chat and trading</h2>
            <p>
              Ask about a coin, a stock, a headline or a prediction market. Answers come back as live cards: prices
              and charts, news, posts, fear and greed, top traders and your portfolio.
            </p>
            <h3>Say the trade</h3>
            <p>
              Say what you want in plain words, like &ldquo;long ETH with $200, stop at 3,000&rdquo;. tome prepares the
              order and shows a trade card: the market, the size, the stop and target, the fee and your cash
              afterwards. Nothing happens until you press Approve.
            </p>
            <ol>
              <li>tome checks your limits and a fresh price, then prepares the exact order.</li>
              <li>You read it and press Approve.</li>
              <li>For a live trade, the vault on your device signs it. Practice fills at once.</li>
              <li>The server checks that your registered key signed exactly what was prepared, then sends it. A stale or changed order is refused.</li>
            </ol>
            <p>
              On Hyperliquid, your stop and target rest on the exchange, so they still work with your computer off.
              Close a position from the chat or from Portfolio; a live close is signed on your device the same way.
            </p>
            <h3>Venues</h3>
            <ul className="tm-doc__venues">
              <li><b>Hyperliquid perps</b>Crypto perpetuals, in dollars, with leverage you choose.</li>
              <li><b>Hyperliquid stock perps</b>Perpetuals on stocks such as Nvidia, priced on their own market.</li>
              <li><b>Prediction markets</b>Buy yes or no shares on Hyperliquid outcome markets with USD.</li>
              <li><b>Solana tokens</b>Swaps through Jupiter, with safety checks on the token in the quote.</li>
              <li><b>Ethereum, Base and Arbitrum</b>Token swaps through Uniswap, at the best route across pool tiers.</li>
            </ul>
          </section>

          <section id="strategies" className="tm-doc">
            <h2>Strategies</h2>
            <p>
              A strategy is an idea written as a plan you can read: a <strong>signal</strong> to watch, a{" "}
              <strong>trigger</strong> that has to come true, and the <strong>action</strong> tome prepares when it
              does. Tell tome the idea in the chat and it drafts the strategy for you to edit.
            </p>
            <ul>
              <li><strong>Signals</strong> read prices and indicators, news, posts on X, forecasts, fear and greed, the economic calendar and wallets.</li>
              <li><strong>Triggers</strong> are the condition on that signal, such as a price crossing a level or the news turning bullish.</li>
              <li><strong>Actions</strong> are trades, and a strategy can branch to different actions on different outcomes.</li>
            </ul>
            <p>
              Start it as alerts only, in practice, or live. Live trades from a strategy still wait for your approval
              and your device&apos;s signature. A strategy can carry its own budget, a daily loss that stops it and an
              end date, and every change is kept as a revision you can go back to.
            </p>
            <h3>Watch</h3>
            <p>
              A watch is the smallest strategy: one signal, one trigger and no trade. tome tells you when the trigger
              starts to hold. Ask it to &ldquo;watch&rdquo; something in the chat.
            </p>
          </section>

          <section id="agents" className="tm-doc">
            <h2>Agents</h2>
            <p>
              An agent is yours, trades only your money, and runs inside limits you set. There are no house agents.
            </p>
            <ul>
              <li><strong>The brief.</strong> In your own words: what it trades, when it should act and how careful to be.</li>
              <li><strong>Markets and budget.</strong> What it may trade and how much of your money it may use.</li>
              <li><strong>Limits.</strong> Most leverage, risk per trade as a share of the budget, a daily loss and a drawdown that halt it, and how often it thinks.</li>
              <li><strong>Ideas.</strong> Optionally it reads public ideas from tome users and cites them, and a share of profit you choose goes to the ideas it used.</li>
            </ul>
            <p>
              The model decides, fixed checks gate every decision, and each trade it wants comes to you as a request
              to approve. A live one is signed on your device.
            </p>
          </section>

          <section id="extension" className="tm-doc">
            <h2>The extension</h2>
            <p>
              tome for Chrome is the same tome in your browser&apos;s side panel, next to the page you are reading.
              Ask about a post, a chart or a token page and it reads the tab: the address, the title, the visible text
              and a screenshot when it helps. Explore follows the links on a page and reads them too. You can drop in
              photos, PDFs and spreadsheets.
            </p>
            <ul>
              <li><strong>Allowed sites only.</strong> tome asks before it reads or acts on a site (once, always or no), and Chrome asks too. Remove a site any time in the panel&apos;s Settings. Private fields are never read or typed into.</li>
              <li><strong>Shortcut.</strong> <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Y</kbd> opens the panel; on a Mac it is <kbd>Control</kbd> + <kbd>Shift</kbd> + <kbd>Y</kbd>.</li>
              <li><strong>Sign in.</strong> Press Connect in the panel and approve it in the web app, or paste an access key you made on the Keys page of the web app. Either can be revoked there.</li>
              <li><strong>Its own vault.</strong> The panel keeps a password-locked vault that signs your live trades, and lists every trade waiting for you.</li>
            </ul>
            <p>More on the <a href="/extension">Extension</a> page.</p>
          </section>

          <section id="security" className="tm-doc">
            <h2>Keys and security</h2>
            <p>
              tome is not a wallet. Your keys live in a password-locked vault on your device, in the browser or the
              extension. <strong>tome&apos;s server never receives a private key</strong>: it knows public details
              only (an address and a label), and it refuses anything that looks like a key.
            </p>
            <ul>
              <li>Each key has its own on and off switch in Keys. A key that is off is never asked to sign.</li>
              <li>The model never builds a transaction. A fixed executor checks your limits and prepares the order; your device signs it.</li>
              <li>There is no transfer or withdraw payload in tome at all.</li>
              <li>Account limits in Settings: a daily loss limit, the most you can have in open positions, and how many strategies run at once.</li>
              <li>Stop everything is one held button in Settings: every strategy and agent stops, practice positions close at once, and each live position comes to your device as a close to sign.</li>
            </ul>
            <p>More on the <a href="/security">Security</a> page.</p>
          </section>

          <section id="rewards" className="tm-doc">
            <h2>Rewards</h2>
            <p>
              Nothing is collected until you turn on <strong>Teach tome</strong> on the Data page. It covers your
              ideas, trading history, decisions and feedback, and in the extension, on sites you allowed, two more
              things: cursor movement (where the pointer is as a share of the window, and what kind of thing it rests
              on) and page research (the site, the page path, the title, the trading pairs written on it and how long
              it was in front of you).
            </p>
            <p>
              Never collected: anything you type, the value of any field, private fields, the page&apos;s text,
              cookies or your keys. Pause in the panel stops it at once, and withdrawing on the Data page stops it for
              good and takes your receipts out of the count.
            </p>
            <h3>Points, the pool and the leaderboard</h3>
            <p>
              Every contribution gets a public receipt, a fingerprint anyone can check on the Verify page, with no
              content in it. Your <strong>points</strong> are your counted receipts, each weighted by its kind. Each
              week a reward pool is split by share: your points this week over everyone&apos;s.
            </p>
            <p>
              The <a href="/leaderboard">leaderboard</a> lists everyone with points by username, this week and all
              time, with what has been paid. Connect X in Settings and switch on &ldquo;Show my X on the
              leaderboard&rdquo; to show your handle next to your username; it is off until you do.
            </p>
            <p className="tm-doc__callout">
              No pool has been paid yet, so every payout reads $0.00. The pool size is set by tome and shown on the{" "}
              <a href="/incentives">Rewards</a> page once it is announced.
            </p>
          </section>

          <section id="faq" className="tm-doc">
            <h2>Questions</h2>
            <p>
              Short answers to the common ones (does tome hold my money, will it trade without asking, what can I
              trade) are in the <a href="/#faq">questions on the home page</a>. Privacy and terms are under{" "}
              <a href="/privacy-policy">Privacy policy</a> and <a href="/terms">Terms</a>.
            </p>
          </section>
        </div>
      </div>
    </SubPage>
  );
}
