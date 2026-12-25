"use client";
// Every strategy as a card: its name and sentence, the markets it trades, a live picture of its graph, what
// it holds now and what it made. Figures come from the list route when it carries them (description,
// assets, holdingsUsd, pnlUsd, pnlPct: docs/WORKFLOW-POLISH.md "Strategies list"); otherwise each card works
// them out from the strategy's own positions and P&L route, and says "No figure" when it cannot.
// Search, status and sort go to the server (q, status, sort on GET /api/strategies).
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { api } from "@/lib/api";
import { CoinMark, Workflow, marketName, type StrategyLive } from "@tome/ui-chat";
import "../workflow.css";
import "./list.css";

type Row = {
  id: string; draft: any; mode: string; status: string; runs: number; created_at: string; started_at: string | null; last_error: string | null;
  description?: string | null; assets?: string[] | null; holdingsUsd?: number | null; pnlUsd?: number | null; pnlPct?: number | null;
};
type Sort = "newest" | "oldest" | "pnl" | "holdings";
const STATUSES = [["all", "All statuses"], ["running", "Running"], ["draft", "Drafts"], ["stopped", "Paused"], ["done", "Finished"], ["error", "Errors"]] as const;
const SORTS: [Sort, string][] = [["newest", "Newest first"], ["oldest", "Oldest first"], ["pnl", "Best PnL"], ["holdings", "Largest holdings"]];
const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** $1,821.96 with the cents quieter, as in the reference. */
function Money({ v, signed = false }: { v: number; signed?: boolean }) {
  const s = Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const [whole, cents] = s.split(".");
  return <span className="num">{signed && v < 0 ? "-" : ""}${whole}<span className="sl-cents">.{cents}</span></span>;
}

/** A soft tone per ticker for markets with no logo, so the same market always has the same circle. */
function tone(s: string) {
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return ["#2f5bd3", "#1f8a5b", "#c0452f", "#7a4fd1", "#b07a12", "#14141a", "#0f7f8c"][h % 7]!;
}
function Assets({ list }: { list: string[] }) {
  const shown = list.slice(0, 4);
  if (!shown.length) return null;
  return (
    <span className="sl-assets" aria-label={`Markets: ${list.join(", ")}`}>
      {shown.map((a) => <CoinMark key={a} market={a} className="sl-asset logo" title={a} fallback={<span className="sl-asset" style={{ background: tone(a) }} title={a}>{a.startsWith("prediction market") || a.startsWith("outcome:") ? "?" : a.replace(/[^A-Za-z0-9]/g, "").slice(0, a.length > 4 ? 1 : 3).toUpperCase() || "?"}</span>} />)}
      {list.length > shown.length && <span className="sl-asset more">+{list.length - shown.length}</span>}
    </span>
  );
}

const IcoGear = () => <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M12.2 2h-.4a2 2 0 0 0-2 2v.2a2 2 0 0 1-1 1.7l-.4.3a2 2 0 0 1-2 0l-.2-.1a2 2 0 0 0-2.7.7l-.2.4a2 2 0 0 0 .7 2.7l.2.1a2 2 0 0 1 1 1.7v.6a2 2 0 0 1-1 1.7l-.2.1a2 2 0 0 0-.7 2.7l.2.4a2 2 0 0 0 2.7.7l.2-.1a2 2 0 0 1 2 0l.4.3a2 2 0 0 1 1 1.7v.2a2 2 0 0 0 2 2h.4a2 2 0 0 0 2-2v-.2a2 2 0 0 1 1-1.7l.4-.3a2 2 0 0 1 2 0l.2.1a2 2 0 0 0 2.7-.7l.2-.4a2 2 0 0 0-.7-2.7l-.2-.1a2 2 0 0 1-1-1.7v-.6a2 2 0 0 1 1-1.7l.2-.1a2 2 0 0 0 .7-2.7l-.2-.4a2 2 0 0 0-2.7-.7l-.2.1a2 2 0 0 1-2 0l-.4-.3a2 2 0 0 1-1-1.7V4a2 2 0 0 0-2-2Z" /><circle cx="12" cy="12" r="3" /></svg>;
const IcoPause = () => <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden><rect x="6" y="4.5" width="4" height="15" rx="1" /><rect x="14" y="4.5" width="4" height="15" rx="1" /></svg>;
const IcoSearch = () => <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>;

