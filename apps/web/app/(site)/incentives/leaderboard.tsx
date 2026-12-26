// The rewards leaderboard: a dark card with the top three on a lit podium and everyone else listed below.
// Every figure comes from GET /api/incentives/leaderboard: points are counted receipts by weight, payouts the real
// paid sum ($0.00 for everyone until the first pool is paid). The podium shows only once someone has points, so a
// tie at zero is never dressed up as first, second and third.
import type { Leaderboard as Board, LeaderRow } from "./program";

const pts = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const usd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 });

// avatar tints: the podium colours first, then the rest of the set, picked from the username so a person keeps theirs
const TINTS = ["#f2e26b", "#8fe39a", "#9aa6f2", "#f6b98c", "#f3a6c8", "#8fd8e6"];
const PODIUM = ["#8fe39a", "#9aa6f2", "#f2e26b"]; // 1st, 2nd, 3rd
// FNV-1a over the username, so neighbours rarely share a colour and a person always gets the same one
const tint = (name: string) => {
  let h = 0x811c9dc5;
  for (const ch of name) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0;
  return TINTS[h % TINTS.length];
};
const initials = (name: string) => {
  const parts = name.replace(/[0-9]+$/, "").split("_").filter(Boolean);
  return ((parts[0]?.[0] ?? name[0] ?? "?") + (parts[1]?.[0] ?? "")).slice(0, 2);
};

function Avatar({ name, c }: { name: string; c?: string }) {
  return (
    <span className="tm-board__ava" style={{ "--c": c ?? tint(name) } as React.CSSProperties} aria-hidden>
      {initials(name)}
    </span>
  );
}

export function LeaderboardTable({ board, scope, base, limit }: { board: Board | null; scope: "current" | "all"; base: string; limit?: number }) {
  const rows = board?.rows ?? [];
  const anyPoints = rows.some((r) => r.points > 0);
  const podium = anyPoints ? rows.slice(0, 3).filter((r) => r.points > 0) : [];
  const rest = rows.slice(podium.length, limit ? Math.max(limit, podium.length) : undefined);
  const label = scope === "current" ? "This week" : "All time";
  return (
    <div className="tm-board">
      <div className="tm-board__head">
        <h3 className="tm-board__title">Leaderboard</h3>
        <details className="tm-board__period">
          <summary>
            {label}
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden><path d="M3 6l5 5 5-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </summary>
          <div className="tm-board__menu">
            <a href={`${base}#leaderboard`} aria-current={scope === "current"}>This week</a>
            <a href={`${base}?week=all#leaderboard`} aria-current={scope === "all"}>All time</a>
          </div>
        </details>
      </div>

      {!board ? (
        <p className="tm-board__empty">The leaderboard is not available right now. It is read live from tome&apos;s server; try again in a moment.</p>
      ) : (
        <>
          {podium.length > 0 ? <Podium rows={podium} /> : null}
          <div className="tm-board__list" style={podium.length ? undefined : { marginTop: 24 }}>
            {!anyPoints ? (
              <p className="tm-board__empty">
                {scope === "current" ? "Nobody has points this week yet." : "Nobody has points yet."} Turn on Teach tome and your first receipts put you on top.
              </p>
            ) : null}
            {rest.map((r, i) => (
              <Row key={r.username} r={r} rank={anyPoints ? r.rank : podium.length + i + 1} />
            ))}
          </div>
          <div className="tm-board__foot">
            <span>
              {board.people.toLocaleString("en-US")} {board.people === 1 ? "person" : "people"}, {pts(board.totalPoints)} points, {usd(board.paidUsd)} paid
            </span>
            {limit && rows.length > limit ? (
              <a href={scope === "all" ? "/leaderboard?week=all" : "/leaderboard"}>See all {board.people.toLocaleString("en-US")}</a>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}

function Podium({ rows }: { rows: LeaderRow[] }) {
  // shown left to right as second, first, third
  const order = [rows[1], rows[0], rows[2]];
  return (
    <div className="tm-board__stage">
      {order.map((r, i) => {
        const place = [2, 1, 3][i]!;
        if (!r) return <div key={place} className="tm-board__spot" data-place={place} />;
        const c = PODIUM[place - 1]!;
        return (
          <div key={r.username} className="tm-board__spot" data-place={place} style={{ "--c": c } as React.CSSProperties}>
            <span className="tm-board__cone" aria-hidden />
            <Avatar name={r.username} c={c} />
            <span className="tm-board__name">
              @{r.username}
              {r.x ? (
                <a className="tm-board__xh" href={`https://x.com/${r.x}`} target="_blank" rel="noopener noreferrer nofollow" title={`@${r.x} on X`} aria-label={`@${r.x} on X`}><XMark /></a>
              ) : null}
            </span>
            <span className="tm-board__pts">{pts(r.points)} points</span>
            <span className="tm-board__place">{r.rank}</span>
          </div>
        );
      })}
    </div>
  );
}

function Row({ r, rank }: { r: LeaderRow; rank: number }) {
  return (
    <div className={r.you ? "tm-board__row is-you" : "tm-board__row"}>
      <span className="tm-board__rank">{rank}</span>
      <Avatar name={r.username} />
      <span className="tm-board__who">
        <b>@{r.username}</b>
        {r.x || r.you ? (
          <span>
            {r.x ? (
              <a href={`https://x.com/${r.x}`} target="_blank" rel="noopener noreferrer nofollow"><XMark /> {r.x}</a>
            ) : null}
            {r.you ? <em className="tm-board__you" style={{ fontStyle: "normal" }}>You</em> : null}
          </span>
        ) : null}
      </span>
      <span className="tm-board__score">
        <b>{pts(r.points)} pts</b>
        <span>{usd(r.payoutUsd)}</span>
      </span>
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
