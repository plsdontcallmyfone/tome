"use client";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { Strategy, StatusChip } from "@/components/cards";

export default function StrategiesPage() {
  const [rows, setRows] = useState<any[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    const load = () => api<any[]>("/api/strategies").then(setRows).catch((e) => setErr(e.message));
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, []);
  const running = rows?.filter((r) => r.status === "running").length ?? 0;
  return (
    <div className="page">
      <h1 className="h1">Strategies</h1>
      <p className="sub">{rows ? `${rows.length} drafted, ${running} running.` : "Loading."} Each one trades only the amount you gave it.</p>
      {err && <p className="err">{err}</p>}
      {rows && rows.length === 0 && (
        <div className="card empty">No strategies yet. Describe a trade idea in <a href="/">Chat</a> and tome drafts one for you to read and start.</div>
      )}
      <div className="stack">
        {rows?.map((r) => open === r.id ? (
          <div key={r.id}>
            <button className="btn small" style={{ marginBottom: 8 }} onClick={() => setOpen(null)}>Close</button>
            <Strategy id={r.id} initial={r.draft} />
          </div>
        ) : (
          <button key={r.id} className="card card-b row" style={{ textAlign: "left", cursor: "pointer" }} onClick={() => setOpen(r.id)}>
            <div className="grow">
              <div style={{ fontWeight: 600 }}>{r.draft.name}</div>
              <div className="faint small">{r.draft.triggers.map((t: any) => t.label).join(", ")} then {r.draft.actions.map((a: any) => a.label).join(", ")}</div>
              {r.last_error && <div className="err">{r.last_error}</div>}
            </div>
            <span className="faint small num">{new Date(r.created_at).toLocaleDateString()}</span>
            <StatusChip status={r.status} mode={r.mode} />
          </button>
        ))}
      </div>
    </div>
  );
}
