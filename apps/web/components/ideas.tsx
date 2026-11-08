"use client";
// Shared bits for idea lists: score, status and labels. Scores are 0 to 100 from the API, never made up here.
import Link from "next/link";
import { pct } from "@/lib/api";

export const ITEM_LABEL: Record<string, string> = {
  falsifiability: "Can be proven wrong", causal_depth: "Causal depth", catalyst: "Catalysts", abstraction: "Abstraction",
  novelty: "Novelty", consistency: "Consistency", expression: "Best instrument",
};

export function IdeaStatus({ r }: { r: any }) {
  if (r.status === "scoring") return <span className="chip warn">Scoring</span>;
  if (r.status === "error") return <span className="chip bad">Not scored</span>;
  if (r.resolved) return <span className={`chip ${Number(r.excess_pct) >= 0 ? "good" : "bad"}`}>Resolved {pct(Number(r.excess_pct), 1)} vs benchmark</span>;
  if (r.market) return <span className="chip info">Paper trading {r.market}</span>;
  return <span className="chip">Scored, no paper trade</span>;
}

export function IdeaRow({ r }: { r: any }) {
  return (
    <Link className="idea-row" href={`/ideas/${r.id}`}>
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="t">{r.title ?? "Untitled idea"}</div>
        <div className="th">{r.thesis}</div>
        <div className="idea-meta">
          <span className="faint small">{r.yours ? "You" : r.author ?? "anon"}</span>
          <span className="chip">{r.direction}</span>
          {r.abstraction === "principle" && <span className="chip info">Principle</span>}
          {r.status !== undefined ? <IdeaStatus r={r} /> : r.resolved ? <span className="chip good">Resolved</span> : null}
          {r.yours && r.visibility && <span className="chip">{r.visibility === "public" ? "Public" : "Private"}</span>}
          {r.newIdea && <span className="faint small">new, not yet proven</span>}
        </div>
      </div>
      <div className="score">
        {r.s !== null && r.s !== undefined ? <><b>{Math.round(Number(r.s))}</b><span>score</span></>
          : r.score !== null && r.score !== undefined ? <><b>{Math.round(r.score)}</b><span>score</span></>
          : <span>no score yet</span>}
      </div>
    </Link>
  );
}
