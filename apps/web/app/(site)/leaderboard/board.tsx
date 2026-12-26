// The leaderboard page: a full-width dark hero with the top three on a podium, then a light table for everyone
// else. Every figure comes from GET /api/incentives/leaderboard. A podium spot nobody has earned yet (no points)
// is shown as open, never filled with someone tied at zero.
import { Avatar, XMark } from "../incentives/leaderboard";
import type { Leaderboard, LeaderRow } from "../incentives/program";
import { DarkHeader } from "./tone";

const pts = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const usd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 });
const pct = (n: number) => `${(n * 100).toLocaleString("en-US", { maximumFractionDigits: n > 0 && n < 0.01 ? 2 : 1 })}%`;
const PODIUM = ["#8fe39a", "#9aa6f2", "#f2e26b"]; // 1st, 2nd, 3rd

export function LeaderboardPageBody({ board, scope }: { board: Leaderboard | null; scope: "current" | "all" }) {
  const rows = board?.rows ?? [];
  const total = board?.totalPoints ?? 0;
  const top = rows.filter((r) => r.points > 0).slice(0, 3);
  const rest = rows.slice(top.length);
  return (
    <>
      <section className="tm-lbh" id="leaderboard">
        <DarkHeader />
        <div className="tm-lbh__top">
          <h1 className="tm-lbh__title">Leaderboard</h1>
          <div className="tm-lbh__tabs" role="tablist" aria-label="Period">
            <a role="tab" aria-selected={scope === "current"} href="/leaderboard">This week</a>
            <a role="tab" aria-selected={scope === "all"} href="/leaderboard?week=all">All time</a>
          </div>
        </div>
        <div className="tm-lbh__stage">
          {[1, 0, 2].map((i) => <Spot key={i} place={i + 1} r={top[i]} />)}
        </div>
      </section>

      <section className="tm-lbt">
        {!board ? (
          <p className="tm-lbt__empty">The leaderboard is not available right now. Try again in a moment.</p>
        ) : (
          <>
            <div className="tm-lbt__tr tm-lbt__th">
              <span>#</span><span>Trader</span><span className="r">Points</span><span className="r">Share</span><span className="r">Payout</span>
            </div>
            {rest.map((r) => (
              <div key={r.username} className={r.you ? "tm-lbt__tr is-you" : "tm-lbt__tr"}>
                <span className="tm-lbt__rank">{r.points > 0 ? r.rank : "\u00a0"}</span>
                <span className="tm-lbt__who">
                  <Avatar name={r.username} />
                  <b>@{r.username}</b>
                  {r.x ? <a href={`https://x.com/${r.x}`} target="_blank" rel="noopener noreferrer nofollow"><XMark /> {r.x}</a> : null}
                  {r.you ? <em>You</em> : null}
                </span>
                <span className="r">{pts(r.points)}</span>
                <span className="r soft">{total > 0 ? pct(r.points / total) : "0%"}</span>
                <span className="r soft">{usd(r.payoutUsd)}</span>
              </div>
            ))}
            <p className="tm-lbt__foot">
              {board.people.toLocaleString("en-US")} {board.people === 1 ? "person" : "people"}, {usd(board.paidUsd)} paid. <a href="/incentives">How points work</a>
            </p>
          </>
        )}
      </section>
    </>
  );
}

function Spot({ place, r }: { place: number; r: LeaderRow | undefined }) {
  const c = PODIUM[place - 1]!;
  return (
    <div className="tm-lbh__spot" data-place={place} data-open={r ? undefined : ""} style={{ "--c": c } as React.CSSProperties}>
      <span className="tm-lbh__cone" aria-hidden />
      {r ? <Avatar name={r.username} c={c} /> : <span className="tm-lbh__empty" aria-hidden />}
      <span className="tm-lbh__name">
        {r ? `@${r.username}` : "Open spot"}
        {r?.x ? (
          <a href={`https://x.com/${r.x}`} target="_blank" rel="noopener noreferrer nofollow" aria-label={`@${r.x} on X`}><XMark /></a>
        ) : null}
      </span>
      <span className="tm-lbh__pts">{r ? `${pts(r.points)} points` : "Earn points to take it"}</span>
      <span className="tm-lbh__place">{place}</span>
    </div>
  );
}
