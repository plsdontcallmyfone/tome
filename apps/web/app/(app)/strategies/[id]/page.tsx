"use client";
// One strategy as a workflow: the live graph on the left, results on the right (docs/WORKFLOW.md).
import Link from "next/link";
import { use, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { Composer, HoldButton, StatusChip, Thread, Workflow, useChat, useStrategyLive, type WorkflowEdit } from "@tome/ui-chat";
import { StrategySide } from "@/components/strategy-side";
import "../../workflow.css";

type Mode = "practice" | "alerts" | "live";

export default function StrategyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { s, err, reload } = useStrategyLive(id);
  const [mode, setMode] = useState<Mode>("practice");
  const [busy, setBusy] = useState(false);
  const [fail, setFail] = useState<string | null>(null);
  const st = s?.strategy;
  const status: string = st?.status ?? "draft";
  const act = async (path: string, body: unknown) => {
    setBusy(true); setFail(null);
    try { await api(`/api/strategies/${id}/${path}`, { body }); await reload(); } catch (e) { setFail((e as Error).message); } finally { setBusy(false); }
  };
  // revisions: the list, an older one being looked at, and saving a new one
  const [revs, setRevs] = useState<{ current: number; revisions: { n: number; note: string | null; source: string; created_at: string; draft: any }[] } | null>(null);
  const [revOpen, setRevOpen] = useState(false);
  const [viewN, setViewN] = useState<number | null>(null);
  const revBox = useRef<HTMLDivElement>(null);
  const loadRevs = () => api(`/api/strategies/${id}/revisions`).then(setRevs).catch(() => {});
  useEffect(() => { void loadRevs(); }, [id, st?.revision]);
  useEffect(() => {
    if (!revOpen) return;
    const away = (e: PointerEvent) => { if (!revBox.current?.contains(e.target as Node)) setRevOpen(false); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [revOpen]);
  const viewing = viewN !== null && revs && viewN !== revs.current ? revs.revisions.find((r) => r.n === viewN) ?? null : null;
  const saveDraft = async (draft: any, note: string) => {
    setBusy(true); setFail(null);
    try { await api(`/api/strategies/${id}/draft`, { body: { draft, note } }); await reload(); }
    catch (e) { setFail((e as Error).message); } finally { setBusy(false); }
  };
  const onEdit = (e: WorkflowEdit) => {
    if (!st) return;
    const d = structuredClone(st.draft);
    if ("actionId" in e) {
      const a = d.actions.find((x: any) => x.id === e.actionId); if (!a) return;
      if (e.field === "usd") { a.size = { usd: e.value }; if (d.limits.maxPerTradeUsd < e.value) d.limits.maxPerTradeUsd = e.value; if (d.limits.budgetUsd < e.value) d.limits.budgetUsd = e.value; }
      else a[e.field] = e.value;
      void saveDraft(d, `${e.field === "usd" ? "Margin" : e.field === "leverage" ? "Leverage" : e.field === "stopPct" ? "Stop" : "Target"} set to ${e.value} on ${a.market}`);
    } else {
      const t = d.triggers.find((x: any) => x.id === e.triggerId); if (!t) return;
      t.value = e.value;
      void saveDraft(d, `Threshold set to ${e.value}`);
    }
  };
  // the change chat: tome is told which strategy this is and saves a new revision when asked
  const chat = useChat({ chatId: null, strategyId: id });
  const wasBusy = useRef(false);
  useEffect(() => { if (wasBusy.current && !chat.busy) void reload(); wasBusy.current = chat.busy; }, [chat.busy, reload]);

  if (err && !s) return <div className="page"><h1 className="h1">Workflow</h1><p className="err">{err === "not found" ? "This strategy does not exist, or it is not yours." : err}</p><p><Link href="/strategies">Back to strategies</Link></p></div>;
  return (
    <div className="wfp">
      <header className="wfp-h">
        <Link className="wfp-back" href="/strategies" aria-label="Back to strategies">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m15 18-6-6 6-6" /></svg>
        </Link>
        <div className="wfp-t">
          <h1>{st?.draft?.name ?? "Workflow"}</h1>
          {st && <StatusChip status={status} mode={st.mode} />}
          {revs && (
            <div className="wfp-rev" ref={revBox}>
              <button className="btn small" aria-haspopup="menu" aria-expanded={revOpen} onClick={() => setRevOpen((o) => !o)}>{viewing ? `Revision ${viewing.n}` : `Revision ${revs.current}, current`}</button>
              {revOpen && (
                <div className="wfp-rev-menu" role="menu">
                  {revs.revisions.map((r) => (
                    <button key={r.n} role="menuitem" aria-current={(viewing ? viewing.n : revs.current) === r.n} onClick={() => { setViewN(r.n === revs.current ? null : r.n); setRevOpen(false); }}>
                      <span>Revision {r.n}{r.n === revs.current ? ", current" : ""}</span>
                      <span className="faint small">{r.note ?? (r.source === "created" ? "As first drafted" : r.source === "chat" ? "Changed in chat" : "Edited")}, {new Date(r.created_at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
        <div className="wfp-run">
          {status === "running" ? (
            <HoldButton onHold={() => void act("stop", {})}>Hold to stop and close</HoldButton>
          ) : status === "draft" || status === "stopped" ? (
            <>
              <div className="seg" role="group" aria-label="Mode">
                {(["practice", "alerts", "live"] as const).map((m) => <button key={m} aria-pressed={mode === m} onClick={() => setMode(m)}>{m === "practice" ? "Practice" : m === "alerts" ? "Alerts only" : "Live"}</button>)}
              </div>
              <button className="btn primary" disabled={busy || !st} onClick={() => void act("start", { mode })}>Start</button>
            </>
          ) : st ? <span className="faint small">This strategy finished.</span> : null}
        </div>
      </header>
      {(fail || st?.last_error) && <div className="wfp-err err">{fail ?? st?.last_error}</div>}
      {viewing && (
        <div className="wfp-old">
          <span className="grow">You are looking at revision {viewing.n}. It is not what runs.</span>
          <button className="btn small" disabled={busy || status === "running"} title={status === "running" ? "Stop the strategy before restoring" : undefined}
            onClick={async () => { setBusy(true); setFail(null); try { await api(`/api/strategies/${id}/revisions/${viewing.n}/restore`, { body: {} }); setViewN(null); await reload(); } catch (e) { setFail((e as Error).message); } finally { setBusy(false); } }}>Restore as a new revision</button>
          <button className="btn small" onClick={() => setViewN(null)}>Back to current</button>
        </div>
      )}
      <div className="wfp-body">
        <section className="wfp-canvas" aria-label="Workflow"><Workflow key={viewing ? `r${viewing.n}` : "cur"} id={id} live={s} draft={viewing?.draft} onEdit={onEdit} /></section>
        <aside className="wfp-side">
          <StrategySide id={id} live={s} />
          <div className="card wfp-ask">
            <div className="card-h"><span className="card-t grow">Ask for a change</span>{status === "running" && <span className="faint small">Stop it first to edit</span>}</div>
            {chat.turns.length > 0 && <Thread chat={chat} />}
            <Composer chat={chat} placeholder="Tighten the stop to 5%" />
          </div>
        </aside>
      </div>
    </div>
  );
}
