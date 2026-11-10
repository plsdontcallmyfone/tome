"use client";
// Keys: the trading keys tome may trade with (components/trade-keys.tsx), then the access keys and
// connected browsers that let the tome extension sign in as you. An access key is shown once, when it
// is made; the server keeps only its hash, so this page can list and revoke keys but never show one again.
import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { TradeKeys } from "@/components/trade-keys";
import "../keys.css";

type Token = { id: string; kind: "browser" | "key"; label: string; created_at: string; last_used_at: string | null };
type Access = { tokens: Token[]; maxKeys: number };

const day = (s: string) => new Date(s).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
const when = (s: string | null) => (s ? new Date(s).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "Never");

export default function KeysPage() {
  const [data, setData] = useState<Access | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => api<Access>("/api/access").then(setData).catch((e) => setErr((e as Error).message)), []);
  useEffect(() => { void load(); }, [load]);

  const revoke = async (id: string) => {
    setErr(null);
    try { await api(`/api/access/${id}/revoke`, { body: {} }); await load(); }
    catch (e) { setErr((e as Error).message); }
  };

  return (
    <div className="page keys">
      <h1 className="h1">Keys</h1>
      <p className="sub">The keys tome may trade with, and what can sign in as you. Switch off or remove anything you no longer use; it stops working at once.</p>
      {err && <p className="err" role="alert">{err}</p>}

      <TradeKeys />

      <AccessKeys rows={data?.tokens.filter((t) => t.kind === "key") ?? null} max={data?.maxKeys ?? null} onChange={load} onRevoke={revoke} onError={setErr} />
      <Browsers rows={data?.tokens.filter((t) => t.kind === "browser") ?? null} onRevoke={revoke} />
    </div>
  );
}

function Rows({ rows, first, onRevoke }: { rows: Token[]; first: string; onRevoke: (id: string) => Promise<void> }) {
  const [busy, setBusy] = useState<string | null>(null);
  return (
    <div style={{ overflowX: "auto" }}>
      <table className="tbl">
        <thead><tr><th>{first}</th><th className="hide-sm keys-created">Created</th><th className="keys-used">Last used</th><th aria-label="Revoke" /></tr></thead>
        <tbody>
          {rows.map((t) => (
            <tr key={t.id}>
              <td className="keys-label">{t.label}</td>
              <td className="hide-sm">{day(t.created_at)}</td>
              <td>{when(t.last_used_at)}</td>
              <td><button className="btn small danger" disabled={busy !== null} onClick={async () => { setBusy(t.id); await onRevoke(t.id); setBusy(null); }} aria-label={`Revoke ${t.label}`}>{busy === t.id ? "Revoking" : "Revoke"}</button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function AccessKeys({ rows, max, onChange, onRevoke, onError }: { rows: Token[] | null; max: number | null; onChange: () => Promise<unknown>; onRevoke: (id: string) => Promise<void>; onError: (e: string | null) => void }) {
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<{ id: string; token: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const full = rows !== null && max !== null && rows.length >= max;

  const create = async () => {
    setBusy(true); onError(null); setCopied(false);
    try { setMade(await api<{ id: string; token: string }>("/api/access", { body: { label: label.trim() } })); setLabel(""); await onChange(); }
    catch (e) { onError((e as Error).message); } finally { setBusy(false); }
  };
  const copy = async () => {
    if (!made) return;
    try { await navigator.clipboard.writeText(made.token); setCopied(true); }
    catch { onError("Could not copy. Select the key and copy it by hand."); }
  };
  // the shown key goes away with its row
  const shown = made && rows?.some((t) => t.id === made.id) ? made : null;

  return (
    <div className="card">
      <div className="card-h">
        <span className="card-t grow">Access keys</span>
        {rows !== null && max !== null && <span className="faint small keys-count">{rows.length} of {max}</span>}
      </div>
      {shown && (
        <div className="keys-new" role="status">
          <div className="keys-new-row">
            <span className="keys-token">{shown.token}</span>
            <button className="btn small" onClick={copy}>{copied ? "Copied" : "Copy"}</button>
          </div>
          <p>Shown once. Paste it into the tome extension under Use an access key.</p>
        </div>
      )}
      {rows === null ? <div className="empty small">Loading</div> : rows.length === 0 ? (
        <div className="empty small">No access keys. Make one to sign the tome extension in without opening this site from it.</div>
      ) : <Rows rows={rows} first="Label" onRevoke={onRevoke} />}
      <form className="keys-form" onSubmit={(e) => { e.preventDefault(); if (label.trim() && !busy && !full) void create(); }}>
        <input className="input" value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} placeholder="Label, for example Work laptop" aria-label="Label for the new key" />
        <button className="btn primary" disabled={!label.trim() || busy || full}>{busy ? "Creating" : "Create key"}</button>
      </form>
      {full && <div className="card-b faint small" style={{ paddingTop: 0 }}>You have the most keys allowed. Revoke one to make another.</div>}
    </div>
  );
}

function Browsers({ rows, onRevoke }: { rows: Token[] | null; onRevoke: (id: string) => Promise<void> }) {
  return (
    <div className="card">
      <div className="card-h"><span className="card-t">Connected browsers</span></div>
      {rows === null ? <div className="empty small">Loading</div> : rows.length === 0 ? (
        <div className="empty small">No browsers connected. Press Connect in the tome extension and approve it here.</div>
      ) : <Rows rows={rows} first="Browser" onRevoke={onRevoke} />}
    </div>
  );
}
