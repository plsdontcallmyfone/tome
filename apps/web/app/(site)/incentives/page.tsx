import type { Metadata } from "next";
import { APP_URL, EXTENSION_URL } from "@lander/components/tome/home-content";
import { Block, Facts, Steps, SubPage } from "@lander/components/tome/subpage";
import { KIND_NAMES, leaderboard, programState, weekLabel, type ProgramState } from "./program";
import { LeaderboardTable } from "./leaderboard";

export const metadata: Metadata = {
  title: "tome incentives",
  description:
    "Install the tome companion, opt in, and trade as you normally would. Every contribution gets a public receipt, and a weekly pool is split by each person's share.",
};

export default async function IncentivesPage({ searchParams }: { searchParams: Promise<{ [key: string]: string | string[] | undefined }> }) {
  const scope = (await searchParams).week === "all" ? "all" : "current";
  const [state, board] = await Promise.all([programState(), leaderboard(scope)]);
  return (
    <SubPage
      title="Trade as usual. Get paid for it."
      lede="Install the tome companion, turn on Teach tome, and trade the way you already do. The companion counts what it learns from you, gives every contribution a public receipt, and each week a reward pool is split by your share."
      note={
        <span>
          Nothing is collected until you opt in, and only on sites you allowed. Read why this data matters in{" "}
          <a href="/incentives/live-trading-data" className="underline underline-offset-4">Live trading data</a>.
        </span>
      }
    >
      <Block id="state" title="This week">
        <ProgramPanel state={state} />
      </Block>

      <Block id="leaderboard" title="Leaderboard">
        <LeaderboardTable board={board} scope={scope} base="/incentives" limit={10} />
        <p className="tm-lb__note">
          Points are your counted receipts, each weighted by its kind. Payouts are what has actually been paid, and no pool
          has been paid yet. Show your X handle here from Settings in the app.
        </p>
      </Block>

      <Block id="how" title="How it works">
        <Steps
          items={[
            {
              title: "Install the companion",
              body: (
                <>
                  Add <a href="/extension" className="underline underline-offset-4">tome for Chrome</a>
                  {EXTENSION_URL ? "" : " (coming to the Chrome Web Store)"} and connect it to your account from the{" "}
                  <a href={APP_URL} className="underline underline-offset-4">web app</a>.
                </>
              ),
            },
            {
              title: "Opt in, once, on purpose",
              body: "Turn on Teach tome on the Data page. There are no pre-ticked boxes. Until you do, the companion collects nothing.",
            },
            {
              title: "Allow the sites you trade on",
              body: "tome asks before it can see a site, and Chrome asks too. The companion only ever collects on sites you said yes to.",
            },
            {
              title: "Trade as you normally would",
              body: "Chart, research, place your orders. The side panel says plainly when it is collecting, with a Pause button right there.",
            },
            {
              title: "Every contribution gets a receipt",
              body: "Each batch, idea, trade and decision gets a public receipt: a fingerprint that proves it was counted, with no content, sites, pairs or amounts in it.",
            },
            {
              title: "The weekly pool is split by share",
              body: "Your share is your counted receipts this week, each weighted by its kind, over everyone's. When a reward is credited, the receipt records it.",
            },
          ]}
        />
      </Block>

      <Block id="collected" title="Exactly what is collected">
        <p>
          On a site you allowed, while Teach tome is on and you have not paused it, the companion keeps two things and
          sends them to tome in small batches while you trade:
        </p>
        <ul>
          <li>
            <strong>Cursor movement.</strong> Where the pointer is, as a share of the window (not pixels), sampled at a
            steady pace rather than recorded continuously, and what kind of thing it rests on: a price, a chart, an order form, a button, a link
            or text. The kind is decided on your computer; the text under the pointer is never sent.
          </li>
          <li>
            <strong>Page research.</strong> The site, the page path (never the part after a question mark), the page
            title, the trading pairs and tickers written on the page (like BTC/USDC or $SOL), and how long the page was
            in front of you.
          </li>
        </ul>
        <p>
          Addresses, long ids and email addresses are taken out of paths and titles before anything leaves your
          browser. It also counts the ideas, trade fingerprints and decisions Teach tome already covers.
        </p>
      </Block>

      <Block id="never" title="What is never collected">
        <Facts
          items={[
            { title: "Nothing you type", body: "No keystrokes, and never the value of a field, an order size or a search box." },
            { title: "No private fields", body: "Password and hidden fields are never read, not even to classify them." },
            { title: "No page text", body: "The page is matched for trading pairs on your computer. Only the matches leave it." },
            { title: "No cookies or storage", body: "Nothing from your sign-ins, cookies or the site's own storage." },
            { title: "No sites you did not allow", body: "tome cannot even run on them. The server also refuses a batch from a site not on your list." },
            { title: "No keys", body: "Your keys stay in your device vault. The server refuses anything that looks like one." },
          ]}
        />
      </Block>

      <Block id="pause" title="Pause or withdraw">
        <p>
          <strong>Pause</strong> is one click in the side panel, under the box you type in. It stops at once and stays
          paused until you press Resume. Closing the panel stops it too.
        </p>
        <p>
          <strong>Withdraw</strong> on the Data page turns Teach tome off. The server refuses every batch from that moment,
          the companion stops, and your receipts are marked withdrawn so they no longer count toward a share.
        </p>
        <p>
          <strong>Remove a site</strong> in the panel's Settings, and nothing from it is collected again.
        </p>
      </Block>

      <Block id="trust" title="Why you can trust it">
        <Facts
          items={[
            { title: "Your choice", body: "Nothing before you opt in, nothing on sites you did not allow, and you can withdraw at any time." },
            { title: "Public receipts", body: "Anyone can check a receipt on the Verify page. Receipts can be added to, never changed." },
            { title: "Versioned consent", body: "Each receipt names the version of the data terms you accepted." },
            { title: "Nothing that moves money", body: "tome still asks before every trade and your device still signs it. The program adds no new way to move funds." },
          ]}
        />
      </Block>

      <Block id="why" title="Why we pay for it">
        <p>
          Prices are public. What nobody has is the human side of a trade: what you looked at, how long you hesitated,
          what you nearly did. That is how a trading companion learns judgement, and it only exists where you and tome
          work together.
        </p>
        <p>
          We wrote down why we think it is the most valuable data going into 2027, and where it takes tome:{" "}
          <a href="/incentives/live-trading-data">Live trading data</a>.
        </p>
      </Block>
    </SubPage>
  );
}

