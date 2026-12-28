"use client";
// Privacy policy. Public, no sign-in: "/privacy" is in PUBLIC in
// components/shell.tsx. Every statement here traces to the code and repo docs as of 2026-12-28 (CLAUDE.md
// sections Rules, Trading keys, Trade requests, Venues, Data receipts and consent; docs/DATA.md;
// apps/extension/CLAUDE.md; the "Teach tome" text seeded in packages/db/migrations/0017). Admin-editable values
// are named by their config key, never copied. Text marked "owner to fill" is a placeholder for the owner.
import { Logo } from "@tome/ui-chat";
import "../data.css";
import "../legal.css";


const VERSION = "2";
const DATED = "28 December 2026";


const SECTIONS: [string, string][] = [
  ["who", "Who runs tome"],
  ["collect", "What we collect"],
  ["extension", "The browser extension"],
  ["keys", "Keys and signing"],
  ["use", "How we use data"],
  ["teach", "Teach tome (opt in)"],
  ["share", "Who receives data"],
  ["public", "What becomes public"],
  ["limited-use", "Chrome Web Store Limited Use"],
  ["keep", "Retention and deletion"],
  ["rights", "Your choices and rights"],
  ["security", "Security"],
  ["changes", "Changes and contact"],
];

export default function PrivacyPage() {
  return (
    <div className="vf">
      <header className="vf-bar">
        <a className="logo" href="/" aria-label="tome"><Logo /></a>
        <span>Privacy</span>
        <a className="btn small" href="/chat">Open tome</a>
      </header>
      <main className="vf-main">
        <h1 className="h1">Privacy policy</h1>
        <p className="sub">How tome, its website and its browser extension handle your information.</p>
        <div className="lg-meta"><span>Version <b>{VERSION}</b></span><span>Dated <b>{DATED}</b></span><span>Effective <b>{DATED}</b></span></div>

        <nav className="card lg-toc" aria-label="Contents">
          <ol>{SECTIONS.map(([id, t]) => <li key={id}><a href={`#${id}`}>{t}</a></li>)}</ol>
        </nav>

        <article className="card lg-doc">
          <section id="who">
            <h2>Who runs tome</h2>
            <p>tome is run by the tome team (&quot;tome&quot;, &quot;we&quot;, &quot;us&quot;). For anything about your data, contact us through <a href="https://github.com/plsdontcallmyfone/tome/issues">tome&apos;s support page</a>. We act as the controller of the personal data described here.</p>
            <p>tome is a chat for trade ideas. It turns an idea into a strategy, asks you before every trade, and has your own device sign each live trade. This policy covers the website, the API behind it and the tome Chrome extension.</p>
          </section>

          <section id="collect">
            <h2>What we collect</h2>
            <h3>Your account</h3>
            <ul>
              <li><b>Sign-in.</b> On the website you sign in with an email code, a wallet you already have, or a recovery phrase tome makes in your browser, through Privy. The phrase itself never leaves your browser. Our server stores your Privy user id and the public address of any wallet you connect. It does not store your email address; Privy holds it as part of your sign-in.</li>
              <li><b>Username.</b> The username you pick at sign-up (or one tome suggests), and when you last changed it. Older accounts may also hold the name given at sign-up.</li><li><b>X account,</b> only if you connect it in Settings: your X id and handle, when you linked it, and whether you chose to show it on the leaderboard.</li><li><b>Access tokens.</b> When you connect the extension or make an access key, the token is shown once and our server keeps only its sha256 hash, with a label, its kind and when it was last used. You can revoke one at any time on the Keys page.</li>
              <li><b>Settings and limits</b> you choose, such as your own trading rules and account limits, and your Telegram chat id if you connect Telegram.</li>
            </ul>
            <h3>What you do in tome</h3>
            <ul>
              <li><b>Chats.</b> Your messages, tome&apos;s answers, and the results of tools used during a chat. In the extension that can include page text and screenshots you allowed tome to read (see below); they are stored as part of that chat.</li>
              <li><b>Files you attach.</b> Photos, PDFs and text files you add to a message, with their file names. They are stored as part of that chat and sent to the model provider to answer you.</li>
              <li><b>Ideas</b> you save or publish, with their scores, paper trades and lineage.</li>
              <li><b>Strategies and agents</b> you create, their revisions, evaluations and activity.</li>
              <li><b>Trade requests, trades and positions:</b> what tome proposed, whether you approved, rejected or let it expire, the prepared order, the fill, and the resulting position and profit or loss. For live trades this includes the public address of the key that signed.</li>
              <li><b>Signer registry.</b> For each trading key you register: its kind, label, network, public address and whether it is switched on. Never the key itself.</li>
              <li><b>Coach.</b> Trading addresses you link so the coach can read their public history (for example Hyperliquid fills), the round trips and flags it computes, address proofs, and research lookups.</li>
              <li><b>Royalties</b> credited to you as an idea author, and claims.</li>
              <li><b>Notifications</b> tome sends you, stored so the bell can show them.</li>
            </ul>
            <h3>Usage and cost records</h3>
            <ul>
              <li>Per user, per day and per model: the number of model calls, tokens used and their cost, so the daily spend limit (config <code>limits.llm_daily_usd</code>) can be applied.</li>
              <li>Request counts used for rate limits. Some public routes (connect and verify) are limited per IP address. Our servers keep short service logs, which can include IP addresses, to fix errors and stop abuse.</li>
              <li>An audit log of configuration changes made by administrators.</li>
            </ul>
            <p>We do not use advertising cookies or third-party analytics.</p>
          </section>

          <section id="extension">
            <h2>The browser extension</h2>
            <p>The extension is a side panel with tome&apos;s chat. It does not read a page until you allow that site. What it can read and do:</p>
            <ul>
              <li><b>Page text, screenshots, tab titles and URLs</b> of a site, only after you allow that site. tome asks in the chat the first time it wants to use a site, and remembers your answer per site. You can remove a site at any time.</li>
              <li><b>Your list of open tabs,</b> only after you allow it.</li>
              <li><b>Actions on pages for you:</b> clicking, typing, scrolling, pressing keys, opening and switching tabs and following links, on allowed sites, when you ask tome to do something. Explore mode visits links on an allowed page and shows you exactly what text tome takes in.</li>
              <li><b>Private fields are never read or typed.</b> Password fields and similar private inputs are skipped when a page is read, and tome refuses to type into them. tome is told never to type passwords, seed phrases or keys.</li>
            </ul>
            <p>What the extension reads from a page is sent to our server and to the model provider to answer your request, and is stored in the chat it belongs to. Older screenshots are dropped from what is sent to the model later in a chat.</p>
            <p>The page glow (a short green pulse on the tab the panel sees) reads nothing.</p>
            <p>On your device the extension keeps your session token, the list of sites you allowed, the chat in progress, and your key vault (next section).</p>
          </section>

          <section id="keys">
            <h2>Keys and signing</h2>
            <p><b>tome&apos;s server never receives a private key.</b> Keys you use to trade live in a password-locked vault on your own device: in the extension, or in your browser on the website. The vault locks itself when idle. Our server knows only public data (each key&apos;s address and network), prepares the exact order, checks that your registered key signed exactly that, and relays it. No route accepts a secret: a request that looks like it carries a private key is refused. Deposits go straight to your own addresses. A withdrawal is built, signed and sent by your own device directly to the network; it never passes through our server.</p>
            <p>If you forget your vault password or clear your browser storage, we cannot recover your keys.</p>
          </section>

          <section id="use">
            <h2>How we use data</h2>
            <ul>
              <li>To run tome for you: answer chats, build and run strategies and agents, prepare trade requests, show positions, coach you on your own trading, and send the notifications you asked for.</li>
              <li>To apply limits and keep the service safe: rate limits, spend limits, trade limits, abuse prevention.</li>
              <li>To score ideas and pay royalties to their authors.</li>
              <li>To improve tome&apos;s models, only with your &quot;Teach tome&quot; consent (next section).</li>
            </ul>
            <p>We do not sell your data. We do not show ads and do not use your data for advertising. We do not use it to assess creditworthiness or for lending.</p>
          </section>

          <section id="teach">
            <h2>Teach tome (opt in)</h2>
            <p>tome learns from use only if you accept the &quot;Teach tome&quot; terms on the Data page. Nothing is pre-ticked, and without acceptance none of the following is used to improve models:</p>
            <ul>
              <li>trade ideas you publish or save;</li>
              <li>your own trading history, only from addresses you have proved are yours;</li>
              <li>your decisions when tome asks before a trade: approve, reject, or letting it expire;</li>
              <li>feedback you give on tome&apos;s answers.</li>
            </ul>
            <p>Each acceptance records which version of the terms and privacy notice you accepted and when (each version is stored with a hash of its exact text). For each item used, tome writes a public receipt (see &quot;What becomes public&quot;).</p>
            <p><b>Withdraw at any time</b> on the Data page. Withdrawing stops all future use of your data, turns off training on your chats, and adds a public &quot;withdrawn&quot; event to each of your receipts. Receipts are marked, never erased. Models already fitted with your data before you withdrew are not recomputed.</p>
            <p>The full &quot;Teach tome&quot; terms and notice are shown on the Data page with their own version, and can be read by anyone at the address each receipt names.</p>
          </section>

          <section id="share">
            <h2>Who receives data</h2>
            <p>We share data only with the services needed to do what you ask. Each receives only what its part requires.</p>
            <ul>
              <li><b>OpenRouter</b> and the model providers behind it: your chat messages, the files you attach, the page content you allowed the extension to read, and the context tome adds (for example market data or your positions) are sent to Anthropic&apos;s Claude to answer you. Idea text is also sent to the judge models that score ideas: Anthropic Claude, Google Gemini and DeepSeek, through OpenRouter. The current models are listed in tome&apos;s model version file and may change. Text embeddings are computed on our own server.</li>
              <li><b>Privy</b> handles sign-in, under its own privacy policy.</li>
              <li><b>Hyperliquid:</b> the signed orders you approve, and public account reads for the addresses you trade with or link to the coach.</li>
              <li><b>Solana RPC providers:</b> signed transactions you approve and public account reads. Devnet uses the RPC set in the server&apos;s configuration; mainnet uses the RPC provider set there too.</li>
              <li><b>Jupiter:</b> for Solana mainnet swaps, the tokens, amount and your public address, to quote and build the swap.</li>
              <li><b>EVM RPC endpoints</b> and Uniswap contracts: for EVM swaps, the signed transactions you approve and public reads. Endpoints are set per network in config <code>evm.&lt;network&gt;.rpc</code>.</li>
              <li><b>Circle:</b> if you move USDC to Hyperliquid from Arbitrum, Base or Ethereum, the transfer goes through Circle&apos;s contracts, which see the amount and your public address. Your device also asks Circle for its current fee.</li>
              <li><b>Apify,</b> when X posts are used as a strategy signal and the operator has it switched on: the search query only, never your account.</li>
              <li><b>Telegram,</b> only if you connect it: the text of the notifications you asked for (for example a trade waiting for approval).</li>
              <li><b>Public receipts:</b> Solana devnet memos, and the DATA Foundation&apos;s Trace registry once tome has access. Both receive metadata only (next section).</li>
              <li><b>Market data sources</b> such as news feeds, Polymarket and the fear and greed index receive tome&apos;s requests for public data, never your account data.</li>
              <li><b>Hosting:</b> our servers are rented from BitLaunch and run in the United States.</li>
            </ul>
            <p>We may also disclose data when the law requires it, to protect users or the service, or as part of a merger or sale of the service, in which case this policy continues to apply.</p>
            <p>Your data is processed in the United States, and some of these services run in other countries.</p>
          </section>

          <section id="public">
            <h2>What becomes public</h2>
            <ul>
              <li><b>Receipts</b> (only with Teach tome consent): a fingerprint (hash) of the item, its type and size, a pseudonymous id that stands for you, the terms versions you accepted, and timestamps. The pseudonymous id is made from your account with a secret only tome&apos;s server holds, so it cannot be turned back into your account. Receipts never hold content, amounts, markets, addresses or names. They are anchored on public networks (Solana devnet today) where they cannot be removed, which is why they hold nothing private. Anyone can check a receipt on the Verify page.</li>
              <li><b>Leaderboard:</b> your username, your points, your share and any payout are shown on the public leaderboard. Your X handle is shown next to them only if you connected X and chose to make it public.</li><li><b>Ideas you publish</b> are visible to other tome users, and their agents may cite them. Ideas you keep private are not.</li>
              <li><b>Blockchain activity:</b> trades you sign are public on their network by nature, tied to your address.</li>
            </ul>
          </section>

          <section id="limited-use">
            <h2>Chrome Web Store Limited Use</h2>
            <p className="lg-quote">The use of information received from Google APIs will adhere to the Chrome Web Store User Data Policy, including the Limited Use requirements.</p>
            <p>For the extension this means: we use the data it collects only to provide and improve tome&apos;s features that you use; we do not transfer it to others except as needed for those features (the services listed above), to comply with the law, for security, or as part of a merger or sale; we do not use or transfer it for advertising, to determine credit-worthiness, or for lending; and people at tome do not read it unless you ask us to, it is needed for security or to comply with the law, or it has been aggregated and anonymized for internal operations.</p>
          </section>

          <section id="keep">
            <h2>Retention and deletion</h2>
            <p>We keep your data while your account exists. There is no automatic expiry today. Database backups are made by the operator and kept for 60 days.</p>
            <p>What you can remove yourself today:</p>
            <ul>
              <li>Access keys and connected browsers: revoke on the Keys page.</li>
              <li>Trading keys: remove from the registry on the Keys page (the key itself stays in your device vault until you delete it there).</li>
              <li>Coach data: linked addresses can be unlinked, and the coach&apos;s delete action removes its flags, events, sessions, round trips, proofs, profiles and research log.</li>
              <li>Agents: delete on the Agents page.</li>
              <li>Teach tome: withdraw on the Data page (receipts stay public, marked withdrawn).</li>
              <li>Extension data: sign out, remove allowed sites, or uninstall the extension.</li>
            </ul>
            <p><b>Deleting your whole account</b> (including chats, ideas, strategies and trade history) is by request: ask through <a href="https://github.com/plsdontcallmyfone/tome/issues">tome&apos;s support page</a>, and we will delete it within 14 days of confirming the account is yours. That page is public, so give only your username there, never an email address, an access key or a private key. Public receipts and anything recorded on a blockchain cannot be erased; receipts are marked withdrawn instead. We may keep records we are legally required to keep.</p>
          </section>

          <section id="rights">
            <h2>Your choices and rights</h2>
            <p>Depending on where you live, you may have the right to access, correct, export or delete your data, to object to or restrict its use, and to withdraw consent. Contact us through <a href="https://github.com/plsdontcallmyfone/tome/issues">tome&apos;s support page</a>. You may also complain to your data protection authority.</p>
          </section>

          <section id="security">
            <h2>Security</h2>
            <p>Private keys never reach our server. Access tokens are stored only as hashes. The website sends a strict Content Security Policy. No system is perfectly secure; if a breach affects you, we will tell you as the law requires.</p>
          </section>

          <section id="changes">
            <h2>Changes and contact</h2>
            <p>Each version of this policy has a version name and date. If we change how your data is used, we will tell you in the app before the change applies. A change to the Teach tome terms asks you again; nothing carries over to a new version without your say.</p>
            <p>Contact: <a href="https://github.com/plsdontcallmyfone/tome/issues">tome&apos;s support page</a>.</p>
          </section>
        </article>

        <div className="lg-foot"><a href="/terms">Terms of service</a><a href="/verify">Verify a receipt</a><a href="/chat">Open tome</a></div>
      </main>
    </div>
  );
}
