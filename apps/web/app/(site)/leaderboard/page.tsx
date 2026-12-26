import type { Metadata } from "next";
import { Header } from "@lander/components/tome/Header";
import { Footer } from "@lander/components/tome/sections";
import "@lander/components/tome/base.css";
import "@lander/components/tome/tome.css";
import "@lander/components/tome/subpage.css";
import { leaderboard } from "../incentives/program";
import { LeaderboardTable } from "../incentives/leaderboard";

export const metadata: Metadata = {
  title: "tome leaderboard",
  description: "tome's rewards leaderboard: points this week and all time, and what has been paid.",
};

// Just the board, centred on the page.
export default async function LeaderboardPage({ searchParams }: { searchParams: Promise<{ [key: string]: string | string[] | undefined }> }) {
  const scope = (await searchParams).week === "all" ? "all" : "current";
  const board = await leaderboard(scope);
  return (
    <div className="sp-root tm-sub">
      <Header />
      <main className="tm-lbpage" id="leaderboard">
        <LeaderboardTable board={board} scope={scope} base="/leaderboard" />
      </main>
      <Footer />
    </div>
  );
}