/** One card. Reads its strategy (for the picture and, when the list has no figures, holdings and P&L). */
function Card({ r, onFigures }: { r: Row; onFigures: (id: string, f: { holdingsUsd: number | null; pnlUsd: number | null }) => void }) {
  const [live, setLive] = useState<StrategyLive | null>(null);
  const [pnl, setPnl] = useState<{ realisedUsd: number; unrealisedUsd: number | null; netUsd?: number | null; feesUsd?: number | null } | null>(null);
  const money = r.mode === "live" ? "live" : "practice";
  const listHas = fin(r.holdingsUsd) || fin(r.pnlUsd);
  useEffect(() => {
    let on = true;
    const load = () => {
      api<StrategyLive>(`/api/strategies/${r.id}`).then((x) => { if (on) setLive(x); }).catch(() => {});
      if (!listHas) api<any>(`/api/strategies/${r.id}/pnl?mode=${money}`).then((x) => { if (on) setPnl(x); }).catch(() => {});
    };
    load(); const t = setInterval(load, 30_000);
    return () => { on = false; clearInterval(t); };
  }, [r.id, money, listHas]);
  // the card's own figures when the list has none: the money put into what is open (margin, or the cost of a
  // paid-in-full buy) plus its unrealised result, which is what closing everything now would hand back
  const mine = (live?.positions ?? []).filter((p: any) => p.mode === money);
  const put = (p: any) => { const m = Number(p.margin_usd ?? p.cost_usd); return Number.isFinite(m) && m > 0 ? m : Math.abs(Number(p.size) * Number(p.entry_px)); };
  const openCost = mine.filter((p: any) => !p.closed_at).reduce((a: number, p: any) => a + put(p), 0);
  const basis = mine.reduce((a: number, p: any) => a + put(p), 0);
  const holdings = fin(r.holdingsUsd) ? r.holdingsUsd : r.holdingsUsd === null ? null : live && pnl ? (mine.some((p: any) => !p.closed_at) ? (pnl.unrealisedUsd === null ? null : openCost + pnl.unrealisedUsd) : 0) : undefined;
  const pnlUsd = fin(r.pnlUsd) ? r.pnlUsd : pnl ? (fin(pnl.netUsd) ? pnl.netUsd : pnl.unrealisedUsd === null && mine.some((p: any) => !p.closed_at) ? null : pnl.realisedUsd + (pnl.unrealisedUsd ?? 0) - (fin(pnl.feesUsd) ? pnl.feesUsd : 0)) : undefined;
  const pnlPct = fin(r.pnlPct) ? r.pnlPct : fin(pnlUsd) && basis > 0 ? (pnlUsd / basis) * 100 : null;
  useEffect(() => { if (holdings !== undefined || pnlUsd !== undefined) onFigures(r.id, { holdingsUsd: holdings ?? null, pnlUsd: pnlUsd ?? null }); }, [holdings, pnlUsd]);
  const assets = r.assets?.length ? r.assets : [...new Set<string>((r.draft?.actions ?? []).map((a: any) => marketName(a.market)))];
  const paused = r.status === "stopped";
  const statusText = r.status === "running" ? `Running in ${r.mode === "alerts" ? "alerts only" : r.mode}` : r.status === "draft" ? "Draft" : r.status === "stopped" ? "Paused" : r.status === "done" ? "Finished" : "Stopped on an error";
  return (
    <article className="sl-card">
      <div className="sl-head">
        <span className={`sl-ico${paused ? " paused" : ""}`} title={paused ? statusText : undefined}>{paused ? <IcoPause /> : <IcoGear />}</span>
        {/* the whole card opens the strategy: this link stretches over it (the graph inside has links of its own, made inert) */}
        <Link href={`/strategies/${r.id}`} className="sl-name">{r.draft?.name ?? "Strategy"}</Link>
        <Assets list={assets} />
      </div>
      <p className="sl-desc">{r.description ?? r.draft?.thesis ?? ""}</p>
      <div className="sl-graph">
        <Workflow id={r.id} live={live ?? { strategy: r, lastEval: null, positions: [], orders: [] }} mini readOnly />
      </div>
      <div className="sl-tiles">
        <div>
          <span className="sl-k">Holdings</span>
          <b className="sl-v">{fin(holdings) ? <Money v={holdings} /> : holdings === null ? <span className="sl-none">No live price</span> : <span className="sl-none">{"\u00a0"}</span>}</b>
        </div>
        <div>
          <span className="sl-k">All-time PnL{r.mode !== "alerts" ? `, ${money}` : ""}</span>
          <b className={`sl-v ${fin(pnlUsd) ? (pnlUsd > 0 ? "pos" : pnlUsd < 0 ? "neg" : "pos") : ""}`}>
            {fin(pnlUsd) ? <><Money v={pnlUsd} signed />{fin(pnlPct) && <span className="sl-pct">{pnlPct > 0 ? "+" : pnlPct < 0 ? "-" : ""}{Math.abs(pnlPct).toFixed(2)}%</span>}</> : pnlUsd === null ? <span className="sl-none">No live price</span> : <span className="sl-none">{"\u00a0"}</span>}
          </b>
        </div>
      </div>
      <div className={`sl-status${r.status === "running" ? " on" : ""}${r.last_error ? " bad" : ""}`}><span aria-hidden />{statusText}</div>
    </article>
  );
}

