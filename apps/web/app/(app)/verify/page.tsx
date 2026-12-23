"use client";
// Verify: anyone can check whether a receipt exists for a hash. No sign-in (see PUBLIC in
// components/shell.tsx). A dropped file is hashed here in the browser and never leaves the page; only
// hashes are sent. Each found receipt is then checked in the browser too: its root is recomputed from its
// own text, and the merkle path is walked to the root written in the Solana memo.
import { useCallback, useEffect, useRef, useState } from "react";
import { Logo } from "@tome/ui-chat";
import { apiBase } from "@/lib/api";
import { HASH, KIND_LABEL, REASON_LABEL, canHash, metadataRoot, pathLeadsTo, sha256Hex, shortHash, when } from "@/lib/receipts";
import "../data.css";

type Ev = { seq: number; reason: string; occurred_at: string; metadata_root: string };
type Anchor = { seq: number; anchor: string; ref: string; batch: string | null; explorer_url: string | null; proof: any; anchored_at: string };
type Receipt = { kind: string; anon_id: string; content_sha256: string; metadata_root: string; consent: { tos_version: string; privacy_policy_version: string }; created_at: string; withdrawn: boolean; metadata: Record<string, unknown>; events: Ev[]; anchors: Anchor[] };
type Result = { hash: string; found: boolean; matched: string | null; error?: string; receipts: Receipt[] };
type Checks = { rootOk: boolean; paths: Record<string, boolean> };

const key = (hash: string, i: number) => `${hash}:${i}`;

