import type { Metadata } from "next";
import { SubPage } from "@lander/components/tome/subpage";

export const metadata: Metadata = {
  title: "Live trading data | tome",
  description:
    "Why we believe live trading data is the most valuable data going into 2027, how it measures the human side of markets in real time, and where it takes tome.",
};

export default function LiveTradingDataPage() {
  return (
    <SubPage
      title="Live trading data."
      lede="Why we think the moments around a trade are the most valuable data going into 2027, and what we are building with it."
      note={
        <span>
          An essay from the tome team. It is our conviction, not a forecast. For how the program works, see{" "}
          <a href="/incentives" className="underline underline-offset-4">Incentives</a>.
        </span>
      }
    >
      <article className="tm-essay">
        <h2>Prices are the residue of a decision</h2>
        <p>
          Every price on every chart is the end of a story. Somebody looked at something, felt something, argued with
          themselves, and finally clicked. The market keeps the click. It throws away everything that came before it.
        </p>
        <p>
          That is a strange thing to throw away, because everything that came before the click is where the decision
          was actually made. Two people can buy the same coin, at the same second, at the same price, for opposite
          reasons. One is sure. The other is scared of missing out and half expects to sell by tonight. On the tape
          they are identical. In every way that matters for what happens next, they are not.
        </p>
        <p>
          Price data, order books, fills and wallet histories are all records of the click. They are public, they are
          downloadable, and every fund and every lab already has them. Nobody gets an edge from data everyone owns.
        </p>

        <h2>The part of the market nobody records</h2>
        <p>
          What nobody records is the trader in the moment. The pointer that drifts to the sell button and stays there.
          The chart that gets opened, closed and opened again. The small pair on a little-known chain that someone
          researches for twenty minutes, then walks away from. The order form filled in and never sent. The headline
          read twice.
        </p>
        <p>
          None of that is noise. It is fear, greed, conviction and hesitation, showing up as behaviour you can actually
          observe. A price tells you where people agreed. Live trading data tells you how they got there, and how
          close they came to doing something else.
        </p>
        <p>
          We think this is as close as anyone can get to measuring the psychology of a market while it is happening.
          Sentiment surveys ask people how they feel and get the answer they want to give. Social posts show what
          people are willing to say in public. Behaviour around a live trade is what people do with real money on the
          line, when nobody is watching them perform.
        </p>

        <h2>Why 2027</h2>
        <p>
          Trading is moving to AI. Over the next year more of it will be suggested, prepared or placed by agents, and
          those agents will be trained on whatever data their builders can get. If they all learn from the same public
          prices, they will tend to see the same things and make the same moves. A market full of agents that think
          alike is a market that rewards whoever understands the people who still disagree with them.
        </p>
        <p>
          That is why we believe the scarce input is shifting. Compute keeps getting cheaper, models keep getting
          better, and public market data is already a commodity. What stays scarce is a record of how real people
          reason under pressure, collected honestly, from the moment an idea forms to the moment it plays out. You
          cannot scrape it. It does not exist until someone chooses to share it.
        </p>
        <p>
          Markets are made of people reacting to people. An agent that has only ever seen prices has learned the
          shadow of that process. An agent that has seen the hesitation, the research and the second thoughts has a
          chance to learn the process itself.
        </p>

        <h2>Why it has to be consented, and paid for</h2>
        <p>
          Behaviour this personal can be gathered the wrong way. We do not want any part of that, and we do not think
          it would even work: data taken without consent is data people learn to hide from.
        </p>
        <p>
          So the tome companion collects nothing until you turn on Teach tome, and then only on sites you allowed it
          to see. It says in the side panel when it is collecting, and Pause is one click away. It never reads what
          you type, never touches a private field, and never sends the text of a page. Every contribution gets a
          public receipt that proves it was counted without revealing what it was, and the people who produce this
          data share in a weekly reward pool. If the data is as valuable as we believe, the people it comes from should
          be paid for it.
        </p>

        <h2>What it means for tome</h2>
        <p>
          <strong>First, a better companion.</strong> tome already reads the page you are on, turns an idea into a
          strategy and asks before every trade. With your consent and your history, it can learn how you in particular
          make decisions: which setups you trust, when you tend to chase, when your best calls were the ones you
          almost did not take. The goal is a companion that notices you hesitating and helps you think, not one that
          pushes you to trade.
        </p>
        <p>
          <strong>Then, a better researcher.</strong> tome can already follow the links on a page and read what is
          behind them. Live trading data shows which research actually leads to good decisions: which sources people
          return to, which paths end in a trade that worked, which ones end in a loss. That is the signal that turns a
          research tool into a research instinct.
        </p>
        <p>
          <strong>And in the end, an autonomous trader.</strong> Our ambition is for tome to become the best trading
          companion there is, and, through research, to grow toward a trader that can act on its own: one that has
          learned from a great many real people deciding under real pressure, and that researches the way the best of
          them do. That is a long road and we will walk it in the open. Today every trade still asks you first and is
          signed on your own device, and nothing in this program changes that. Any step toward more autonomy will be
          something you choose, with limits you set.
        </p>

        <h2>What we are not saying</h2>
        <p>
          We are not promising returns, and we are not claiming any of this is proven yet. We are making a bet that
          the human side of trading is the data that matters most from here, and that the right way to gather it is
          openly, with consent, with receipts, and with the people who create it sharing in what it is worth.
        </p>
        <p>
          If you trade anyway, you are already producing it. We would like to learn from you, and pay you for it.
        </p>

        <div className="tm-essay__end">
          Join by installing the companion and turning on Teach tome. Exactly what is collected, what never is, and how
          to pause or withdraw are on the <a href="/incentives">Incentives</a> page.
        </div>
      </article>
    </SubPage>
  );
}
