import type { Metadata } from "next";
import { APP_URL, EXTENSION_URL } from "@lander/components/tome/home-content";
import { Block, Facts, Steps, SubPage } from "@lander/components/tome/subpage";

export const metadata: Metadata = {
  title: "tome for Chrome",
  description: "tome in your browser's side panel: it reads the page you are on, turns it into a trade or a strategy, and asks before every order.",
};

export default function ExtensionPage() {
  return (
    <SubPage
      title="tome for Chrome."
      lede="The same tome as the web app, in your browser's side panel. It reads the page you are on, so a post, a chart or a token page becomes a trade or a strategy without copying anything across."
      note={
        EXTENSION_URL ? (
          <span>
            Get it on the <a href={EXTENSION_URL} className="underline underline-offset-4">Chrome Web Store</a>.
          </span>
        ) : (
          <span>
            Coming to the Chrome Web Store. Until then, everything here works in the <a href={APP_URL} className="underline underline-offset-4">web app</a>.
          </span>
        )
      }
    >
      <Block id="what" title="What it does">
        <Facts
          items={[
            { title: "Reads the page you ask about", body: "The address, title and visible text of the tab, and a screenshot when it helps. Nothing runs on a site until you allow tome there." },
            { title: "Explore", body: "Ask it to follow the links on a page and read them too, for a fuller picture before you decide." },
            { title: "Turns ideas into strategies", body: "Say what you think will happen. tome writes it as a signal, a trigger and an action you can read, edit and start." },
            { title: "Trades in dollars", body: "Hyperliquid perps, stock perps and prediction markets, plus Solana and EVM swaps, live from your own wallets or from one practice USDC balance." },
            { title: "Files and photos", body: "Paste a screenshot or drop in a PDF or a spreadsheet, and ask about it in the same chat." },
            { title: "Same account as the web", body: "Connect once from the web app. Chats, strategies and positions are the same in both places." },
          ]}
        />
      </Block>

      <Block title="You stay in charge">
        <p>
          <strong>tome asks before every trade.</strong> It shows the exact order, the fee and what your cash will be
          afterwards, and nothing is placed until you approve.
        </p>
        <p>
          <strong>It asks before it reads a site.</strong> The first time tome reads or acts on a site, you choose
          once, always or no. Chrome asks too. You can remove a site at any time.
        </p>
        <p>
          <strong>Your keys stay in the extension.</strong> Live trades are signed by a password-locked vault inside
          the extension. Our server never receives a private key. See <a href="/security">Security</a>.
        </p>
      </Block>

      <Block id="start" title="Getting started">
        <Steps
          items={[
            { title: "Create your account", body: <>Sign up in the <a href={APP_URL} className="underline underline-offset-4">web app</a> with a username and a recovery phrase. Your trading accounts are created on every venue at once.</> },
            { title: "Add the extension", body: "Install it from the Chrome Web Store and pin it, then open the side panel from the toolbar." },
            { title: "Connect", body: "Press Connect in the panel and approve it in the web app. The panel signs in to the same account." },
            { title: "Ask about the page", body: "Open a post or a chart and ask what you would trade. Practice USDC is there if you want to try it at real prices first." },
          ]}
        />
      </Block>

      <Block title="Rewards">
        <p>
          The extension sees the whole loop of a trade: the page, the ask, your decision and the result. If you turn on
          Teach tome, it also counts your cursor movement and page research on the sites you allowed, and you earn a
          share of a weekly reward pool. Read exactly what is collected on <a href="/incentives">Incentives</a>.
        </p>
      </Block>
    </SubPage>
  );
}
