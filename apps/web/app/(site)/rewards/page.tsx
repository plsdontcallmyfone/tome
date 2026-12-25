import type { Metadata } from "next";
import { APP_URL } from "@lander/components/tome/home-content";
import { Block, Facts, Steps, SubPage } from "@lander/components/tome/subpage";

export const metadata: Metadata = {
  title: "tome rewards",
  description: "Earn rewards for the trading data you choose to share with tome. Opt in on purpose, get a receipt for every contribution.",
};

export default function RewardsPage() {
  return (
    <SubPage
      title="Get paid for how you trade."
      lede="Trading is moving to AI agents, and agents learn from data. The data that matters most is the reasoning around a trade, and it only exists where you and tome work together. If you choose to share it, you earn for it."
      note={<span>The program is being set up. Rates are announced before anything is paid, and nothing is shared until you opt in.</span>}
    >
      <Block id="why" title="Why this data is valuable">
        <p>
          Prices, order books, fills and wallet histories are public. Every lab and every fund can download them, so
          nobody gets an edge from them.
        </p>
        <p>
          What nobody has is the other half: what you were looking at when the idea came, what you asked for in your
          own words, the plan you were shown, whether you approved it or turned it down, and how it turned out,
          including the trades you passed on. That is what an agent needs to learn judgement rather than price
          patterns, and it cannot be scraped.
        </p>
        <p>
          We think it is some of the most valuable data going into 2027. Our view is that the people who produce it
          should be paid for it.
        </p>
      </Block>

      <Block id="how" title="How it works">
        <Steps
          items={[
            { title: "Opt in, once, on purpose", body: "Turn on Teach tome on the Data page. There are no pre-ticked boxes, and turning it off stops all future use at once." },
            { title: "Trade as you normally would", body: "Ideas, decisions and outcomes from your chats count as contributions. The extension captures the full loop, so it counts most." },
            { title: "Get a receipt for each one", body: "Every contribution gets a public receipt: a fingerprint that proves it was counted, with no content, amounts, markets, addresses or names in it." },
            { title: "Rewards are stamped on the receipt", body: "When a reward is credited, the receipt records it, so you can prove what was counted and when it was paid." },
          ]}
        />
      </Block>

      <Block id="trust" title="Why you can trust it">
        <Facts
          items={[
            { title: "Your choice", body: "Nothing is used before you opt in, and you can withdraw at any time." },
            { title: "Public receipts", body: "Anyone can check a receipt on the Verify page. Receipts can only be added to, never changed." },
            { title: "Versioned consent", body: "Each receipt names the version of the data terms you accepted." },
            { title: "Nothing that moves money", body: "Your keys stay on your device and tome still asks before every trade. The program adds no new permissions." },
          ]}
        />
      </Block>

      <Block title="Start">
        <p>
          Create an account in the <a href={APP_URL}>web app</a>, add the <a href="/extension">extension</a>, and turn
          on Teach tome on the Data page when you are ready.
        </p>
      </Block>
    </SubPage>
  );
}
