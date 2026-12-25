"use client";
// Data: the one consent ("Teach tome") with the terms it is given under, and every public receipt
// written for this user. Counts and rows come from the API; nothing here is estimated.
import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { KIND_LABEL, REASON_LABEL, shortHash, when, whenShort } from "@/lib/receipts";
import "../data.css";

type Terms = { kind: string; version: string; hash: string; uri: string; body: string; effective_at: string; draft: boolean };
type State = { terms: { tos: Terms; privacy: Terms }; consent: { active: boolean; tos_version: string; privacy_version: string; accepted_at: string; withdrawn_at: string | null } | null; current: boolean };
type Row = { id: string; kind: string; content_sha256: string; metadata_root: string; seq: number; created_at: string; withdrawn: boolean; last_event: { reason: string; occurred_at: string }; anchors: { anchor: string; seq: number; ref: string; batch: string | null; explorer_url: string | null; current: boolean }[] };
type List = { receipts: Row[]; next: string | null; counts: Record<string, number>; total: number; waiting: number };

const KINDS: [string, string][] = [["idea", "Ideas"], ["trade", "Trades"], ["decision", "Decisions"], ["feedback", "Feedback"], ["activity", "Companion activity"]];

export default function DataPage() {
  const [state, setState] = useState<State | null>(null);
  const [list, setList] = useState<List | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const loadList = useCallback(() => api<List>("/api/receipts").then(setList).catch((e) => setErr((e as Error).message)), []);
  const load = useCallback(() => { api<State>("/api/consent").then(setState).catch((e) => setErr((e as Error).message)); void loadList(); }, [loadList]);
  useEffect(() => { load(); }, [load]);

  const more = async () => {
    if (!list?.next) return;
    try {
      const n = await api<List>(`/api/receipts?before=${encodeURIComponent(list.next)}`);
      setList({ ...n, receipts: [...list.receipts, ...n.receipts] });
    } catch (e) { setErr((e as Error).message); }
  };

  return (
    <div className="page dt">
      <h1 className="h1">Data</h1>
      <p className="sub">What tome may learn from, on what terms, and the public receipt of every item it used. You decide, and you can change your mind.</p>
      {err && <p className="err" role="alert">{err}</p>}

      <Consent state={state} receipts={list?.total ?? null} onChange={(s) => { setState(s); void loadList(); }} onError={setErr} />

      <div className="card">
        <div className="card-h">
          <span className="card-t grow">Receipts</span>
          {list && list.total > 0 && <span className="faint small num">{list.waiting > 0 ? `${list.waiting} waiting to be anchored` : "all anchored"}</span>}
        </div>
        <div className="dt-counts">
          {KINDS.map(([k, label]) => <div className="dt-count" key={k}><b>{list ? (list.counts[k] ?? 0) : ""}</b><span>{label}</span></div>)}
        </div>
      </div>

      <div className="card">
        <div className="card-h"><span className="card-t grow">Your receipts</span><a className="btn small" href="/verify" style={{ textDecoration: "none" }}>Public verify page</a></div>
        {list === null ? <div className="empty small">Loading</div> : list.receipts.length === 0 ? (
          <div className="empty small">No receipts yet. One is written each time tome uses an idea you saved or a trade from an address you proved, while Teach tome is on.</div>
        ) : (
          <>
            <div style={{ overflowX: "auto" }}>
              <table className="tbl">
                <thead><tr><th>Kind</th><th className="hide-sm">Registered</th><th>Fingerprint</th><th>Anchored</th><th className="hide-sm">Last event</th></tr></thead>
                <tbody>{list.receipts.map((r) => <ReceiptRow key={r.id} r={r} onError={setErr} />)}</tbody>
              </table>
            </div>
            {list.next && <div className="dt-more"><button className="btn small" onClick={more}>Older receipts</button></div>}
          </>
        )}
      </div>
    </div>
  );
}

function ReceiptRow({ r, onError }: { r: Row; onError: (e: string | null) => void }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(r.content_sha256); setCopied(true); setTimeout(() => setCopied(false), 1500); }
    catch { onError("Could not copy. Open the receipt on the verify page and copy it there."); }
  };
  const sol = r.anchors.find((a) => a.anchor === "solana");
  const trace = r.anchors.find((a) => a.anchor === "trace");
  return (
    <tr>
      <td>{KIND_LABEL[r.kind] ?? r.kind}</td>
      <td className="hide-sm dt-nw" title={when(r.created_at)}>{whenShort(r.created_at)}</td>
      <td>
        <span className="dt-hash">
          <a href={`/verify?h=${r.content_sha256}`} title={r.content_sha256}>{shortHash(r.content_sha256)}</a>
          <button className="btn small" onClick={copy} aria-label="Copy the fingerprint">{copied ? "Copied" : "Copy"}</button>
        </span>
      </td>
      <td className="dt-nw">
        {r.anchors.length === 0 ? <span className="faint">Waiting</span> : (
          <span className="row" style={{ flexWrap: "wrap", gap: "4px 10px" }}>
            {sol && (sol.explorer_url ? <a href={sol.explorer_url} target="_blank" rel="noreferrer">Solana devnet</a> : <span>Solana devnet</span>)}
            {trace && (trace.explorer_url ? <a href={trace.explorer_url} target="_blank" rel="noreferrer">Trace</a> : <span>Trace</span>)}
            {r.anchors.some((a) => !a.current) && <span className="faint small">latest event waiting</span>}
          </span>
        )}
      </td>
      <td className="hide-sm">{r.withdrawn ? <span className="chip bad">Consent withdrawn</span> : (REASON_LABEL[r.last_event.reason] ?? r.last_event.reason)} <span className="faint small dt-nw">{whenShort(r.last_event.occurred_at)}</span></td>
    </tr>
  );
}

