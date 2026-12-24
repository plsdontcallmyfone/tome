// Price history for one market: a single line over time with a range switch and a crosshair readout.
// Every point is a candle close from the API (/api/market/candles); nothing is smoothed or invented.
import { useEffect, useMemo, useRef, useState } from "react";
import { api, pct, price } from "./api";

const RANGES = ["1D", "1W", "1M", "ALL"] as const;
type Range = (typeof RANGES)[number];
type Pt = [number, number];
type Candle = [number, number, number, number, number];   // t, open, high, low, close
const PAD = { l: 4, r: 62, t: 10, b: 22 };
/** axis labels: whole dollars once the price is in the thousands, so they fit the gutter */
const axis = (n: number) => (Math.abs(n) >= 1000 ? "$" + Math.round(n).toLocaleString("en-US") : price(n));

function when(t: number, range: Range, full = false) {
  const d = new Date(t);
  if (range === "1D" && !full) return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (full && range !== "ALL") return d.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  return d.toLocaleDateString([], range === "ALL" ? { month: "short", year: "numeric" } : { month: "short", day: "numeric" });
}

export function PriceChart({ coin, initial = "1D", compact = false }: { coin: string; initial?: Range; compact?: boolean }) {
  const H = compact ? 104 : 168;
  const [range, setRange] = useState<Range>(initial);
  const [pts, setPts] = useState<Pt[] | null>(null);
  const [kind, setKind] = useState<"line" | "candles">("line");
  const [bars, setBars] = useState<Candle[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [at, setAt] = useState<number | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  // drawn at the box's real width, so text and strokes stay the same size in the panel and on the web
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(640);
  useEffect(() => {
    const el = box.current; if (!el) return;
    const ro = new ResizeObserver(() => { const w = Math.round(el.clientWidth); if (w > 0) setW(w); });
    ro.observe(el); return () => ro.disconnect();
  }, []);
  useEffect(() => {
    let live = true;
    setErr(null);
    const full = kind === "candles";
    const load = () => api<{ points: any[] }>(`/api/market/candles?coin=${encodeURIComponent(coin)}&range=${range}${full ? "&full=1" : ""}`)
      .then((r) => {
        if (!live) return;
        // candles come as [t, o, h, l, c]; the line and the readout use the closes
        if (full && r.points[0]?.length === 5) { setBars(r.points as Candle[]); setPts((r.points as Candle[]).map((k) => [k[0], k[4]])); }
        else { setBars(null); setPts(r.points as Pt[]); }
      })
      .catch((e) => { if (live) setErr((e as Error).message); });
    load();
    const t = setInterval(load, range === "1D" ? 30_000 : 120_000);
    return () => { live = false; clearInterval(t); };
  }, [coin, range, kind]);

  const g = useMemo(() => {
    if (!pts || pts.length < 2) return null;
    const t0 = pts[0]![0], t1 = pts[pts.length - 1]![0];
    let lo = Infinity, hi = -Infinity;
    for (const [, c] of pts) { if (c < lo) lo = c; if (c > hi) hi = c; }
    if (bars) for (const k of bars) { if (k[3] < lo) lo = k[3]; if (k[2] > hi) hi = k[2]; }
    const span = hi - lo || Math.abs(hi) * 0.01 || 1;
    lo -= span * 0.08; hi += span * 0.08;
    const x = (t: number) => PAD.l + ((t - t0) / (t1 - t0)) * (W - PAD.l - PAD.r);
    const y = (c: number) => PAD.t + (1 - (c - lo) / (hi - lo)) * (H - PAD.t - PAD.b);
    const line = pts.map(([t, c], i) => `${i ? "L" : "M"}${x(t).toFixed(1)} ${y(c).toFixed(1)}`).join("");
    const area = `${line}L${x(t1).toFixed(1)} ${H - PAD.b}L${x(t0).toFixed(1)} ${H - PAD.b}Z`;
    const ticks = [0.15, 0.5, 0.85].map((f) => lo + (hi - lo) * f);
    const xt = [0, 0.5, 1].map((f) => t0 + (t1 - t0) * f);
    return { x, y, line, area, ticks, xt, first: pts[0]![1], last: pts[pts.length - 1]![1] };
  }, [pts, bars, W, H]);

  const move = (e: React.PointerEvent) => {
    if (!pts || !g || !svg.current) return;
    const r = svg.current.getBoundingClientRect();
    const px = e.clientX - r.left;
    let best = 0, bd = Infinity;
    for (let i = 0; i < pts.length; i++) { const d = Math.abs(g.x(pts[i]![0]) - px); if (d < bd) { bd = d; best = i; } }
    setAt(best);
  };
  const cur = at !== null && pts ? pts[Math.min(at, pts.length - 1)] : null;
  const shown = cur ? cur[1] : g?.last;
  const change = g && shown !== undefined ? ((shown - g.first) / g.first) * 100 : null;

  return (
    <div className={compact ? "pchart compact" : "pchart"} data-dir={g && g.last < g.first ? "down" : "up"}>
      <div ref={box} className="pchart-w" />
      <div className="pchart-h">
        <span className="pchart-px num">{shown !== undefined ? price(shown) : "\u00a0"}</span>
        {change !== null && <span className={`chip ${change >= 0 ? "good" : "bad"}`}>{pct(+change.toFixed(2))}</span>}
        <span className="faint small grow">{cur ? when(cur[0], range, true) : compact ? "" : `${coin.replace(/^.*:/, "")}, ${range === "ALL" ? "all history" : `past ${range === "1D" ? "day" : range === "1W" ? "week" : "month"}`}`}</span>
        {!compact && (
          <span className="seg" role="group" aria-label="Chart type">
            <button type="button" aria-pressed={kind === "line"} onClick={() => setKind("line")}>Line</button>
            <button type="button" aria-pressed={kind === "candles"} onClick={() => setKind("candles")}>Candles</button>
          </span>
        )}
        <span className="seg" role="group" aria-label="Range">
          {RANGES.map((r) => <button key={r} type="button" aria-pressed={r === range} onClick={() => { setAt(null); setRange(r); }}>{r}</button>)}
        </span>
      </div>
      {err ? <div className="pchart-empty small faint">No price history for {coin}: {err}</div>
        : !g ? <div className="pchart-empty small faint">{pts ? `Not enough history for ${coin} yet.` : "Loading price history."}</div> : (
        <svg ref={svg} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${coin} price, ${range}`} onPointerMove={move} onPointerLeave={() => setAt(null)}>
          {g.ticks.map((v) => (
            <g key={v}>
              <line className="pchart-grid" x1={PAD.l} x2={W - PAD.r} y1={g.y(v)} y2={g.y(v)} />
              <text className="pchart-ax" x={W - PAD.r + 8} y={g.y(v) + 4}>{axis(v)}</text>
            </g>
          ))}
          {g.xt.map((t, i) => <text key={t} className="pchart-ax" x={g.x(t)} y={H - 6} textAnchor={i === 0 ? "start" : i === 2 ? "end" : "middle"}>{when(t, range)}</text>)}
          {bars && kind === "candles" ? (() => {
            const bw = Math.max(1, Math.min(9, ((W - PAD.l - PAD.r) / bars.length) * 0.62));
            return bars.map((k) => {
              const up = k[4] >= k[1], x = g.x(k[0]), top = g.y(Math.max(k[1], k[4])), bot = g.y(Math.min(k[1], k[4]));
              return (
                <g key={k[0]} className={up ? "pchart-up" : "pchart-down"}>
                  <line x1={x} x2={x} y1={g.y(k[2])} y2={g.y(k[3])} />
                  <rect x={x - bw / 2} y={top} width={bw} height={Math.max(1, bot - top)} />
                </g>
              );
            });
          })() : (
            <>
              <path className="pchart-area" d={g.area} />
              <path className="pchart-line" d={g.line} />
            </>
          )}
          {cur && (
            <g>
              <line className="pchart-cross" x1={g.x(cur[0])} x2={g.x(cur[0])} y1={PAD.t} y2={H - PAD.b} />
              <circle className="pchart-dot" cx={g.x(cur[0])} cy={g.y(cur[1])} r={4} />
            </g>
          )}
        </svg>
      )}
    </div>
  );
}
