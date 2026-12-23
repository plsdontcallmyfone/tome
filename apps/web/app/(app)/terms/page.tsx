"use client";
// Terms of service (DRAFT, not yet approved by the owner). Public, no sign-in: "/terms" is in PUBLIC in
// components/shell.tsx. Statements trace to the code and repo docs as of 2026-12-01 (CLAUDE.md Rules, Venues,
// Trade requests, Trading keys, Backend > Royalties). Admin-editable values are named by their config key,
// never copied. Text marked "owner to fill" is a placeholder for the owner.
import { Logo } from "@tome/ui-chat";
import "../data.css";
import "../legal.css";


const VERSION = "draft-1";
const DATED = "1 December 2026";

const Fill = ({ children }: { children: React.ReactNode }) => <span className="lg-fill">[owner to fill: {children}]</span>;

const SECTIONS: [string, string][] = [
  ["agree", "Agreeing to these terms"],
  ["what", "What tome is"],
  ["networks", "Testnets, practice and real money"],
  ["signing", "You approve and sign every trade"],
  ["advice", "Not financial advice"],
  ["custody", "No custody"],
  ["agents", "Your agents"],
  ["ideas", "Ideas and royalties"],
  ["fees", "Fees"],
  ["use", "Acceptable use"],
  ["content", "Your content"],
  ["availability", "Availability and changes"],
  ["liability", "Disclaimers and liability"],
  ["end", "Ending your use"],
  ["law", "Governing law"],
  ["contact", "Contact"],
];

