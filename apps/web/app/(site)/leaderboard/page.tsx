import type { Metadata } from "next";
import { Block, SubPage } from "@lander/components/tome/subpage";
import { leaderboard, programState } from "../incentives/program";
import { LeaderboardTable } from "../incentives/leaderboard";

export const metadata: Metadata = {
  title: "tome leaderboard",
  description: "Everyone counted in tome's rewards program, by username: points this week and all time, and what has been paid.",
};

export default async function LeaderboardPage({ searchParams }: { searchParams: Promise<{ [key: string]: string | string[] | undefined }> }) {
  const scope = (await searchParams).week === "all" ? "all" : "current";
  const [board, state] = await Promise.all([leaderboard(scope), programState()]);
  return (
    <SubPage
      title="Leaderboard"
      lede="Everyone counted in the rewards program, by username. Points are your counted receipts, each weighted by its kind. Payouts show what has actually been paid."
      note={
        <span>
          No pool has been paid yet, so every payout reads $0.00.{state?.pool ? "" : " The first pool size is announced at launch."} How points work is on the{" "}
          <a href="/incentives" className="underline underline-offset-4">Rewards</a> page.
        </span>
      }
    >
      <Block id="leaderboard" title={scope === "all" ? "All time" : "This week"}>
        <LeaderboardTable board={board} scope={scope} base="/leaderboard" />
        <p className="tm-lb__note">
          Your username is how you appear here; change it in Settings. Connect X in Settings and switch on &ldquo;Show my X on the leaderboard&rdquo; to put your handle next to it. Nothing else about you is shown.
        </p>
      </Block>
      <Block id="points" title="How points are counted">
        <p>
          Each receipt you earn while Teach tome is on counts as points: companion activity, ideas, trades, decisions and
          feedback, each multiplied by its weight. A week starts at the time the Rewards page shows, and this week&apos;s
          points decide your share of that week&apos;s pool.
        </p>
        <p>
          Withdraw your consent and your receipts stop counting, here and toward any share.
        </p>
      </Block>
    </SubPage>
  );
}
