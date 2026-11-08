"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { IdeaRow } from "@/components/ideas";

type Tab = "all" | "mine" | "board";

export default function IdeasPage() {
  const [tab, setTab] = useState<Tab>("all");
  const [rows, setRows] = useState<any[] | null>(null);
  const [board, setBoard] = useState<any[] | null>(null);
  const [model, setModel] = useState<any>(null);
  const [optIn, setOptIn] = useState<boolean | null>(null);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api("/api/me").then((j) => setOptIn(j.user.training_opt_in)).catch(() => {});
    api("/api/model").then(setModel).catch(() => {});
  }, []);
  useEffect(() => {
    setErr(null);
    if (tab === "board") { api<any[]>("/api/leaderboard").then(setBoard).catch((e) => setErr(e.message)); return; }
    setRows(null);
    const qs = query ? `?q=${encodeURIComponent(query)}` : `?scope=${tab}`;
    api<any>(`/api/ideas${qs}`).then((j) => setRows(j.rows)).catch((e) => setErr(e.message));
  }, [tab, query]);

  return (
    <div className="page">
      <h1 className="h1">Ideas</h1>
      <p className="sub">Every saved idea is scored twice. First, three judges from different AI labs rate how clear, deep and falsifiable it is. Then a paper trade opens at the live price and closes at its stop, target or horizon. The score leans on the judges while an idea is new and on the result once it resolves.</p>

      {model && (
        <div className="card">
          <div className="card-h">
            <span className="card-t">{model.version}</span>
            <span className="faint small grow">Claude core, {model.judges.length} judges, scorer {model.scorer.fitted ? model.scorer.version : "on starting weights"}</span>
          </div>
          <div className="stats">
            <div><b>{model.counts.ideas}</b><span>ideas</span></div>
            <div><b>{model.counts.scored}</b><span>scored</span></div>
            <div><b>{model.counts.paperTrades}</b><span>paper trades</span></div>
            <div><b>{model.counts.resolved}</b><span>resolved</span></div>
          </div>
          {!model.scorer.fitted && <div className="card-b faint small" style={{ borderTop: "1px solid var(--line-soft)" }}>The scorer refits itself from results once {model.scorer.minResolvedToFit} ideas have resolved, and only switches if the new version predicts later results better. Until then it uses its starting weights.</div>}
        </div>
      )}

      {optIn === false && (
        <div className="card card-b row" style={{ marginBottom: 16 }}>
          <span className="grow">Your chats are not turned into ideas. You can still save one by asking in chat ("save this idea").</span>
          <Link className="btn small" href="/settings">Settings</Link>
        </div>
      )}

      <div className="toolbar">
        <div className="seg" role="group" aria-label="View">
          {([["all", "Feed"], ["mine", "Yours"], ["board", "Leaderboard"]] as const).map(([k, l]) => (
            <button key={k} aria-pressed={tab === k && !query} onClick={() => { setTab(k); setQuery(""); setSearch(""); }}>{l}</button>
          ))}
        </div>
        {tab !== "board" && (
          <form className="row grow" onSubmit={(e) => { e.preventDefault(); setQuery(search.trim()); }}>
            <input className="input" placeholder="Search ideas by meaning, e.g. memory chips and AI spending" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search ideas" />
            <button className="btn">Search</button>
          </form>
        )}
      </div>

      {err && <div className="err">{err}</div>}

      {tab === "board" ? (
        <div className="card">
          {board === null ? <div className="card-b faint">Loading</div> : board.length === 0 ? (
            <div className="empty">No author has a resolved idea yet. Ratings appear when the first paper trades close.</div>
          ) : (
            <table className="tbl">
              <thead><tr><th>Author</th><th className="r">Rating</th><th className="r">Resolved ideas</th><th className="r hide-sm">Public ideas</th></tr></thead>
              <tbody>{board.map((b) => <tr key={b.username}><td>{b.username}</td><td className="r"><strong>{b.rating}</strong></td><td className="r">{b.resolved}</td><td className="r hide-sm">{b.publicIdeas}</td></tr>)}</tbody>
            </table>
          )}
          <div className="card-b faint small" style={{ borderTop: "1px solid var(--line-soft)" }}>Ratings are cautious: they show the low end of what an author's results support, so a short lucky streak does not top the board.</div>
        </div>
      ) : (
        <div className="card">
          {rows === null ? <div className="card-b faint">Loading</div> : rows.length === 0 ? (
            <div className="empty">{query ? "No saved idea is close to that yet." : tab === "mine" ? "You have no saved ideas yet. In chat, describe what you think will happen and say \"save this idea\"." : "No public ideas yet. Save one from chat and make it public on its page."}</div>
          ) : rows.map((r) => <IdeaRow key={r.id} r={r} />)}
        </div>
      )}
    </div>
  );
}
