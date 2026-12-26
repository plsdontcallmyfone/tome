import type { Metadata } from "next";
import { Header } from "@lander/components/tome/Header";
import { Footer } from "@lander/components/tome/sections";
import "@lander/components/tome/base.css";
import "@lander/components/tome/tome.css";
import "@lander/components/tome/subpage.css";
import { leaderboard, programState } from "../incentives/program";
import { LeaderboardPageBody } from "./board";

export const metadata: Metadata = {
  title: "tome leaderboard",
  description: "tome's rewards leaderboard: points this week and all time, and what has been paid.",
};

// The leaderboard: centred title, the week in numbers, the wide board, how points work.
export default async function LeaderboardPage({ searchParams }: { searchParams: Promise<{ [key: string]: string | string[] | undefined }> }) {
  const scope = (await searchParams).week === "all" ? "all" : "current";
  const [board, state] = await Promise.all([leaderboard(scope), programState()]);
  return (
    <div className="sp-root tm-sub">
      <Header />
      <main className="tm-lbpage">
        <LeaderboardPageBody board={board} state={state} scope={scope} />
      </main>
      <Footer />
    </div>
  );
}
