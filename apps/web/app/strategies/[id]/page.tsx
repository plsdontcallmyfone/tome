"use client";
// One strategy as a workflow: the live graph on the left, results on the right (docs/WORKFLOW.md).
import Link from "next/link";
import { use, useState } from "react";
import { api } from "@/lib/api";
import { HoldButton, StatusChip, Workflow, useStrategyLive } from "@tome/ui-chat";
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
      <div className="wfp-body">
        <section className="wfp-canvas" aria-label="Workflow"><Workflow id={id} live={s} /></section>
        <aside className="wfp-side"><StrategySide id={id} live={s} /></aside>
      </div>
    </div>
  );
}