export default function TermsPage() {
  return (
    <div className="vf">
      <header className="vf-bar">
        <a className="logo" href="/" aria-label="tome"><Logo /></a>
        <span>Terms</span>
        <a className="btn small" href="/chat">Open tome</a>
      </header>
      <main className="vf-main">
        <h1 className="h1">Terms of service</h1>
        <p className="sub">The rules for using tome, its website and its browser extension.</p>
        <div className="lg-meta"><span>Version <b>{VERSION}</b></span><span>Dated <b>{DATED}</b></span><span>Effective <Fill>effective date</Fill></span></div>
        <div className="lg-draft" role="note"><i aria-hidden /><span><b>Draft, not yet approved.</b> These terms are waiting for the owner&apos;s approval and may change before they take effect. Bracketed items are still to be filled in.</span></div>

        <nav className="card lg-toc" aria-label="Contents">
          <ol>{SECTIONS.map(([id, t]) => <li key={id}><a href={`#${id}`}>{t}</a></li>)}</ol>
        </nav>

        <article className="card lg-doc">
          <section id="agree">
            <h2>Agreeing to these terms</h2>
            <p>These terms are an agreement between you and <Fill>legal entity name</Fill> (&quot;tome&quot;, &quot;we&quot;, &quot;us&quot;). By signing in to tome or using its extension you accept them and the <a href="/privacy">privacy policy</a>. If you do not accept them, do not use tome. You must be at least <Fill>minimum age</Fill> and allowed to use services like this where you live.</p>
            <p>The &quot;Teach tome&quot; data terms on the Data page are separate and optional; they apply only if you accept them there.</p>
          </section>

          <section id="what">
            <h2>What tome is</h2>
            <p>tome is a chat for trade ideas. You say what you think will happen; tome can turn it into a strategy (a signal, a trigger and an action), run it, and propose trades. You can also create your own agents that propose trades for you. tome is software. It is not a broker, exchange, wallet, bank or adviser.</p>
          </section>

          <section id="networks">
            <h2>Testnets, practice and real money</h2>
            <p>By default tome runs in <b>practice</b> (simulated fills, no money moves) and on <b>test networks</b> (Hyperliquid testnet, Solana devnet, Sepolia, Base Sepolia), where tokens have no value.</p>
            <p>A real-money venue works only where the operator has switched it on, and then only within caps checked when the trade is requested and again when it is prepared:</p>
            <ul>
              <li>Solana mainnet spot through Jupiter: switch <code>sol.mainnet_enabled</code>, caps <code>sol.mainnet_max_trade_usd</code> and <code>sol.mainnet_max_daily_usd</code>.</li>
              <li>Hyperliquid mainnet: switch <code>hl.mainnet_enabled</code>, caps <code>hl.mainnet_max_trade_usd</code> and <code>hl.mainnet_max_daily_usd</code>.</li>
              <li>EVM mainnet networks listed in <code>evm.mainnet_networks</code>: switch <code>evm.mainnet_enabled</code>, caps <code>evm.mainnet_max_trade_usd</code> and <code>evm.mainnet_max_daily_usd</code>.</li>
            </ul>
            <p>The current caps are shown in the app. We may switch any venue off, or change its caps, at any time. Every other mainnet is refused.</p>
          </section>

          <section id="signing">
            <h2>You approve and sign every trade</h2>
            <p>tome asks before every trade. It prepares the exact order and shows it to you; nothing is placed until you approve. A live trade is then signed by a key in the password-locked vault on your own device, and our server checks that your key signed exactly what was prepared before relaying it. Requests you do not answer expire.</p>
            <p>You are responsible for every trade you approve and sign, for the keys you use, and for keeping your device and vault password safe. Stops and targets that rest on an exchange may fire without tome; others need your device to sign a close, so a position can stay open while your device is off. Prices can move between a quote and a fill, within the limits shown on the trade.</p>
          </section>

          <section id="advice">
            <h2>Not financial advice</h2>
            <p>Nothing tome says or shows, including chats, ideas, scores, coach notes and agent theses, is financial, investment, legal or tax advice, or a recommendation to trade. Model output can be wrong. Trading is risky and you can lose everything you trade with. Decide for yourself, and only trade money you can afford to lose.</p>
          </section>

          <section id="custody">
            <h2>No custody</h2>
            <p>tome never holds your funds or your private keys. Our server never receives a private key, holds no key that can move your money, and has no transfer or withdraw function. If you lose your vault password or your device, we cannot recover your keys or your funds.</p>
          </section>

          <section id="agents">
            <h2>Your agents</h2>
            <p>An agent belongs to you and trades only your own money, from your own keys, within the limits you set. tome runs no agents of its own that trade with users&apos; money. An agent proposes; fixed checks gate it; you approve, and your device signs live trades. You can stop an agent at any time.</p>
          </section>

          <section id="ideas">
            <h2>Ideas and royalties</h2>
            <p>This part describes how ideas and royalties work today. It is a draft and may change.</p>
            <ul>
              <li>Ideas come from chats you allow tome to learn from, or that you save. You choose whether an idea is public or private. Public ideas can be seen by other users and cited by their strategies and agents.</li>
              <li>When a position that cites your public idea closes in profit, a share of that profit is owed to you as a royalty. The rate is set by config (<code>royalty.default_bps</code>, up to <code>royalty.max_bps</code>), and part of it passes up to the ideas yours built on (<code>royalty.lineage_lambda</code>). Self-citation earns nothing.</li>
              <li>On Solana, royalties are settled on chain by tome&apos;s attestor. On Hyperliquid, the trader pays a royalty bill by signing a payment on their device. Paying authors out from escrow is not built yet. The Royalties page shows what is earned, owed and claimable.</li>
              <li>Royalties are not wages, interest or an investment return, and may be zero.</li>
            </ul>
          </section>

          <section id="fees">
            <h2>Fees</h2>
            <p>Using tome on test networks and in practice is free. Where tome charges a fee on a live trade, its rate is set in tome&apos;s configuration (keys starting with <code>fees.</code>) and can change. For example, a Hyperliquid order carries tome&apos;s builder fee only if you have already approved that fee on Hyperliquid. Network and venue fees are charged by those networks and venues, not by tome. <Fill>how fees are shown to users before they approve</Fill></p>
          </section>

          <section id="use">
            <h2>Acceptable use</h2>
            <p>Do not use tome to break the law or anyone&apos;s rights, to manipulate markets, to get around limits or caps, to access another person&apos;s account or keys, to attack or overload the service, to inject instructions into ideas or pages meant to steer other users&apos; agents, or to resell tome without our permission. Point the extension only at sites you are allowed to use, and follow those sites&apos; own terms.</p>
          </section>

          <section id="content">
            <h2>Your content</h2>
            <p>You keep the rights to what you write. You give us the permission needed to store, process and show it to run tome for you, including showing your public ideas to other users. Using your data to improve tome&apos;s models needs your separate &quot;Teach tome&quot; consent, which you can withdraw on the Data page.</p>
          </section>

          <section id="availability">
            <h2>Availability and changes</h2>
            <p>tome is provided as is and as available. It runs on test networks and is changing quickly. It may be slow, wrong, interrupted or discontinued, and third parties it depends on (model providers, exchanges, networks, sign-in) can fail. We may change or remove features. We will tell you in the app before material changes to these terms apply; using tome afterwards means you accept them.</p>
          </section>

          <section id="liability">
            <h2>Disclaimers and liability</h2>
            <p>To the extent the law allows, we give no warranties, express or implied, including about fitness for a purpose, accuracy of model output, or that a trade will be placed, filled or closed at any price.</p>
            <p>To the extent the law allows, we are not liable for trading losses, lost profits, missed trades, or indirect or consequential losses, and our total liability to you is limited to <Fill>liability cap</Fill>. Nothing here limits liability that cannot be limited by law.</p>
            <p>You agree to cover our reasonable losses from your breach of these terms or your misuse of tome. <Fill>confirm indemnity clause</Fill></p>
          </section>

          <section id="end">
            <h2>Ending your use</h2>
            <p>You can stop using tome at any time and ask us to delete your account (see the <a href="/privacy#keep">privacy policy</a>). We may suspend or end your access if you break these terms or to protect the service or other users. Positions on exchanges and keys in your vault are yours and are not affected.</p>
          </section>

          <section id="law">
            <h2>Governing law</h2>
            <p>These terms are governed by the laws of <Fill>governing law</Fill>. Disputes go to <Fill>courts or arbitration venue</Fill>. <Fill>consumer law carve-outs, if any</Fill></p>
          </section>

          <section id="contact">
            <h2>Contact</h2>
            <p><Fill>contact email</Fill>, <Fill>legal entity name and address</Fill>.</p>
          </section>
        </article>

        <div className="lg-foot"><a href="/privacy">Privacy policy</a><a href="/verify">Verify a receipt</a><a href="/chat">Open tome</a></div>
      </main>
    </div>
  );
}
