"use client";
// Trading keys (docs/VAULT.md V2): the signers tome knows about. Keys are kept on the user's device; the
// server holds only public data (address, kind, network, label, where the key lives). This page lists the
// registered signers, switches them on or off and removes them. The on-device import screen is V4.
import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";

type Kind = "hl_api" | "evm_pk" | "sol_pk";
type Key = {
  id: string; kind: Kind; label: string; network: string; address: string; main_address: string | null;
  enabled: boolean; created_at: string; last_used_at: string | null; trades: boolean; open_positions: number;
  location?: "extension" | "web" | null;
};
type Net = { id: string; name: string; trades: boolean };
type Data = { keys: Key[]; max: number; networks: Record<Kind, Net[]> };

const KIND: Record<Kind, string> = { hl_api: "Hyperliquid API key", evm_pk: "EVM private key", sol_pk: "Solana private key" };
const short = (a: string) => (a.length > 14 ? `${a.slice(0, 6)}...${a.slice(-4)}` : a);
const when = (s: string | null) => (s ? new Date(s).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "Never used");

export function TradeKeys() {
  const [data, setData] = useState<Data | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => api<Data>("/api/keys/trading").then((d) => { setData(d); setErr(null); }).catch((e) => setErr((e as Error).message)), []);
  useEffect(() => { void load(); }, [load]);
  const netName = (id: string) => Object.values(data?.networks ?? {}).flat().find((n) => n.id === id)?.name ?? id;

  return (
    <>
      <div className="card">
        <div className="card-h">
          <span className="card-t grow">Trading keys</span>
          {data && <span className="faint small keys-count">{data.keys.length} of {data.max}</span>}
        </div>
        {err && <p className="err tk-err" role="alert">{err}</p>}
        {data === null ? (!err && <div className="empty small">Loading</div>) : data.keys.length === 0 ? (
          <div className="empty small">No trading keys yet, so tome can only practice.</div>
        ) : data.keys.map((k) => <Row key={k.id} k={k} network={netName(k.network)} onChange={load} onError={setErr} />)}
      </div>
      <ImportNotice />
    </>
  );
}

function Row({ k, network, onChange, onError }: { k: Key; network: string; onChange: () => Promise<unknown>; onError: (e: string | null) => void }) {
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const act = async (path: string, body: unknown) => {
    setBusy(true); onError(null);
    try { await api(path, { body }); await onChange(); setConfirm(false); }
    catch (e) { onError((e as Error).message); } finally { setBusy(false); }
  };
  const positions = k.open_positions === 1 ? "1 live position" : `${k.open_positions} live positions`;
  return (
    <div className="tk-row">
      <div className="tk-main">
        <div className="tk-name">
          <span className="tk-label">{k.label}</span>
          {!k.trades && <span className="chip" title="tome knows this key and can switch it, but has no way to trade on this network yet">No trading on this network yet</span>}
        </div>
        <div className="tk-meta">{KIND[k.kind]} on {network}{k.location ? `, kept in ${k.location === "extension" ? "the extension" : "this web app"}` : ""}</div>
        <div className="tk-meta">
          <span title={k.address}>{k.kind === "hl_api" ? "API wallet " : ""}{short(k.address)}</span>
          {k.main_address && <span title={k.main_address}>, trades for {short(k.main_address)}</span>}
          <span className="tk-used">{when(k.last_used_at)}</span>
        </div>
        {k.open_positions > 0 && !k.enabled && <div className="tk-warn">tome opened {positions} with this key and cannot ask it to close {k.open_positions === 1 ? "it" : "them"} while the key is off.</div>}
      </div>
      {confirm ? (
        <div key="confirm" className="tk-side tk-confirm" role="group" aria-label={`Remove ${k.label}`}>
          <span className="small">{k.open_positions > 0 ? `Remove it? tome will not be able to ask for the close of ${positions} it opened.` : "Remove this key from tome?"}</span>
          <button className="btn small danger" disabled={busy} onClick={() => void act(`/api/keys/trading/${k.id}/remove`, {})}>{busy ? "Removing" : "Remove"}</button>
          <button className="btn small" disabled={busy} onClick={() => setConfirm(false)}>Keep</button>
        </div>
      ) : (
        <div key="side" className="tk-side">
          <span className={`tk-state${k.enabled ? " on" : ""}`}><i aria-hidden="true" />{k.enabled ? "On" : "Off"}</span>
          <button className="switch" role="switch" aria-checked={k.enabled} aria-label={`${k.label}: let tome trade with this key`} disabled={busy} onClick={() => void act(`/api/keys/trading/${k.id}/toggle`, { enabled: !k.enabled })} />
          <button className="btn small danger" disabled={busy} onClick={() => setConfirm(true)} aria-label={`Remove ${k.label}`}>Remove</button>
        </div>
      )}
    </div>
  );
}

/** The server no longer takes keys (docs/VAULT.md V2). The on-device import screen is a later phase. */
function ImportNotice() {
  return (
    <div className="card">
      <div className="card-h"><span className="card-t grow">Add a key</span><span className="faint small">Testnets only for now</span></div>
      <div className="card-b"><p className="small">Keys are now kept on your device. The import screen is being moved.</p></div>
    </div>
  );
}
