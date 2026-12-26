import type { Metadata } from "next";
import { Block, Facts, SubPage } from "@lander/components/tome/subpage";

export const metadata: Metadata = {
  title: "tome security",
  description: "Your keys stay on your device. tome's server never receives a private key, and every trade waits for your approval.",
};

export default function SecurityPage() {
  return (
    <SubPage
      title="Your keys never leave your device."
      lede="tome prepares trades. Your device signs them. Our server never receives a private key, so it cannot move your money, and a breach of our server exposes no keys."
    >
      <Block id="vault" title="The vault">
        <p>
          Keys live in a password-locked vault in the extension or in your browser. They are encrypted with
          AES-256-GCM under a key made from your password with PBKDF2-SHA256 at 600,000 rounds, the same family of
          scheme MetaMask and Phantom use.
        </p>
        <p>
          An unlocked key exists only in memory. It is wiped when you lock the vault, after the idle time you choose,
          and when the panel or tab closes. Only public details, such as an address and a label, are ever sent to
          tome.
        </p>
        <p>
          Your recovery phrase is shown once when you sign up. If you lose the phrase and your vault password, we
          cannot recover your keys or your funds, and the app says so before you start.
        </p>
      </Block>

      <Block id="signing" title="How a trade is signed">
        <Facts
          items={[
            { title: "1. tome prepares", body: "The server re-checks your limits and the price, then builds the exact order." },
            { title: "2. You read it", body: "Your device shows what it is about to sign in plain words: market, size, fee and cash after." },
            { title: "3. Your device signs", body: "The vault signs on your device when you press Approve." },
            { title: "4. The server checks and relays", body: "It confirms your registered key signed exactly what was prepared, then sends it. A stale or altered order is refused." },
          ]}
        />
      </Block>

      <Block id="limits" title="Limits that hold">
        <ul>
          <li><strong>Asks every time.</strong> Strategies and agents propose trades. Each one waits for you, and unanswered requests expire.</li>
          <li><strong>Exits on the exchange.</strong> On Hyperliquid, the stop and target from an approved trade rest on the exchange, so they fire with your computer off.</li>
          <li><strong>Stop everything.</strong> One button stops your strategies and agents and cancels waiting requests at once.</li>
          <li><strong>Real money, only when you approve.</strong> Every trade runs on mainnet (Hyperliquid, Solana, Arbitrum, Base and Ethereum), only when you approve each one and your device signs it. You can set your own limits on top.</li>
          <li><strong>Withdrawals stay on your device.</strong> You withdraw to an address you type; your device signs it and sends it straight to the network. tome&apos;s server never sees it and can never move your funds.</li>
        </ul>
      </Block>

      <Block title="Extension or web">
        <p>
          <strong>The extension</strong> runs in its own isolated origin. A web page cannot read its storage, and it
          loads no third-party scripts. This is the safer place for keys.
        </p>
        <p>
          <strong>The web app</strong> needs no install. It sets a strict content security policy with a fresh nonce
          on every page, but a website&apos;s storage can be reached by any script that runs on it, so the exposure is
          larger.
        </p>
        <p>
          Either way, malware on your computer or a page that tricks you into typing your password can defeat a
          vault. Use a strong password, and only type it into tome.
        </p>
      </Block>

      <Block id="data" title="Your data">
        <p>
          Chats and account data travel over encrypted connections. Data shared for <a href="/incentives">Rewards</a> is
          shared only after you opt in, and its public receipts carry no content. The details are in the <a href="/privacy-policy">privacy policy</a>.
        </p>
      </Block>
    </SubPage>
  );
}
