"use client";
// Trading keys (docs/KEYS.md N4): the keys tome may trade with. The user imports a key here, switches it
// on or off, and removes it. The secret is sent once, on import, and this page never gets it back: the
// server answers with the address it derived and nothing else.
import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";

type Kind = "hl_api" | "evm_pk" | "sol_pk";
type Key = {
  id: string; kind: Kind; label: string; network: string; address: string; main_address: string | null;
  enabled: boolean; created_at: string; last_used_at: string | null; trades: boolean; open_positions: number;
};
type Net = { id: string; name: string; trades: boolean };
type Data = { keys: Key[]; max: number; networks: Record<Kind, Net[]> };
type Verification = { status: "verified"; validUntil: string | null } | { status: "not_listed" } | { status: "not_verified" };

const KIND: Record<Kind, string> = { hl_api: "Hyperliquid API key", evm_pk: "EVM private key", sol_pk: "Solana private key" };
const KINDS: Kind[] = ["hl_api", "evm_pk", "sol_pk"];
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
          <div className="empty small">No trading keys yet, so tome can only practice. To make a Hyperliquid API wallet, open Hyperliquid, go to More, then API, and create one; then import its key below.</div>
        ) : data.keys.map((k) => <Row key={k.id} k={k} network={netName(k.network)} onChange={load} onError={setErr} />)}
      </div>
      <ImportForm data={data} onDone={load} />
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
          {!k.trades && <span className="chip" title="tome can store and switch this key, but has no way to trade on this network yet">No trading on this network yet</span>}
        </div>
        <div className="tk-meta">{KIND[k.kind]} on {network}</div>
        <div className="tk-meta">
          <span title={k.address}>{k.kind === "hl_api" ? "API wallet " : ""}{short(k.address)}</span>
          {k.main_address && <span title={k.main_address}>, trades for {short(k.main_address)}</span>}
          <span className="tk-used">{when(k.last_used_at)}</span>
        </div>
        {k.open_positions > 0 && !k.enabled && <div className="tk-warn">tome opened {positions} with this key and cannot close {k.open_positions === 1 ? "it" : "them"} while the key is off.</div>}
      </div>
      {confirm ? (
        <div key="confirm" className="tk-side tk-confirm" role="group" aria-label={`Remove ${k.label}`}>
          <span className="small">{k.open_positions > 0 ? `Remove it? tome will not be able to close ${positions} it opened.` : "Remove this key from tome?"}</span>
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

function ImportForm({ data, onDone }: { data: Data | null; onDone: () => Promise<unknown> }) {
  const [kind, setKind] = useState<Kind>("hl_api");
  const [label, setLabel] = useState("");
  const [network, setNetwork] = useState("");
  const [secret, setSecret] = useState("");
  const [main, setMain] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<{ label: string; address: string; verification?: Verification } | null>(null);

  const nets = data?.networks[kind] ?? [];
  // the chosen network must be one this kind allows; fall back to the first
  const net = nets.some((n) => n.id === network) ? network : nets[0]?.id ?? "";
  const full = data !== null && data.keys.length >= data.max;
  const missing = !label.trim() ? "Add a label." : !secret.trim() ? "Paste the key." : kind === "hl_api" && !/^0x[0-9a-fA-F]{40}$/.test(main.trim()) ? "Enter the Hyperliquid account address (0x and 40 characters)." : null;
  const blocked = full ? `You have the most trading keys allowed (${data!.max}). Remove one to import another.` : data !== null && nets.length === 0 ? `Importing a ${KIND[kind]} is switched off right now.` : null;

  const submit = async () => {
    setBusy(true); setErr(null); setDone(null);
    try {
      const r = await api<{ key: Key; verification?: Verification }>("/api/keys/trading", { body: { kind, label: label.trim(), network: net, secret: secret.trim(), ...(kind === "hl_api" ? { mainAddress: main.trim() } : {}) } });
      setDone({ label: r.key.label, address: r.key.address, verification: r.verification });
      setLabel(""); setMain("");
      await onDone();
    } catch (e) { setErr((e as Error).message); }
    // the pasted key leaves the page whether or not the import worked
    finally { setSecret(""); setShow(false); setBusy(false); }
  };

  return (
    <form className="card" autoComplete="off" onSubmit={(e) => { e.preventDefault(); if (!missing && !blocked && !busy) void submit(); }}>
      <div className="card-h"><span className="card-t grow">Import a key</span><span className="faint small">Testnets only for now</span></div>
      <div className="card-b tk-form">
        <div className="tk-field tk-wide">
          <span id="tk-kind">Kind of key</span>
          <div className="tk-kinds" role="group" aria-labelledby="tk-kind">
            {KINDS.map((x) => <button key={x} type="button" className="btn small" aria-pressed={kind === x} onClick={() => { setKind(x); setErr(null); }}>{KIND[x]}</button>)}
          </div>
        </div>
        <label className="tk-field"><span>Label</span>
          <input className="input" value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} placeholder="For example Main testnet account" />
        </label>
        <label className="tk-field"><span>Network</span>
          <select className="input" value={net} onChange={(e) => setNetwork(e.target.value)} disabled={nets.length < 2}>
            {nets.length === 0 && <option value="">None available</option>}
            {nets.map((n) => <option key={n.id} value={n.id}>{n.name}{n.trades ? "" : " (stored only, no trading yet)"}</option>)}
          </select>
        </label>
        {kind === "hl_api" && (
          <label className="tk-field tk-wide"><span>Your Hyperliquid account address (the account the API wallet trades for)</span>
            <input className="input" value={main} onChange={(e) => setMain(e.target.value)} placeholder="0x..." spellCheck={false} autoCapitalize="off" />
          </label>
        )}
        <div className="tk-field tk-wide">
          <label htmlFor="tk-secret">{kind === "hl_api" ? "API wallet private key" : kind === "evm_pk" ? "Private key (64 hex characters)" : "Secret key (base58, or the list of numbers from a key file)"}</label>
          <div className="tk-secret">
            <input id="tk-secret" className="input" type={show ? "text" : "password"} value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="new-password" spellCheck={false} autoCapitalize="off" data-1p-ignore data-lpignore="true" />
            <button type="button" className="btn" aria-pressed={show} onClick={() => setShow((s) => !s)}>{show ? "Hide" : "Show"}</button>
          </div>
        </div>
        <ul className="tk-notes tk-wide">
          <li><b>What tome can do with it:</b> place and close trades, each one only after you approve it.</li>
          <li><b>What it cannot do:</b> send or withdraw. tome has no code that moves funds out, and its model never sees the key.</li>
          <li>The key is stored encrypted on tome's server, so tome can sign the trades you approve. Remove it here and the stored copy is deleted.</li>
          <li>A Hyperliquid API key is the safer choice: Hyperliquid itself does not let an API wallet withdraw. A private key controls the whole wallet, so import one only for a wallet you use for this.</li>
          <li>Only testnet keys are accepted for now. A new key starts switched off.</li>
        </ul>
        <div className="tk-actions tk-wide">
          <button className="btn primary" disabled={Boolean(missing || blocked) || busy}>{busy ? "Importing" : "Import key"}</button>
          {(blocked || (missing && (label || secret || main))) && <span className="faint small">{blocked ?? missing}</span>}
        </div>
        {err && <p className="err tk-wide" role="alert">{err}</p>}
        {done && (
          <p className="tk-done tk-wide" role="status">
            Imported {done.label} ({short(done.address)}). It is off: switch it on above when you want tome to trade with it.
            {done.verification?.status === "verified" && ` Hyperliquid lists this API wallet for your account${done.verification.validUntil ? `, valid until ${new Date(done.verification.validUntil).toLocaleDateString()}` : ""}.`}
            {done.verification?.status === "not_listed" && " Hyperliquid does not list this API wallet for that account, so its orders will be rejected until you approve it there (More, then API)."}
            {done.verification?.status === "not_verified" && " Not verified: Hyperliquid could not be reached to check that this API wallet is approved for your account."}
          </p>
        )}
      </div>
    </form>
  );
}
