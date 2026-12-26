"use client";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, price } from "@/lib/api";
import { HoldButton } from "@/components/cards";
import { AgentForm, AgentStatus, pnlClass, signedUsd } from "@/components/agents";
import "../../agents.css";

const OUTCOME: Record<string, { label: string; cls: string }> = {
  opened: { label: "Opened", cls: "good" },
  asked: { label: "Asked you", cls: "info" },
  closed: { label: "Closed", cls: "info" },
  none: { label: "No trade", cls: "" },
  refused: { label: "Refused by the checks", cls: "warn" },
  skipped: { label: "Skipped", cls: "" },
  halted: { label: "Halted", cls: "bad" },
  error: { label: "Error", cls: "bad" },
};
const when = (s: string) => new Date(s).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

export default function AgentPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const load = () => api(`/api/agents/${id}`).then(setD).catch((e) => setErr(e.message));
  useEffect(() => { load(); const t = setInterval(load, 6000); return () => clearInterval(t); }, [id]);
  if (err && !d) return <div className="page"><div className="err">{err}</div></div>;
  if (!d) return <div className="page faint">Loading</div>;
  const a = d.agent, pnl = a.pnl;
  const act = async (what: string, body: unknown = {}) => {
    setBusy(what); setNote(null); setErr(null);
    try {
      const r: any = await api(`/api/agents/${id}/${what}`, { body });
      if (what === "delete") { router.push("/agents"); return; }
      if (what === "tick") setNote(`${OUTCOME[r.outcome]?.label ?? r.outcome}: ${r.detail}`);
      if (what === "stop" && r.closed?.length) setNote(r.closed.join("; "));
      await load();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  };
  const open = d.positions.filter((p: any) => !p.closed_at);
  const traded = pnl.open + pnl.closed > 0;
  const title = (ideaId: string) => d.ideaTitles[ideaId] ?? "an idea";
  return (
    <div className="page">
      <div className="faint small" style={{ marginBottom: 8 }}><Link href="/agents" className="muted">Agents</Link></div>
      <div className="row" style={{ alignItems: "flex-start", flexWrap: "wrap" }}>
        <div className="grow" style={{ minWidth: 220 }}>
          <h1 className="h1">{a.name}</h1>
          <p className="sub" style={{ marginBottom: 12 }}>{a.markets.join(", ")} on {a.venue === "solana" ? "Solana" : "Hyperliquid"}, {a.mode === "live" ? "live, asks you before every trade" : "alerts only"}</p>
        </div>
        <div className="head-actions">
          <AgentStatus status={a.status} mode={a.mode} />
          {a.status === "running" ? (
            <>
              <button className="btn" disabled={busy !== null} onClick={() => act("tick")}>{busy === "tick" ? "Thinking" : "Think now"}</button>
              <HoldButton onHold={() => act("stop", { close: true })}>Hold to stop and close</HoldButton>
            </>
          ) : (
            <>
              <button className="btn primary" disabled={busy !== null} onClick={() => act("start")}>{a.status === "halted" ? "Start again" : "Start"}</button>
              <button className="btn" disabled={busy !== null} onClick={() => setEditing(!editing)}>Edit</button>
              <HoldButton onHold={() => act("delete")}>Hold to delete</HoldButton>
            </>
          )}
        </div>
      </div>
      {a.haltedReason && <p className="err" role="alert">Halted: {a.haltedReason}. Its positions were closed. Starting again measures the drawdown from now.</p>}
      {err && <p className="err" role="alert">{err}</p>}
      {note && <p className="muted small">{note}</p>}
      {editing && a.status !== "running" && (
        <div style={{ marginBottom: 16 }}><AgentForm agent={a} defaults={d.defaults} onCancel={() => setEditing(false)} onSaved={() => { setEditing(false); load(); }} /></div>
      )}

      <div className="card">
        <div className="stats">
          <div><b>${a.budgetUsd.toLocaleString("en-US")}</b><span>Budget</span></div>
          <div><b className={traded ? pnlClass(pnl.totalUsd) : "faint"}>{traded ? signedUsd(pnl.totalUsd) : "None yet"}</b><span>Profit and loss, all time</span></div>
          <div><b className={traded ? pnlClass(pnl.dayUsd) : "faint"}>{traded ? signedUsd(pnl.dayUsd) : "None yet"}</b><span>Today (halts at -${((a.budgetUsd * a.risk.dailyLossPct) / 100).toLocaleString("en-US")})</span></div>
          <div><b>{pnl.open}</b><span>Open, {pnl.closed} closed{pnl.unpriced ? `, ${pnl.unpriced} without a price right now` : ""}</span></div>
        </div>
      </div>

      <div className="cols">
        <div>
          <div className="card">
            <div className="card-h"><span className="card-t">Decisions</span><span className="faint small grow">Every {Math.round(a.tickSecs / 60)} min{a.lastTickAt ? "" : " once started"}</span><span className="faint small">{d.callsToday} of {d.defaults.dailyModelCalls} model calls today</span></div>
            {d.ticks.length === 0 && <div className="empty small">No decisions yet. Start the agent and it will think on its schedule, or press Think now.</div>}
            {d.ticks.map((t: any) => {
              const o = OUTCOME[t.outcome] ?? { label: t.outcome, cls: "" };
              const failed = (t.checks ?? []).filter((c: any) => !c.ok);
              const adjusted = (t.checks ?? []).filter((c: any) => c.ok && (c.check === "risk" || c.check === "budget") && /cut/i.test(c.note));
              const dec = t.decision;
              return (
                <div key={t.id} className="tick">
                  <div className="tick-h">
                    <span className={`chip ${o.cls}`}>{o.label}</span>
                    {dec && dec.action !== "none" && <span className="small muted">{dec.action === "open" ? `${dec.side ?? "buy"} ${dec.market}` : `close ${dec.market}`}{dec.action === "open" && dec.leverage ? `, ${dec.leverage}x` : ""}{dec.action === "open" && dec.stopPct ? `, ${dec.stopPct}% stop` : ""}</span>}
                    <span className="grow" /><span className="faint small num">{when(t.at)}</span>
                  </div>
                  <p>{dec?.thesis && t.outcome !== "refused" ? dec.thesis : t.detail}</p>
                  {t.outcome === "opened" && <p className="faint small">{String(t.detail).split(". ")[0]}.</p>}
                  {t.outcome === "refused" && dec?.thesis && <p className="faint small">What it wanted: {dec.thesis}</p>}
                  {(t.cites ?? []).length > 0 && (
                    <div className="idea-meta" style={{ marginTop: 0 }}>
                      <span className="faint small">Ideas it used:</span>
                      {t.cites.map((c: any) => <Link key={c.ideaId} className="chip info" href={`/ideas/${c.ideaId}`}>{title(c.ideaId)}, {Math.round(c.w * 100)}%</Link>)}
                    </div>
                  )}
                  {(failed.length > 0 || adjusted.length > 0) && (
                    <ul>
                      {adjusted.map((c: any, i: number) => <li key={`a${i}`}>{c.note}</li>)}
                      {failed.map((c: any, i: number) => <li key={`f${i}`} className={t.outcome === "refused" ? "no" : ""}>{c.note}</li>)}
                    </ul>
                  )}
                  {(t.retrieved ?? []).length > 0 && <span className="faint small">Saw {t.retrieved.length} {t.retrieved.length === 1 ? "idea" : "ideas"} this time.</span>}
                </div>
              );
            })}
          </div>
        </div>
        <div>
          <div className="card">
            <div className="card-h"><span className="card-t">Brief</span></div>
            <div className="card-b" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{a.brief}</div>
          </div>
          <div className="card">
            <div className="card-h"><span className="card-t">Limits</span></div>
            <dl className="kv card-b" style={{ margin: 0 }}>
              <dt>Risk per trade</dt><dd>{a.risk.perTradePct}% of budget (${((a.budgetUsd * a.risk.perTradePct) / 100).toLocaleString("en-US")} at the stop)</dd>
              <dt>Daily loss halt</dt><dd>{a.risk.dailyLossPct}%</dd>
              <dt>Drawdown halt</dt><dd>{a.risk.maxDrawdownPct}% below its best</dd>
              <dt>Max leverage</dt><dd>{a.maxLeverage}x</dd>
              <dt>Ideas</dt><dd>{a.useIdeaPool ? `Reads tome ideas, ${a.royaltyBps / 100}% of profit to ideas it used` : "Not used"}</dd>
            </dl>
          </div>
          <div className="card">
            <div className="card-h"><span className="card-t">Positions</span><span className="faint small grow">{open.length} open</span></div>
            {d.positions.length === 0 ? <div className="empty small">No positions yet.</div> : (
              <div style={{ overflowX: "auto" }}>
                <table className="tbl">
                  <thead><tr><th>Market</th><th className="r">Entry</th><th className="r">Stop</th><th className="r">Result</th></tr></thead>
                  <tbody>
                    {d.positions.slice(0, 20).map((p: any) => (
                      <tr key={p.id}>
                        <td>{p.side} {p.market}</td>
                        <td className="r">{price(Number(p.entry_px))}</td>
                        <td className="r">{p.stop_px === null ? "none" : price(Number(p.stop_px))}</td>
                        <td className={`r ${p.closed_at && p.pnl_usd !== null ? pnlClass(Number(p.pnl_usd)) : ""}`}>{p.closed_at ? (p.pnl_usd === null ? "closed" : signedUsd(Number(p.pnl_usd))) : "open"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
