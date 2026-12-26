// The full leaderboard page body: centred title, the week in numbers, the wide board (podium + table), and how
// points work. Every figure comes from GET /api/incentives and GET /api/incentives/leaderboard.
import { Avatar, Podium, XMark } from "../incentives/leaderboard";
import { KIND_NAMES, type Leaderboard, type ProgramState, weekLabel } from "../incentives/program";

const pts = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const usd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 });
const pct = (n: number) => `${(n * 100).toLocaleString("en-US", { maximumFractionDigits: n > 0 && n < 0.01 ? 2 : 1 })}%`;

// kinds the current extension can earn; companion activity is not in this release
const EARNING = ["idea", "trade", "decision", "feedback"];

export function LeaderboardPageBody({ board, state, scope }: { board: Leaderboard | null; state: ProgramState | null; scope: "current" | "all" }) {
  const rows = board?.rows ?? [];
  const total = board?.totalPoints ?? 0;
  const anyPoints = rows.some((r) => r.points > 0);
  const podium = anyPoints ? rows.slice(0, 3).filter((r) => r.points > 0) : [];
  const wk = state ? weekLabel(state.week) : null;
  const pool = state?.pool ? `${pts(state.pool.amount)} ${state.pool.currency ?? ""}`.trim() : "At launch";
  return (
    <div className="tm-lbw">
      <header className="tm-lbw__head">
        <h1 className="sp-h2">Leaderboard</h1>
        <p>Use tome, earn points. Each week&apos;s pool is split by your share of that week&apos;s points.</p>
      </header>

      <div className="tm-lbw__stats">
        <div><span>This week</span><b>{wk ? wk.range : "Not available"}</b><em>{wk ? wk.starts.replace("Starts", "Resets") : ""}</em></div>
        <div><span>On the board</span><b>{board ? board.people.toLocaleString("en-US") : "Not available"}</b><em>{board?.people === 1 ? "person" : "people"}</em></div>
        <div><span>Points {scope === "current" ? "this week" : "all time"}</span><b>{board ? pts(total) : "Not available"}</b><em>across everyone</em></div>
        <div><span>Weekly pool</span><b>{pool}</b><em>{board ? `${usd(board.paidUsd)} paid so far` : ""}</em></div>
      </div>

      <section className="tm-board tm-board--wide" id="leaderboard">
        <div className="tm-board__head">
          <div className="tm-lbw__tabs" role="tablist" aria-label="Period">
            <a role="tab" aria-selected={scope === "current"} href="/leaderboard#leaderboard">This week</a>
            <a role="tab" aria-selected={scope === "all"} href="/leaderboard?week=all#leaderboard">All time</a>
          </div>
        </div>
        {!board ? (
          <p className="tm-board__empty">The leaderboard is not available right now. Try again in a moment.</p>
        ) : (
          <>
            {podium.length > 0 ? <Podium rows={podium} /> : null}
            <div className="tm-board__list tm-lbw__table" style={podium.length ? undefined : { marginTop: 22 }}>
              <div className="tm-lbw__tr tm-lbw__th">
                <span>#</span><span>Trader</span><span>X</span><span className="r">Points</span><span className="r">Share</span><span className="r">Payout</span>
              </div>
              {rows.map((r) => (
                <div key={r.username} className={r.you ? "tm-lbw__tr is-you" : "tm-lbw__tr"}>
                  <span className="tm-lbw__rank">{r.rank}</span>
                  <span className="tm-lbw__who"><Avatar name={r.username} /><b>@{r.username}</b>{r.you ? <em className="tm-board__you">You</em> : null}</span>
                  <span className="tm-lbw__x">
                    {r.x ? <a href={`https://x.com/${r.x}`} target="_blank" rel="noopener noreferrer nofollow"><XMark /> {r.x}</a> : <i>Not shown</i>}
                  </span>
                  <span className="r">{pts(r.points)}</span>
                  <span className="r soft">{total > 0 ? pct(r.points / total) : "0%"}</span>
                  <span className="r soft">{usd(r.payoutUsd)}</span>
                </div>
              ))}
            </div>
          </>
        )}
      </section>

      <div className="tm-lbw__how">
        <div>
          <h3>Earn points</h3>
          <ul>
            {EARNING.filter((k) => state?.weights[k] !== undefined).map((k) => (
              <li key={k}><span>{KIND_NAMES[k]}</span><b>{pts(state!.weights[k]!)} {state!.weights[k] === 1 ? "point" : "points"} each</b></li>
            ))}
          </ul>
          <p>Counted while Teach tome is on, from the Data page in your account.</p>
        </div>
        <div>
          <h3>Weekly pool</h3>
          <p>Every week starts at zero. When it ends, the pool is split by share: 10% of the week&apos;s points earns 10% of the pool.</p>
          <p>{state?.pool ? `This week's pool is ${pool}.` : "The first pool size is announced at launch, so payouts read $0.00 until then."}</p>
        </div>
        <div>
          <h3>Your spot</h3>
          <p>You show up by your username. Change it in Settings.</p>
          <p>Connect X in Settings and switch on &ldquo;Show my X on the leaderboard&rdquo; to put your handle on the board. Nothing else about you is shown.</p>
        </div>
      </div>
    </div>
  );
}