function ProgramPanel({ state }: { state: ProgramState | null }) {
  if (!state) {
    return (
      <p>
        The program state is not available right now. The pool, the weights and this week&apos;s window are read live from
        tome&apos;s server; try again in a moment.
      </p>
    );
  }
  const kinds = Object.entries(state.weights).filter(([, w]) => w > 0);
  const equal = kinds.length > 0 && kinds.every(([, w]) => w === kinds[0]![1]);
  return (
    <div className="tm-state">
      <dl className="tm-state__row">
        <div className="tm-state__cell">
          <dt>Pool this week</dt>
          <dd className={state.pool ? "tm-state__big" : "tm-state__wait"}>
            {state.pool
              ? `${state.pool.amount.toLocaleString("en-US")}${state.pool.currency ? ` ${state.pool.currency}` : ""}`
              : "The first pool size is announced at launch."}
          </dd>
        </div>
        <div className="tm-state__cell">
          <dt>Week</dt>
          <dd className="tm-state__mid">{weekLabel(state.week).range}</dd>
          <span className="tm-state__sub">{weekLabel(state.week).starts}</span>
        </div>
        <div className="tm-state__cell">
          <dt>People counted</dt>
          <dd className="tm-state__big">{state.week.contributors.toLocaleString("en-US")}</dd>
        </div>
      </dl>
      <div className="tm-state__weights">
        <span className="tm-state__label">What counts</span>
        {kinds.length === 0 ? (
          <span>Nothing is weighted yet.</span>
        ) : equal ? (
          <span>{kinds.map(([k]) => KIND_NAMES[k] ?? k).join(", ")}, each receipt counting the same.</span>
        ) : (
          <ul>
            {kinds.map(([k, w]) => (
              <li key={k}>
                {KIND_NAMES[k] ?? k} <b>&times;{w}</b>
              </li>
            ))}
          </ul>
        )}
      </div>
      {!state.capture.enabled ? <p className="tm-state__note">Collection is paused for everyone right now.</p> : null}
    </div>
  );
}