export default function StrategiesPage() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [qs, setQs] = useState("");
  const [status, setStatus] = useState<string>("all");
  const [sort, setSort] = useState<Sort>("newest");
  const [figs, setFigs] = useState<Record<string, { holdingsUsd: number | null; pnlUsd: number | null }>>({});
  // the server searches, filters and sorts; typing waits a moment before asking again
  const [q, setQ] = useState("");
  useEffect(() => { const t = setTimeout(() => setQ(qs.trim()), 250); return () => clearTimeout(t); }, [qs]);
  const path = `/api/strategies?${new URLSearchParams({ ...(q ? { q } : {}), status, sort }).toString()}`;
  const load = () => api<Row[]>(path).then((r) => { setRows(r); setErr(null); }).catch((e) => setErr(e.message));
  useEffect(() => { void load(); const t = setInterval(load, 15_000); return () => clearInterval(t); }, [path]);
  const shown = useMemo(() => {
    if (!rows) return null;
    // an older API ignores sort by figures: order by what the cards worked out
    if ((sort === "pnl" || sort === "holdings") && !rows.some((r) => fin(r.pnlUsd) || fin(r.holdingsUsd))) {
      const k = sort === "pnl" ? "pnlUsd" : "holdingsUsd";
      return [...rows].sort((a, b) => (figs[b.id]?.[k] ?? -Infinity) - (figs[a.id]?.[k] ?? -Infinity));
    }
    return rows;
  }, [rows, sort, figs]);
  const filtered = qs.trim() !== "" || status !== "all" || sort !== "newest";
  return (
    <div className="slp">
      <h1 className="sl-h1">Strategies.</h1>
      <p className="sl-sub">Track holdings, review activity, and compare performance.</p>
      <div className="sl-frame">
        <div className="sl-bar" role="search">
          <label className="sl-search"><IcoSearch /><input value={qs} onChange={(e) => setQs(e.target.value)} placeholder="Search strategies" aria-label="Search strategies" /></label>
          <span className="sl-sel"><select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">{STATUSES.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></span>
          <span className="sl-sel"><select value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sort">{SORTS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></span>
          <button type="button" className="sl-clear" disabled={!filtered} onClick={() => { setQs(""); setStatus("all"); setSort("newest"); }} aria-label="Clear search and filters" title="Clear search and filters">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><path d="M18 6 6 18M6 6l12 12" /></svg>
          </button>
        </div>
        {err && <div className="sl-err" role="alert"><span>{err}</span><button className="btn small" onClick={() => void load()}>Try again</button></div>}
        {!rows && !err && <div className="sl-grid" aria-busy="true">{[0, 1, 2].map((i) => <div key={i} className="sl-card sl-skel"><span /><span /><span /></div>)}</div>}
        {rows && rows.length === 0 && !filtered && <div className="sl-empty">No strategies yet. Describe a trade idea in <Link href="/chat">Chat</Link> and tome drafts one for you to read and start.</div>}
        {rows && rows.length === 0 && filtered && <div className="sl-empty">Nothing matches. <button className="btn small" onClick={() => { setQs(""); setStatus("all"); }}>Show all</button></div>}
        {shown && shown.length > 0 && (
          <div className="sl-grid">
            {shown.map((r) => <Card key={r.id} r={r} onFigures={(id, f) => setFigs((cur) => (cur[id]?.holdingsUsd === f.holdingsUsd && cur[id]?.pnlUsd === f.pnlUsd ? cur : { ...cur, [id]: f }))} />)}
          </div>
        )}
      </div>
    </div>
  );
}
