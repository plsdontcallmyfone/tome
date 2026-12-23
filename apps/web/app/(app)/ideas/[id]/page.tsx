"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { api, pct, price } from "@/lib/api";
import { ITEM_LABEL, IdeaStatus } from "@/components/ideas";

export default function IdeaPage() {
  const { id } = useParams<{ id: string }>();
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => api(`/api/ideas/${id}`).then(setD).catch((e) => setErr(e.message));
  useEffect(() => { load(); const t = setInterval(load, 8000); return () => clearInterval(t); }, [id]);
  if (err) return <div className="page"><div className="err">{err}</div></div>;
  if (!d) return <div className="page faint">Loading</div>;
  const i = d.idea, b = i.body, pt = d.paper;
  const setVis = async (v: "public" | "private") => { await api(`/api/ideas/${id}/visibility`, { body: { visibility: v } }); load(); };
  const live = d.judges.filter((j: any) => j.items);
  return (
    <div className="page">
      <div className="faint small" style={{ marginBottom: 8 }}><Link href="/ideas" className="muted">Ideas</Link></div>
      <h1 className="h1">{i.title ?? "Untitled idea"}</h1>
      <p className="sub" style={{ marginBottom: 12 }}>{b.thesis}</p>
      <div className="idea-meta" style={{ marginBottom: 18 }}>
        <span className="muted small">{i.yours ? "Your idea" : `By ${i.author ?? "anon"}`}{d.authorRating ? `, rated ${d.authorRating.shown}` : ""}</span>
        <span className="chip">{b.direction}</span>
        {b.abstraction === "principle" && <span className="chip info">Principle</span>}
        <IdeaStatus r={{ status: i.status, resolved: Boolean(pt?.exit_at), excess_pct: pt?.excess_pct, market: pt?.market }} />
        {i.status === "merged" && <span className="chip">Merged into an earlier idea</span>}
        <span className="grow" />
        {i.yours && i.status !== "merged" && (
          <div className="seg" role="group" aria-label="Visibility">
            <button aria-pressed={i.visibility === "private"} onClick={() => setVis("private")}>Private</button>
            <button aria-pressed={i.visibility === "public"} onClick={() => setVis("public")}>Public</button>
          </div>
        )}
      </div>

      <div className="card">
        <div className="stats">
          <div><b>{i.s !== null ? Math.round(Number(i.s)) : "n/a"}</b><span>score</span></div>
          <div><b>{i.q !== null ? Math.round(Number(i.q)) : "n/a"}</b><span>judged quality</span></div>
          <div><b>{i.p !== null ? Math.round(Number(i.p)) : "pending"}</b><span>result</span></div>
          <div><b>{d.mergedCount}</b><span>later copies merged in</span></div>
        </div>
        <div className="card-b faint small" style={{ borderTop: "1px solid var(--line-soft)" }}>
          {i.p === null ? "The score is the judged quality until the paper trade resolves." : "The score blends judged quality with the paper trade result, leaning on the result."} Scored by {i.model_version ?? "tome-1"}, scorer {i.scorer_version ?? "pending"}.
        </div>
      </div>

      <div className="cols">
        <div>
          <div className="card">
            <div className="card-h"><span className="card-t grow">Judges</span><span className="faint small">0 to 4 per item</span></div>
            {live.length === 0 ? <div className="card-b faint">{i.status === "scoring" ? "The judges are reading it now." : "No judge returned a score."}</div> : (
              <div style={{ overflowX: "auto" }}>
                <table className="tbl">
                  <thead><tr><th>Item</th>{live.map((j: any) => <th key={j.judge} className="r">{j.judge.split("/")[1]?.split("-").slice(0, 2).join(" ")}{j.benched ? " (benched)" : ""}</th>)}<th className="r">Median</th></tr></thead>
                  <tbody>{d.items.map((k: string) => (
                    <tr key={k}><td>{ITEM_LABEL[k] ?? k}</td>{live.map((j: any) => <td key={j.judge} className={`r ${j.benched ? "faint" : ""}`}>{j.items[k]}</td>)}<td className="r"><strong>{i.q_items?.[k] ?? ""}</strong></td></tr>
                  ))}</tbody>
                </table>
              </div>
            )}
            {live.map((j: any) => j.rationale && <div key={j.judge} className="card-b small" style={{ borderTop: "1px solid var(--line-soft)" }}><span className="muted">{j.judge}</span><div className="quote">{j.rationale}</div></div>)}
            {d.judges.filter((j: any) => j.error).map((j: any) => <div key={j.judge} className="card-b small faint" style={{ borderTop: "1px solid var(--line-soft)" }}>{j.judge} did not answer: {j.error}</div>)}
          </div>

          <div className="card">
            <div className="card-h"><span className="card-t">How it works</span></div>
            <ol className="steps">{b.mechanism.map((m: any, k: number) => <li key={k}>{m.cause}, so {/^[A-Z][a-z]/.test(m.effect) ? m.effect.charAt(0).toLowerCase() + m.effect.slice(1) : m.effect}</li>)}</ol>
            {b.catalysts.length > 0 && (
              <div className="card-b" style={{ borderTop: "1px solid var(--line-soft)" }}>
                <div style={{ fontWeight: 600, marginBottom: 4 }}>Catalysts</div>
                {b.catalysts.map((c: any, k: number) => <div key={k} className="small">{c.desc}<span className="faint"> ({c.type.replace(/_/g, " ")}{c.date ? `, ${c.date}` : c.window ? `, ${c.window}` : ""})</span></div>)}
              </div>
            )}
          </div>
        </div>

        <div>
          <div className="card">
            <div className="card-h"><span className="card-t grow">Paper trade</span>{pt && <span className="faint small">{pt.side} {pt.market}</span>}</div>
            {pt ? (
              <dl className="kv card-b">
                <dt>Entry</dt><dd>{price(Number(pt.entry_px))}</dd>
                <dt>Stop</dt><dd>{pt.stop_px ? price(Number(pt.stop_px)) : "none (exits at the horizon)"}</dd>
                <dt>Target</dt><dd>{pt.target_px ? price(Number(pt.target_px)) : "none"}</dd>
                <dt>Horizon</dt><dd>{new Date(pt.horizon_at).toLocaleDateString()}</dd>
                <dt>Benchmark</dt><dd>{pt.bench_market === "none" ? "none" : pt.bench_market}</dd>
                {pt.exit_at && <><dt>Exit</dt><dd>{price(Number(pt.exit_px))} ({pt.exit_reason})</dd>
                  <dt>Return</dt><dd className={Number(pt.ret_pct) >= 0 ? "pos" : "neg"}>{pct(Number(pt.ret_pct), 2)}</dd>
                  <dt>Vs benchmark</dt><dd className={Number(pt.excess_pct) >= 0 ? "pos" : "neg"}>{pct(Number(pt.excess_pct), 2)}</dd></>}
              </dl>
            ) : <div className="card-b faint small">{d.cannotPaperTrade ? `No paper trade: ${d.cannotPaperTrade}.` : "Opens once the judges finish."}</div>}
          </div>

          <div className="card">
            <div className="card-h"><span className="card-t">Details</span></div>
            <dl className="kv card-b">
              <dt>Instruments</dt><dd>{b.instruments.map((x: any) => x.symbol).join(", ") || "none named"}</dd>
              <dt>Horizon</dt><dd>{b.horizonSecs ? `${+(b.horizonSecs / 86400).toFixed(1)} days` : "none given"}</dd>
              <dt>Wrong if</dt><dd>{[b.invalidation, b.invalidationPrice !== undefined ? price(b.invalidationPrice) : null, !b.invalidation && b.invalidationMovePct !== undefined ? `moves ${b.invalidationMovePct}% against it` : null].filter(Boolean).join(", ") || "not given"}</dd>
              <dt>Confidence</dt><dd>{b.confidenceStated ? `${Math.round(b.confidence * 100)}%` : "not stated"}</dd>
            </dl>
          </div>

          {(d.parents.length > 0 || d.children.length > 0) && (
            <div className="card">
              <div className="card-h"><span className="card-t">Related ideas</span></div>
              <div className="card-b small">
                {d.parents.map((p: any) => <div key={p.id}>Builds on <Link href={`/ideas/${p.id}`}>{p.title ?? "an earlier idea"}</Link></div>)}
                {d.children.map((p: any) => <div key={p.id}>Built on by <Link href={`/ideas/${p.id}`}>{p.title ?? "a later idea"}</Link></div>)}
              </div>
            </div>
          )}

          <div className="card">
            <div className="card-h"><span className="card-t">Timestamp proof</span></div>
            <div className="card-b small">
              {d.commit?.tx ? <>Its fingerprint is in batch {d.commit.batch}, written to Solana {d.commit.network} at slot {d.commit.slot}. <a href={`https://explorer.solana.com/tx/${d.commit.tx}?cluster=${d.commit.network}`} target="_blank" rel="noreferrer">View transaction</a></>
                : d.commit?.error ? <span className="faint">The memo for batch {d.commit.batch} failed: {d.commit.error}</span>
                : <span className="faint">Waiting for the next batch (written about once a minute).</span>}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
