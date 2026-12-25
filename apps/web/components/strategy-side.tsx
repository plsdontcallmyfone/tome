"use client";
// The right column of a strategy page: results, what it holds, what it did. Every number is a stored
// position, order or request for this strategy, or a live price of an open position; practice and live
// are never mixed.
import { useEffect, useMemo, useRef, useState } from "react";
import { api, price, usd } from "@/lib/api";
import { TradeRequest, marketName, type PendingRef, type StrategyLive } from "@tome/ui-chat";
import { statusWord } from "@/components/friendly";

type Mode = "practice" | "live";
/** feesUsd and netUsd come from the lanes contract (docs/WORKFLOW-POLISH.md); an older API leaves them out */
type Pnl = { mode: Mode; points: [number, number][]; realisedUsd: number; unrealisedUsd: number | null; closed: number; open: number; feesUsd?: number | null; netUsd?: number | null };
type Act = { kind: "order" | "request"; id: string; request_kind?: string; market: string; side: string | null; size_usd: number | null; leverage: number | null; status: string; fill_px?: number | null; mode: string; reason?: string | null; at: string };
const RANGES = { "1D": 86400e3, "1W": 7 * 86400e3, "1M": 30 * 86400e3, ALL: Infinity } as const;
type Range = keyof typeof RANGES;
export const signed = (n: number) => `${n >= 0 ? "+" : "-"}${usd(Math.abs(n))}`;

export function ago(iso: string) {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString([], { month: "short", day: "numeric" });
}

/** Cumulative realised result, one step per closed position. */
/** `from`: where the line starts at zero (the range start or when the strategy was made); it runs on to now. */
export function PnlLine({ points, from, height = 120 }: { points: [number, number][]; from: number; height?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(300);
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => {
    const el = box.current; if (!el) return;
    const ro = new ResizeObserver(() => { if (el.clientWidth > 0) setW(el.clientWidth); });
    ro.observe(el); return () => ro.disconnect();
  }, []);
  const H = height, P = { l: 4, r: 52, t: 8, b: 8 };
  const g = useMemo(() => {
    const t1 = Math.max(Date.now(), points[points.length - 1]![0] + 1), t0 = Math.min(from, points[0]![0] - (t1 - points[0]![0]) * 0.15);
    let lo = 0, hi = 0;
    for (const [, v] of points) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    const span = hi - lo || 1; lo -= span * 0.1; hi += span * 0.1;
    const x = (t: number) => P.l + ((t - t0) / (t1 - t0)) * (w - P.l - P.r);
    const y = (v: number) => P.t + (1 - (v - lo) / (hi - lo)) * (H - P.t - P.b);
    let d = `M${x(t0).toFixed(1)} ${y(0).toFixed(1)}`;
    for (const [t, v] of points) d += `H${x(t).toFixed(1)}V${y(v).toFixed(1)}`;
    d += `H${x(t1).toFixed(1)}`;
    return { x, y, d, hi: Math.max(...points.map((p) => p[1]), 0), lo: Math.min(...points.map((p) => p[1]), 0) };
  }, [points, w, from, H]);
  const cur = at !== null ? points[at] : null;
  const move = (e: React.PointerEvent<SVGSVGElement>) => {
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
    let best = 0, bd = Infinity;
    points.forEach(([t], i) => { const dd = Math.abs(g.x(t) - px); if (dd < bd) { bd = dd; best = i; } });
    setAt(best);
  };
  return (
    <div ref={box} className="ss-chart">
      <svg width={w} height={H} role="img" aria-label="Realised result over time" onPointerMove={move} onPointerLeave={() => setAt(null)}>
        <line className="pchart-cross" x1={P.l} x2={w - P.r} y1={g.y(0)} y2={g.y(0)} />
        <text className="pchart-ax" x={w - P.r + 6} y={g.y(0) + 4}>$0</text>
        {g.hi > 0 && <text className="pchart-ax" x={w - P.r + 6} y={g.y(g.hi) + 4}>{usd(g.hi)}</text>}
        {g.lo < 0 && <text className="pchart-ax" x={w - P.r + 6} y={g.y(g.lo) + 4}>-{usd(-g.lo)}</text>}
        <path className="pchart-line" d={g.d} />
        {cur && <circle className="pchart-dot" cx={g.x(cur[0])} cy={g.y(cur[1])} r={4} />}
      </svg>
      <div className="faint small">{cur ? `${signed(cur[1])} after the trade closed ${new Date(cur[0]).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}` : `${points.length} closed trade${points.length === 1 ? "" : "s"}, one step each`}</div>
    </div>
  );
}

