// The rewards leaderboard as a table: rank, username (with the X handle only when its owner chose to show it),
// points and payout. Every figure comes from GET /api/incentives/leaderboard; payouts are the real paid sum,
// which is $0.00 for everyone until the first pool is paid. No rows are ever made up for an empty week.
import type { Leaderboard as Board } from "./program";

const pts = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const usd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 });

export function LeaderboardTable({ board, scope, base, limit }: { board: Board | null; scope: "current" | "all"; base: string; limit?: number }) {
  const rows = board ? (limit ? board.rows.slice(0, limit) : board.rows) : [];
  return (
    <div className="tm-lb">
      <div className="tm-lb__bar">
        <div className="tm-lb__tabs" role="tablist" aria-label="Period">
          <a role="tab" aria-selected={scope === "current"} href={`${base}#leaderboard`} className={scope === "current" ? "is-on" : undefined}>This week</a>
          <a role="tab" aria-selected={scope === "all"} href={`${base}?week=all#leaderboard`} className={scope === "all" ? "is-on" : undefined}>All time</a>
        </div>
        {board ? (
          <p className="tm-lb__sum">
            {board.people.toLocaleString("en-US")} {board.people === 1 ? "person" : "people"}, {pts(board.totalPoints)} points, {usd(board.paidUsd)} paid
          </p>
        ) : null}
      </div>
      {!board ? (
        <p className="tm-lb__empty">The leaderboard is not available right now. It is read live from tome&apos;s server; try again in a moment.</p>
      ) : board.rows.length === 0 ? (
        <p className="tm-lb__empty">
          {scope === "current" ? "Nobody has points this week yet." : "Nobody has points yet."} Turn on Teach tome and the first receipts put you on the board.
        </p>
      ) : (
        <table className="tm-lb__table">
          <thead>
            <tr>
              <th scope="col" className="tm-lb__rank">Rank</th>
              <th scope="col">User</th>
              <th scope="col" className="tm-lb__num">Points</th>
              <th scope="col" className="tm-lb__num">Payout</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.username} className={r.you ? "is-you" : undefined}>
                <td className="tm-lb__rank">{r.rank}</td>
                <td>
                  <span className="tm-lb__user">@{r.username}</span>
                  {r.x ? (
                    <a className="tm-lb__x" href={`https://x.com/${r.x}`} target="_blank" rel="noopener noreferrer nofollow">
                      <XMark /> {r.x}
                    </a>
                  ) : null}
                  {r.you ? <span className="tm-lb__you">You</span> : null}
                </td>
                <td className="tm-lb__num">{pts(r.points)}</td>
                <td className="tm-lb__num tm-lb__pay">{usd(r.payoutUsd)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {board && limit && board.rows.length > limit ? (
        <a className="tm-lb__more" href={scope === "all" ? "/leaderboard?week=all" : "/leaderboard"}>See all {board.people.toLocaleString("en-US")}</a>
      ) : null}
    </div>
  );
}

function XMark() {
  return (
    <svg viewBox="0 0 24 24" width="12" height="12" aria-label="X" role="img">
      <path fill="currentColor" d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
    </svg>
  );
}
