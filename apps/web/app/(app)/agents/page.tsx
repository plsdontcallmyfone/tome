"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { AgentForm, AgentStatus, pnlClass, signedUsd } from "@/components/agents";
import "../agents.css";

export default function AgentsPage() {
  const router = useRouter();
  const [d, setD] = useState<{ agents: any[]; defaults: any } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    const load = () => api("/api/agents").then(setD).catch((e) => setErr(e.message));
    load();
    const t = setInterval(load, 8000);
    return () => clearInterval(t);
  }, []);
  const running = d?.agents.filter((a) => a.status === "running").length ?? 0;
  const full = d ? d.agents.length >= d.defaults.maxPerUser : false;
  return (
    <div className="page">
      <div className="row" style={{ alignItems: "flex-start" }}>
        <div className="grow">
          <h1 className="h1">Agents</h1>
          <p className="sub">{d ? `${d.agents.length} of ${d.defaults.maxPerUser}, ${running} running.` : "Loading."} An agent is yours: it follows your brief and trades only your money, inside the limits you set.</p>
        </div>
        {d && !creating && <button className="btn primary" disabled={full} onClick={() => setCreating(true)}>New agent</button>}
      </div>
      {err && <p className="err">{err}</p>}
      {d && creating && (
        <div style={{ marginBottom: 16 }}>
          <AgentForm defaults={d.defaults} onCancel={() => setCreating(false)} onSaved={(id) => router.push(`/agents/${id}`)} />
        </div>
      )}
      {d && d.agents.length === 0 && !creating && (
        <div className="card empty">No agents yet. Create one, give it a brief and a budget, and start it as alerts only to watch how it decides.</div>
      )}
      {d && d.agents.length > 0 && (
        <div className="card">
          {d.agents.map((a) => (
            <Link key={a.id} className="agent-row" href={`/agents/${a.id}`}>
              <div className="grow">
                <div className="t">{a.name}</div>
                <div className="faint small">{a.markets.join(", ")} on {a.venue === "solana" ? "Solana" : "Hyperliquid"}, ${a.budgetUsd.toLocaleString("en-US")} budget</div>
                {a.haltedReason && <div className="err">Halted: {a.haltedReason}</div>}
              </div>
              <div className="pnl">
                {a.pnl.closed + a.pnl.open === 0 ? <span className="faint small">No trades yet</span> : <><b className={pnlClass(a.pnl.totalUsd)}>{signedUsd(a.pnl.totalUsd)}</b><span className="faint small">{a.pnl.open} open, {a.pnl.closed} closed</span></>}
              </div>
              <AgentStatus status={a.status} mode={a.mode} />
            </Link>
          ))}
        </div>
      )}
      {full && <p className="faint small" style={{ marginTop: 10 }}>You have the most agents allowed ({d!.defaults.maxPerUser}). Delete one to make another.</p>}
    </div>
  );
}