/** A request or order as a sentence: "Asked to open a long on ETH", "Practice short on BTC". */
function actLine(a: Act): string {
  const side = a.side === "long" ? "a long" : a.side === "short" ? "a short" : a.side === "buy" ? "a buy" : a.side === "sell" ? "a sell" : "";
  const mk = marketName(a.market);
  if (a.kind === "request") return a.request_kind === "close" ? `Asked to close ${mk}` : `Asked to open ${side ? `${side} on ` : ""}${mk}`;
  return `${a.mode === "practice" ? "Practice" : "Live"} ${side ? `${side.replace(/^a /, "")} on ` : "order on "}${mk}`;
}

/** pending: the waiting requests to show here (the page puts the rest inside their action nodes). cashUsd: practice cash now. */
export function StrategySide({ id, live, pending, cashUsd }: { id: string; live: StrategyLive | null; pending?: PendingRef[]; cashUsd?: number | null }) {
  const stratMode = live?.strategy?.mode;
  const [mode, setMode] = useState<Mode | null>(null);
  // a draft has not run in any mode yet: its results open on the mode Start opens on (live by default)
  const draftMode = live?.strategy?.status === "draft" ? live?.defaultMode?.mode : null;
  const m: Mode = mode ?? ((draftMode ?? stratMode) === "live" ? "live" : "practice");
  const [range, setRange] = useState<Range>("ALL");
  const [pnl, setPnl] = useState<Pnl | null>(null);
  const [acts, setActs] = useState<Act[] | null>(null);
  const [tab, setTab] = useState<"holdings" | "transactions">("holdings");
  const [err, setErr] = useState<string | null>(null);
  // refetch when the strategy's own rows change (the page keeps `live` current from the events stream)
  const stamp = `${live?.positions?.length ?? 0}:${live?.orders?.length ?? 0}:${live?.pending?.length ?? 0}:${live?.strategy?.status ?? ""}`;
  useEffect(() => {
    let on = true;
    const load = () => {
      api<Pnl>(`/api/strategies/${id}/pnl?mode=${m}`).then((r) => { if (on) { setPnl(r); setErr(null); } }).catch((e) => { if (on) setErr((e as Error).message); });
      api<{ rows: Act[] }>(`/api/strategies/${id}/activity?limit=50`).then((r) => { if (on) setActs(r.rows); }).catch(() => {});
    };
    load(); const t = setInterval(load, 20000);
    return () => { on = false; clearInterval(t); };
  }, [id, m, stamp]);

  const points = useMemo(() => {
    if (!pnl) return [];
    const from = Date.now() - RANGES[range];
    return pnl.points.filter(([t]) => t >= from);
  }, [pnl, range]);
  const fees = pnl && typeof pnl.feesUsd === "number" && Number.isFinite(pnl.feesUsd) ? pnl.feesUsd : null;
  // after fees when the API knows them (netUsd); null netUsd means fees unknown (live), so the result is before fees and says so
  const net = pnl && typeof pnl.netUsd === "number" && Number.isFinite(pnl.netUsd) ? pnl.netUsd : null;
  const total = pnl ? net ?? pnl.realisedUsd + (pnl.unrealisedUsd ?? 0) : null;
  const open = (live?.positions ?? []).filter((p: any) => !p.closed_at && p.mode === m);
  const exposure = open.map((p: any) => ({ market: p.market as string, usd: Math.abs(Number(p.size) * Number(p.entry_px)) }));
  const expTotal = exposure.reduce((a: number, e: { usd: number }) => a + e.usd, 0);
  const rows = (acts ?? []).filter((a) => a.mode === m || !a.mode);

  return (
    <>
      {(pending ?? live?.pending ?? []).map((p) => <TradeRequest key={p.id} id={p.id} cashUsd={m === "practice" ? cashUsd ?? null : null} />)}
      <div className="card">
        <div className="card-h">
          <span className="card-t grow">Result</span>
          <span className="seg" role="group" aria-label="Money">
            {(["practice", "live"] as const).map((x) => <button key={x} type="button" aria-pressed={m === x} onClick={() => setMode(x)}>{x === "practice" ? "Practice" : "Live"}</button>)}
          </span>
        </div>
        <div className="card-b ss-pnl">
          {err ? <div className="err">{err}</div> : !pnl ? <div className="faint small">Loading.</div> : (
            <>
              <div className="ss-total">
                <span className={`num ${total! > 0 ? "pos" : total! < 0 ? "neg" : ""}`}>{total === 0 ? usd(0) : signed(total!)}</span>
                <span className="faint small">{m === "practice" ? "practice USDC" : "live"}{net !== null ? ", after fees" : ", before fees"}</span>
              </div>
              <dl className="kv">
                <dt>Closed trades</dt><dd>{signed(pnl.realisedUsd)} over {pnl.closed}</dd>
                <dt>Open now</dt><dd>{pnl.open === 0 ? "nothing open" : pnl.unrealisedUsd === null ? `${pnl.open} open, no live price` : `${signed(pnl.unrealisedUsd)} on ${pnl.open}`}</dd>
                <dt>Fees</dt><dd>{fees !== null && net !== null ? (fees === 0 ? usd(0) : `-${usd(Math.abs(fees))}`) : <span className="faint">{m === "live" ? "not known for live trades yet" : "not reported"}</span>}</dd>
              </dl>
              {pnl.points.length === 0 ? <div className="ss-none faint small">No closed trades in {m === "practice" ? "practice" : "live"} yet, so there is no line to draw.</div> : (
                <>
                  <div className="seg ss-range" role="group" aria-label="Range">
                    {(Object.keys(RANGES) as Range[]).map((r) => <button key={r} type="button" aria-pressed={r === range} onClick={() => setRange(r)}>{r}</button>)}
                  </div>
                  {points.length === 0 ? <div className="ss-none faint small">No trades closed in this range.</div> : <PnlLine points={points} from={Math.max(Date.now() - RANGES[range], new Date(live?.strategy?.created_at ?? Date.now()).getTime())} />}
                </>
              )}
            </>
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-h">
          <span className="seg ss-tabs" role="tablist">
            <button type="button" role="tab" aria-selected={tab === "holdings"} aria-pressed={tab === "holdings"} onClick={() => setTab("holdings")}>Holdings</button>
            <button type="button" role="tab" aria-selected={tab === "transactions"} aria-pressed={tab === "transactions"} onClick={() => setTab("transactions")}>Transactions</button>
          </span>
        </div>
        {tab === "holdings" ? (
          open.length === 0 ? <div className="card-b faint small">Nothing open in {m === "practice" ? "practice" : "live"}.</div> : (
            <div className="ss-list">
              {exposure.length > 1 && expTotal > 0 && (
                <div className="ss-bar" role="img" aria-label={exposure.map((e: any) => `${e.market} ${Math.round((e.usd / expTotal) * 100)}%`).join(", ")}>
                  {exposure.map((e: any, i: number) => <span key={i} style={{ flexGrow: e.usd, opacity: 1 - i * (0.6 / exposure.length) }} title={`${e.market} ${usd(e.usd)}`} />)}
                </div>
              )}
              {open.map((p: any) => (
                <div key={p.id} className="ss-row">
                  <div className="row"><b className="grow">{p.side === "short" ? "Short" : p.side === "long" ? "Long" : p.side === "buy" ? "Holding" : p.side} {marketName(p.market)}</b><span className="num">{usd(Math.abs(Number(p.size) * Number(p.entry_px)))}</span></div>
                  <div className="faint small">Entry {price(Number(p.entry_px))}{p.stop_px ? `, stop ${price(Number(p.stop_px))}` : ""}{p.target_px ? `, target ${price(Number(p.target_px))}` : ""}{expTotal > 0 && exposure.length > 1 ? `, ${Math.round((Math.abs(Number(p.size) * Number(p.entry_px)) / expTotal) * 100)}% of what is open` : ""}</div>
                </div>
              ))}
            </div>
          )
        ) : acts === null ? <div className="card-b faint small">Loading.</div> : rows.length === 0 ? <div className="card-b faint small">Nothing yet. Requests and fills show up here.</div> : (
          <div className="ss-list">
            {rows.map((a) => (
              <div key={a.kind + a.id} className="ss-row">
                <div className="row">
                  <b className="grow">{actLine(a)}</b>
                  {(() => { const w = statusWord(a.status, a.kind); return <span className={`chip ${w.tone}`}>{w.text}</span>; })()}
                </div>
                <div className="faint small">{[a.size_usd !== null ? `${usd(a.size_usd)}${a.leverage && a.leverage > 1 ? ` at ${a.leverage}\u00d7` : ""}` : null, a.fill_px ? `filled at ${price(a.fill_px)}` : null, ago(a.at)].filter(Boolean).join(", ")}</div>
                {a.reason && <div className="small ss-why">{a.reason}</div>}
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
