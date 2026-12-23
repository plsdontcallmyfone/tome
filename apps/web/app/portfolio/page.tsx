"use client";
// Everything the account holds and did, across strategies and one-off trades (docs/WIDGETS.md, Portfolio).
// Practice and live are separate books: the switch picks one, they are never added together.
import Link from "next/link";
import { useEffect, useState } from "react";
import { api, price, usd } from "@/lib/api";
import { refreshBalance, usePracticeBalance } from "@tome/ui-chat";
import { PnlLine, ago, signed } from "@/components/strategy-side";
import "../workflow.css";

type Mode = "practice" | "live";
type Open = { id: string; strategyId: string | null; strategyName: string | null; market: string; side: string; size: number; entryPx: number; stopPx: number | null; targetPx: number | null; markPx: number | null; unrealisedUsd: number | null; openedAt: string };
type Act = { kind: "order" | "request"; id: string; request_kind?: string; market: string; side: string | null; size_usd: number | null; leverage: number | null; status: string; fill_px?: number | null; reason?: string | null; at: string; strategyId: string | null; strategyName: string | null };
type Book = { mode: Mode; realisedUsd: number; unrealisedUsd: number | null; closed: number; points: [number, number][]; open: Open[]; activity: Act[] };

export default function PortfolioPage() {
  const [mode, setMode] = useState<Mode>("practice");
  const [b, setB] = useState<Book | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const { balance } = usePracticeBalance();
  useEffect(() => {
    let on = true;
    const load = () => api<Book>(`/api/portfolio?mode=${mode}`).then((r) => { if (on) { setB(r); setErr(null); } }).catch((e) => { if (on) setErr((e as Error).message); });
    load(); const t = setInterval(load, 10000);
    return () => { on = false; clearInterval(t); };
  }, [mode, tick]);
  useEffect(() => { setB(null); }, [mode]);
  const total = b ? b.realisedUsd + (b.unrealisedUsd ?? 0) : null;
  const from = (s: { strategyId: string | null; strategyName: string | null }) => s.strategyId ? <Link href={`/strategies/${s.strategyId}`}>{s.strategyName ?? "Strategy"}</Link> : <span>One-off trade</span>;
  return (
    <div className="page">
      <div className="row" style={{ alignItems: "baseline" }}>
        <h1 className="h1 grow">Portfolio</h1>
        <span className="seg" role="group" aria-label="Money">
          {(["practice", "live"] as const).map((m) => <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)}>{m === "practice" ? "Practice" : "Live"}</button>)}
        </span>
      </div>
      <p className="sub">{mode === "practice" ? "Pretend money at real prices." : "Your own account on the test network."} Everything across your strategies and one-off trades.</p>
      {err && <p className="err">{err}</p>}
      {!b ? !err && <p className="faint">Loading.</p> : (
        <div className="stack" style={{ gap: 16 }}>
          {mode === "practice" ? <PracticeCash balance={balance} onReset={() => { refreshBalance(); setTick((x) => x + 1); }} /> : null}
          <div className="card">
            <div className="card-h"><span className="card-t grow">Result</span></div>
            <div className="card-b ss-pnl">
              <div className="ss-total"><span className={`num ${total! > 0 ? "pos" : total! < 0 ? "neg" : ""}`}>{total === 0 ? usd(0) : signed(total!)}</span><span className="faint small">{mode === "practice" ? "pretend money" : "testnet"}</span></div>
              <dl className="kv">
                <dt>Closed trades</dt><dd>{signed(b.realisedUsd)} over {b.closed}</dd>
                <dt>Open now</dt><dd>{b.open.length === 0 ? "nothing open" : b.unrealisedUsd === null ? `${b.open.length} open, no live price for some` : `${signed(b.unrealisedUsd)} on ${b.open.length}`}</dd>
              </dl>
              {b.points.length === 0 ? <div className="ss-none faint small">No closed trades in {mode} yet, so there is no line to draw.</div> : <PnlLine points={b.points} from={b.points[0]![0]} />}
            </div>
          </div>
          <div className="card">
            <div className="card-h"><span className="card-t grow">Open positions</span><span className="faint small">{b.open.length}</span></div>
            {b.open.length === 0 ? <div className="card-b faint small">Nothing open.</div> : (
              <div style={{ overflowX: "auto" }}>
                <table className="tbl">
                  <thead><tr><th>Position</th><th>From</th><th className="r">Entry</th><th className="r">Now</th><th className="r hide-sm">Stop / target</th><th className="r">Result</th></tr></thead>
                  <tbody>{b.open.map((p) => (
                    <tr key={p.id}>
                      <td>{p.side === "short" ? "Short" : p.side === "long" ? "Long" : p.side} {p.market}</td>
                      <td className="small">{from(p)}</td>
                      <td className="r">{price(p.entryPx)}</td>
                      <td className="r">{p.markPx === null ? <span className="faint">no price</span> : price(p.markPx)}</td>
                      <td className="r hide-sm faint">{p.stopPx ? price(p.stopPx) : "none"} / {p.targetPx ? price(p.targetPx) : "none"}</td>
                      <td className={`r ${p.unrealisedUsd === null ? "" : p.unrealisedUsd >= 0 ? "pos" : "neg"}`}>{p.unrealisedUsd === null ? "n/a" : signed(p.unrealisedUsd)}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            )}
          </div>
          <div className="card">
            <div className="card-h"><span className="card-t grow">Transactions</span></div>
            {b.activity.length === 0 ? <div className="card-b faint small">Nothing yet. Requests and fills show up here.</div> : (
              <div className="ss-list">
                {b.activity.map((a) => (
                  <div key={a.kind + a.id} className="ss-row">
                    <div className="row">
                      <b className="grow">{a.kind === "request" ? (a.request_kind === "close" ? "Asked to close" : "Asked to open") : "Order,"} {a.side ?? ""} {a.market}</b>
                      <span className={`chip ${a.status === "filled" || a.status === "executed" ? "good" : a.status === "practice" ? "info" : a.status === "pending" || a.status === "approved" || a.status === "sent" ? "warn" : a.status === "failed" || a.status === "rejected" ? "bad" : ""}`}>{a.status === "practice" ? "Practice fill" : a.status[0]!.toUpperCase() + a.status.slice(1)}</span>
                    </div>
                    <div className="faint small">{a.size_usd !== null ? `${usd(a.size_usd)} margin` : ""}{a.leverage ? ` at ${a.leverage}x` : ""}{a.fill_px ? `, filled at ${price(a.fill_px)}` : ""}{a.size_usd !== null || a.fill_px ? ", " : ""}{ago(a.at)}, {from(a)}</div>
                    {a.reason && <div className="small ss-why">{a.reason}</div>}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

type Balance = { cashUsd: number; inPositionsUsd: number | null; equityUsd: number | null; open: number; unpriced: number };

/** The practice USDC balance: cash, what is in open positions at live marks, equity; and a reset that asks once more inline. */
function PracticeCash({ balance, onReset }: { balance: Balance | null; onReset: () => void }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const reset = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await api<{ closed: string[]; balanceUsd: number }>("/api/practice/reset", { body: {} });
      setNote(`Practice USDC is back to ${usd(r.balanceUsd)}${r.closed.length ? `; ${r.closed.length} practice ${r.closed.length === 1 ? "position was" : "positions were"} closed` : ""}.`);
      setAsking(false);
      onReset();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const fig = (v: number | null | undefined) => (v === null || v === undefined ? "n/a" : usd(v));
  return (
    <div className="card practice-cash">
      <div className="card-h"><span className="card-t grow">Practice USDC</span></div>
      <div className="tiles three pc-tiles">
        <div><span>Cash</span><b className="num" data-testid="pc-cash">{balance ? fig(balance.cashUsd) : "..."}</b></div>
        <div><span>In positions</span><b className="num">{balance ? fig(balance.inPositionsUsd) : "..."}</b>{balance && balance.inPositionsUsd === null && balance.unpriced > 0 ? <small>{balance.unpriced} without a price now</small> : null}</div>
        <div><span>Equity</span><b className="num">{balance ? fig(balance.equityUsd) : "..."}</b></div>
      </div>
      <div className="actions-row">
        {asking ? (
          <>
            <span className="grow small">Close every practice position and set practice USDC back to the starting amount? Your history stays.</span>
            <button type="button" className="btn small danger" disabled={busy} onClick={reset}>{busy ? "Resetting" : "Yes, reset"}</button>
            <button type="button" className="btn small" disabled={busy} onClick={() => setAsking(false)}>Keep it</button>
          </>
        ) : (
          <>
            <span className="grow faint small">{note ?? "Every practice trade is paid from this cash, with the venue's real fees."}</span>
            <button type="button" className="btn small" onClick={() => { setNote(null); setAsking(true); }}>Reset practice</button>
          </>
        )}
        {err ? <span className="err small" style={{ flexBasis: "100%" }}>{err}</span> : null}
      </div>
    </div>
  );
}
