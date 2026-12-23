"use client";
// Admin: every fee, limit and threshold (edits are audited), model usage, and service health.
// The API refuses these routes for anyone who is not an admin.
import { useEffect, useMemo, useState } from "react";
import { api, usd } from "@/lib/api";
import "../admin.css";

type Row = { key: string; value: unknown; updated_at: string; updated_by: string | null };

function ConfigRow({ row, onSaved }: { row: Row; onSaved: () => void }) {
  const initial = JSON.stringify(row.value);
  const [text, setText] = useState(initial);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setText(initial); }, [initial]);
  const dirty = text !== initial;
  const save = async () => {
    setErr(null);
    let value: unknown;
    try { value = JSON.parse(text); } catch { setErr("Not valid JSON (text needs quotes)."); return; }
    setBusy(true);
    try { await api("/api/admin/config", { body: { key: row.key, value } }); onSaved(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="cfg-row">
      <div className="cfg-key">{row.key.slice(row.key.indexOf(".") + 1)}</div>
      <input className="input cfg-val num" value={text} aria-label={row.key} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && dirty) void save(); }} />
      <button className="btn small" disabled={!dirty || busy} onClick={save}>Save</button>
      {err && <div className="err cfg-err">{err}</div>}
    </div>
  );
}

export default function AdminPage() {
  const [cfg, setCfg] = useState<{ config: Row[]; audit: any[] } | null>(null);
  const [usage, setUsage] = useState<any>(null);
  const [health, setHealth] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const load = () => {
    api("/api/admin/config").then(setCfg).catch((e) => setErr(e.message));
    api("/api/admin/usage").then(setUsage).catch(() => {});
    api("/api/admin/health").then(setHealth).catch(() => {});
  };
  useEffect(load, []);
  const groups = useMemo(() => {
    const m = new Map<string, Row[]>();
    for (const r of cfg?.config ?? []) {
      if (filter && !r.key.includes(filter.toLowerCase())) continue;
      const g = r.key.split(".")[0]!;
      m.set(g, [...(m.get(g) ?? []), r]);
    }
    return [...m.entries()];
  }, [cfg, filter]);

  if (err) return <div className="page"><h1 className="h1">Admin</h1><p className="err">{err === "admins only" ? "This page is for tome admins." : err}</p></div>;
  const today = usage?.byDay?.[0];
  return (
    <div className="page">
      <h1 className="h1">Admin</h1>
      <p className="sub">Every fee, limit and threshold tome uses. Changes apply right away and are recorded.</p>
      <div className="card">
        <div className="card-h"><span className="card-t">Service</span>{health && <span className="faint small grow">up {Math.floor(health.uptimeSecs / 3600)} h {Math.floor((health.uptimeSecs % 3600) / 60)} min</span>}</div>
        {health ? (
          <div className="stats">
            <div><b>{health.counts.users}</b><span>Users</span></div>
            <div><b>{health.counts.running_strategies}</b><span>Strategies running</span></div>
            <div><b>{health.counts.open_positions}</b><span>Open positions</span></div>
            <div><b>{health.counts.ideas}</b><span>Ideas</span></div>
          </div>
        ) : <div className="card-b faint small">Loading.</div>}
        {health && <div className="card-b row" style={{ flexWrap: "wrap", borderTop: "1px solid var(--line-soft)" }}>{Object.entries(health.loops).map(([k, on]) => <span key={k} className={`chip ${on ? "good" : "warn"}`}>{k} {on ? "on" : "off"}</span>)}</div>}
      </div>

      <div className="card">
        <div className="card-h"><span className="card-t">Model usage</span><span className="faint small grow">last 30 days, priced from the provider's list</span></div>
        {!usage ? <div className="card-b faint small">Loading.</div> : usage.byDay.length === 0 ? <div className="empty small">No model calls recorded yet.</div> : (
          <>
            {today && <div className="card-b small muted">Latest day {String(today.day).slice(0, 10)}: {today.calls} calls, {today.cost_usd === null ? "cost not listed" : usd(Number(today.cost_usd), 4)}.</div>}
            <div style={{ overflowX: "auto" }}>
              <table className="tbl">
                <thead><tr><th>User</th><th className="r">Calls</th><th className="r">Cost</th></tr></thead>
                <tbody>{usage.byUser.map((u: any) => <tr key={u.id}><td>{u.who ?? u.id.slice(0, 8)}</td><td className="r">{u.calls}</td><td className="r">{u.cost_usd === null ? "not listed" : usd(Number(u.cost_usd), 4)}</td></tr>)}</tbody>
              </table>
            </div>
          </>
        )}
      </div>

      <div className="toolbar"><input className="input" placeholder="Filter settings, e.g. royalty or limits" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter settings" /></div>
      {groups.map(([g, rows]) => (
        <div className="card" key={g}>
          <div className="card-h"><span className="card-t">{g}</span><span className="faint small">{rows.length}</span></div>
          <div>{rows.map((r) => <ConfigRow key={r.key} row={r} onSaved={load} />)}</div>
        </div>
      ))}

      <div className="card">
        <div className="card-h"><span className="card-t">Recent changes</span></div>
        {!cfg || cfg.audit.length === 0 ? <div className="empty small">No changes yet.</div> : (
          <div style={{ overflowX: "auto" }}>
            <table className="tbl">
              <thead><tr><th>Setting</th><th>From</th><th>To</th><th>By</th><th className="r">When</th></tr></thead>
              <tbody>{cfg.audit.slice(0, 30).map((a: any, i: number) => <tr key={i}><td>{a.key}</td><td className="faint">{JSON.stringify(a.old_value)}</td><td>{JSON.stringify(a.new_value)}</td><td>{a.username ?? "unknown"}</td><td className="r faint">{new Date(a.at).toLocaleString()}</td></tr>)}</tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