function Consent({ state, receipts, onChange, onError }: { state: State | null; receipts: number | null; onChange: (s: State) => void; onError: (e: string | null) => void }) {
  const [doc, setDoc] = useState<"tos" | "privacy">("tos");
  const [ask, setAsk] = useState<"accept" | "withdraw" | null>(null);
  const [busy, setBusy] = useState(false);
  if (!state) return <div className="card"><div className="card-h"><span className="card-t">Teach tome</span></div><div className="empty small">Loading</div></div>;
  const t = state.terms[doc];
  const on = Boolean(state.consent?.active);
  const draft = state.terms.tos.draft || state.terms.privacy.draft;
  // on, but the terms changed since: the acceptance stands for the old text and the new one is offered
  const stale = on && !state.current;

  const run = async (what: "accept" | "withdraw") => {
    setBusy(true); onError(null);
    try {
      const s = what === "accept"
        ? await api<State>("/api/consent/accept", { body: { tos_version: state.terms.tos.version, privacy_version: state.terms.privacy.version } })
        : await api<State>("/api/consent/withdraw", { body: {} });
      onChange(s); setAsk(null);
    } catch (e) { onError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <div className="card">
      <div className="card-h">
        <span className="card-t">Teach tome</span>
        {draft && <span className="chip warn">Draft terms</span>}
        <span className="grow" />
        <span className={`dt-state${on ? " on" : ""}`}><i />{on ? "On" : "Off"}</span>
      </div>
      <div className="dt-lead">
        {on
          ? <>You accepted data terms {state.consent!.tos_version} and privacy notice {state.consent!.privacy_version} on {when(state.consent!.accepted_at)}.{stale ? " The terms have changed since; read the current text below." : ""}</>
          : state.consent?.withdrawn_at
            ? <>You withdrew on {when(state.consent.withdrawn_at)}. Nothing of yours is used. You can accept again at any time.</>
            : <>Off. Nothing of yours is used to improve tome's models, and no receipts are written.</>}
        {draft && <> This text is a draft that the owner has not approved yet; if it changes you will be asked again.</>}
      </div>
      <div className="dt-tabs">
        <div className="seg" role="tablist" aria-label="Document">
          <button role="tab" aria-selected={doc === "tos"} aria-pressed={doc === "tos"} onClick={() => setDoc("tos")}>Data terms</button>
          <button role="tab" aria-selected={doc === "privacy"} aria-pressed={doc === "privacy"} onClick={() => setDoc("privacy")}>Privacy notice</button>
        </div>
        <span className="faint small" title={t.hash}>Version {t.version}, fingerprint {shortHash(t.hash)}</span>
      </div>
      <pre className="dt-terms" tabIndex={0} aria-label={doc === "tos" ? "Data terms" : "Privacy notice"}>{t.body}</pre>

      {ask === "accept" && (
        <div className="dt-confirm" role="group" aria-label="Confirm accepting">
          <ul>
            <li><b>From now on</b> tome may learn from ideas you publish or save, trading history from addresses you proved, your approve and reject decisions, and your feedback.</li>
            <li><b>The tome companion</b> (the extension), on sites you allowed it to see, also collects sampled mouse position and the kind of thing under it (a price, a chart, an order form), the site, page path and title, the trading pairs on the page and time on page, for training and the weekly rewards pool. Never keystrokes, field values, private fields, page text or cookies. Pause it in the side panel at any time. <a href="/incentives" target="_blank" rel="noreferrer">How it works</a></li>
            <li><b>A public receipt</b> is written for each item: a fingerprint, its type, a pseudonymous id, the terms version and timestamps. Never content, amounts, addresses or names.</li>
            <li><b>Receipts cannot be erased</b> once anchored. You can withdraw at any time, which marks them and stops future use.</li>
          </ul>
          <div className="row">
            <button className="btn primary" disabled={busy} onClick={() => run("accept")}>{busy ? "Saving" : `Accept version ${state.terms.tos.version}`}</button>
            <button className="btn" disabled={busy} onClick={() => setAsk(null)}>Cancel</button>
          </div>
        </div>
      )}
      {ask === "withdraw" && (
        <div className="dt-confirm" role="group" aria-label="Confirm withdrawing">
          <ul>
            <li><b>All future use stops</b> at once: your chats are no longer read for ideas and your trades no longer feed the shared models.</li>
            <li><b>A public "withdrawn" event</b> is added to {receipts === null ? "each of your receipts" : receipts === 0 ? "your receipts (you have none yet)" : receipts === 1 ? "your 1 receipt" : `each of your ${receipts} receipts`}. Receipts are marked, not erased.</li>
            <li><b>Models already fitted</b> with your data before now are not recomputed.</li>
          </ul>
          <div className="row">
            <button className="btn danger" disabled={busy} onClick={() => run("withdraw")}>{busy ? "Withdrawing" : "Withdraw consent"}</button>
            <button className="btn" disabled={busy} onClick={() => setAsk(null)}>Keep it on</button>
          </div>
        </div>
      )}
      {ask === null && (
        <div className="dt-act">
          {(!on || stale) && <button className="btn primary" onClick={() => setAsk("accept")}>{stale ? "Accept the current terms" : "Accept"}</button>}
          {on && <button className="btn danger" onClick={() => setAsk("withdraw")}>Withdraw</button>}
          <span className="grow">{on ? "Withdrawing stops all future use and marks your receipts." : "Read both documents first. You will be shown what accepting does before anything is saved."}</span>
        </div>
      )}
    </div>
  );
}