export default function VerifyPage() {
  const [text, setText] = useState("");
  const [files, setFiles] = useState<{ name: string; hash: string }[]>([]);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [results, setResults] = useState<Result[] | null>(null);
  const [checks, setChecks] = useState<Record<string, Checks>>({});
  const [max, setMax] = useState<number | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  // a hash can arrive in the link (the Data page links here)
  useEffect(() => {
    const h = new URLSearchParams(window.location.search).get("h");
    if (h && HASH.test(h)) setText(h);
  }, []);

  const lines = text.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);

  const addFiles = useCallback(async (list: FileList | null) => {
    if (!list?.length) return;
    setErr(null);
    if (!canHash()) { setErr("This browser cannot hash files on this address. Paste the hash instead."); return; }
    const added: { name: string; hash: string }[] = [];
    for (const f of Array.from(list)) added.push({ name: f.name, hash: await sha256Hex(await f.arrayBuffer()) });
    setFiles((cur) => [...cur, ...added]);
    setText((cur) => [cur.trim(), ...added.map((a) => a.hash)].filter(Boolean).join("\n"));
  }, []);

  const check = async () => {
    setBusy(true); setErr(null); setResults(null); setChecks({});
    try {
      const r = await fetch(apiBase() + "/api/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ hashes: lines }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        const m = typeof j.error === "string" ? j.error : "The check failed.";
        const cap = m.match(/At most (\d+)/);
        if (cap) setMax(Number(cap[1]));
        throw new Error(m);
      }
      const res = j.results as Result[];
      setResults(res);
      // re-derive what can be derived here, so the answer does not rest on tome's word alone
      if (canHash()) {
        const out: Record<string, Checks> = {};
        for (const x of res) for (let i = 0; i < x.receipts.length; i++) {
          const rec = x.receipts[i]!;
          const paths: Record<string, boolean> = {};
          for (const a of rec.anchors) {
            const ev = rec.events.find((e) => e.seq === a.seq);
            if (a.anchor === "solana" && ev && Array.isArray(a.proof?.path) && typeof a.proof?.root === "string") paths[`${a.anchor}:${a.seq}`] = await pathLeadsTo(ev.metadata_root.replace(/^sha256:/, ""), a.proof.path, a.proof.root);
          }
          out[key(x.hash, i)] = { rootOk: (await metadataRoot(rec.metadata)) === rec.metadata_root, paths };
        }
        setChecks(out);
      }
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  const found = results?.filter((r) => r.found).length ?? 0;
  return (
    <div className="vf">
      <header className="vf-bar">
        <a className="logo" href="/" aria-label="tome"><Logo /></a>
        <span>Verify</span>
        <a className="btn small" href="/chat">Open tome</a>
      </header>
      <main className="vf-main">
        <h1 className="h1">Verify a receipt</h1>
        <p className="sub">Every item tome learns from has a public receipt. Paste fingerprints here, or drop the file itself, to see whether a receipt exists, under which terms, and where it is anchored.</p>

        <div className="card">
          <div className="card-h"><span className="card-t grow">Fingerprints to check</span>{lines.length > 0 && <span className="faint small num">{lines.length}{max ? ` of ${max}` : ""}</span>}</div>
          <div className="vf-in">
            <textarea className="input" value={text} onChange={(e) => setText(e.target.value)} placeholder={"One sha256 hash per line.\nA content hash or a receipt root both work."} aria-label="Hashes, one per line" spellCheck={false} />
            <label className={`vf-drop${over ? " over" : ""}`}
              onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
              onDrop={(e) => { e.preventDefault(); setOver(false); void addFiles(e.dataTransfer.files); }}>
              <input ref={picker} type="file" multiple onChange={(e) => { void addFiles(e.target.files); e.target.value = ""; }} />
              <span>Drop a file here or choose one. It is hashed in this browser and never uploaded.</span>
            </label>
            {files.length > 0 && (
              <ul className="vf-files" aria-label="Hashed files">
                {files.map((f, i) => <li key={i}><b>{f.name}</b><span title={f.hash}>{shortHash(f.hash)}</span></li>)}
              </ul>
            )}
          </div>
          <div className="dt-act">
            <button className="btn primary" disabled={busy || lines.length === 0} onClick={check}>{busy ? "Checking" : "Check"}</button>
            {(text || files.length > 0) && <button className="btn" disabled={busy} onClick={() => { setText(""); setFiles([]); setResults(null); setErr(null); }}>Clear</button>}
            {err && <span className="err grow" role="alert">{err}</span>}
          </div>
        </div>

        {results && (
          <div className="card" aria-live="polite">
            <div className="card-h"><span className="card-t grow">Results</span><span className="faint small num">{found} of {results.length} found</span></div>
            {results.map((r, n) => (
              <div className="vf-res" key={n}>
                <div className="vf-head">
                  <b title={r.hash}>{shortHash(r.hash)}</b>
                  {r.error ? <span className="chip warn">Not a hash</span> : r.found ? <span className="chip good">Receipt found</span> : <span className="chip">No receipt</span>}
                  {r.found && <span className="faint small">{r.matched === "content" ? "matched as a content fingerprint" : "matched as a receipt root"}</span>}
                  {r.receipts.length > 1 && <span className="faint small">{r.receipts.length} receipts carry this fingerprint</span>}
                </div>
                {r.error && <div className="faint small">A fingerprint is 64 characters of 0-9 and a-f, with or without "sha256:" in front.</div>}
                {!r.error && !r.found && <div className="faint small">Nothing was registered under this fingerprint. If you hashed a file, it has to be the exact record, byte for byte.</div>}
                {r.receipts.map((rec, i) => <ReceiptView key={i} rec={rec} checks={checks[key(r.hash, i)]} />)}
              </div>
            ))}
          </div>
        )}

        <div className="card">
          <div className="card-h"><span className="card-t">What a receipt tells you</span></div>
          <div className="vf-explain">
            <div>
              <h3>It proves</h3>
              <ul>
                <li>This exact fingerprint was registered with tome at the time shown.</li>
                <li>It was registered under the terms version shown, by the pseudonymous contributor shown.</li>
                <li>What happened since: a payment credited, consent withdrawn, a correction. Events are added, never erased.</li>
                <li>Once anchored, the receipt cannot be changed or backdated without breaking the chain record.</li>
              </ul>
            </div>
            <div>
              <h3>It does not prove</h3>
              <ul>
                <li>Who owned the data, or that the contributor had the right to share it.</li>
                <li>What the data says. A receipt holds no content, amounts, addresses or names.</li>
                <li>That the data is good, true or original.</li>
                <li>Anything on a main network: receipts are anchored on Solana devnet, a test network, for now.</li>
              </ul>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}

function ReceiptView({ rec, checks }: { rec: Receipt; checks?: Checks }) {
  return (
    <div className="vf-rec">
      <div className="vf-head">
        <span className="chip info">{KIND_LABEL[rec.kind] ?? rec.kind}</span>
        {rec.withdrawn ? <span className="chip bad">Consent withdrawn</span> : <span className="chip good">Consent in force</span>}
        {checks && (checks.rootOk ? <span className="chip good">Root recomputed here</span> : <span className="chip bad">Root does not match</span>)}
      </div>
      <dl className="kv">
        <dt>Registered</dt><dd>{when(rec.created_at)}</dd>
        <dt>Contributor</dt><dd>{rec.anon_id}</dd>
        <dt>Terms</dt><dd>data terms {rec.consent.tos_version}, privacy notice {rec.consent.privacy_policy_version}</dd>
        <dt>Content</dt><dd title={rec.content_sha256}>{shortHash(rec.content_sha256)}</dd>
        <dt>Receipt root</dt><dd title={rec.metadata_root}>{shortHash(rec.metadata_root)}</dd>
      </dl>
      <div className="vf-h">Events</div>
      <ul className="vf-list">
        {rec.events.map((e) => <li key={e.seq}><span className="num">{e.seq}</span><span>{REASON_LABEL[e.reason] ?? e.reason}</span><span className="faint">{when(e.occurred_at)}</span></li>)}
      </ul>
      <div className="vf-h">Anchors</div>
      {rec.anchors.length === 0 ? <div className="faint small">Not anchored yet. Receipts are written to the chain in batches; check again in a few minutes.</div> : (
        <ul className="vf-list">
          {rec.anchors.map((a) => {
            const path = checks?.paths[`${a.anchor}:${a.seq}`];
            return (
              <li key={`${a.anchor}:${a.seq}`}>
                <span className="num">{a.seq}</span>
                <span>{a.anchor === "solana" ? "Solana devnet" : "Trace"}{a.batch ? `, batch ${a.batch}` : ""}</span>
                {a.explorer_url && <a href={a.explorer_url} target="_blank" rel="noreferrer">{a.anchor === "solana" ? "Open the memo" : "Open the record"}</a>}
                {path === true && <span className="chip good">Path checked here</span>}
                {path === false && <span className="chip bad">Path does not lead to the root</span>}
                {a.proof?.status === "conflict" && <span className="chip bad">Trace holds a different record</span>}
                {a.anchor === "solana" && typeof a.proof?.memo === "string" && <span className="faint" style={{ flexBasis: "100%" }}>The memo on chain should read {a.proof.memo.slice(0, a.proof.memo.lastIndexOf(":") + 1)}{shortHash(a.proof.root)}</span>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
