import type { Metadata } from "next";
import { Header } from "@lander/components/tome/Header";
import { Footer } from "@lander/components/tome/sections";
import "@lander/components/tome/base.css";
import "@lander/components/tome/tome.css";
import "@lander/components/tome/subpage.css";
import { leaderboard } from "../incentives/program";
import { LeaderboardPageBody } from "./board";

export const metadata: Metadata = {
  title: "tome leaderboard",
  description: "tome's rewards leaderboard: points this week and all time, and what has been paid.",
};

// The leaderboard: a dark podium hero for the top three, then everyone else in a table.
export default async function LeaderboardPage({ searchParams }: { searchParams: Promise<{ [key: string]: string | string[] | undefined }> }) {
  const scope = (await searchParams).week === "all" ? "all" : "current";
  const board = await leaderboard(scope);
  return (
    <div className="sp-root tm-sub">
      <Header />
      <main className="tm-lbpage">
        <LeaderboardPageBody board={board} scope={scope} />
      </main>
      <Footer />
    </div>
  );
}
