// Chat widgets (docs/WIDGETS.md): a trade ticket, a watch, market tiles, fear and greed, news, posts and
// top traders. Every number comes from the API, which reads it from the named source; a value that could
// not be read is shown as missing, never filled in. The ticket only ever creates a request to approve.
import { useEffect, useMemo, useRef, useState } from "react";
import { api, compactUsd, pct, price, usd } from "./api";
import { fmtValue, UNIT, TradeRequest } from "./cards";

function ago(iso: string | number) {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString([], { month: "short", day: "numeric" });
}
const signed = (n: number) => `${n >= 0 ? "+" : "-"}${compactUsd(Math.abs(n))}`;

/** One series over time: a 2px line, a quiet zero-free axis, a crosshair readout. */
export function SeriesLine({ points, format, height = 120, label }: { points: [number, number][]; format: (v: number) => string; height?: number; label: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(480);
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => {
    const el = box.current; if (!el) return;
    const ro = new ResizeObserver(() => { if (el.clientWidth > 0) setW(el.clientWidth); });
    ro.observe(el); return () => ro.disconnect();
  }, []);
  const P = { l: 4, r: 44, t: 8, b: 20 };
  const g = useMemo(() => {
    if (points.length < 2) return null;
    const t0 = points[0]![0], t1 = points[points.length - 1]![0];
    let lo = Infinity, hi = -Infinity;
    for (const [, v] of points) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    const span = hi - lo || 1; const a = lo - span * 0.08, b = hi + span * 0.08;
    const x = (t: number) => P.l + ((t - t0) / (t1 - t0 || 1)) * (w - P.l - P.r);
    const y = (v: number) => P.t + (1 - (v - a) / (b - a)) * (height - P.t - P.b);
    return { x, y, lo, hi, t0, t1, d: points.map(([t, v], i) => `${i ? "L" : "M"}${x(t).toFixed(1)} ${y(v).toFixed(1)}`).join("") };
  }, [points, w, height]);
  if (!g) return <div ref={box} className="pchart-empty small faint">Not enough history to draw.</div>;
  const cur = at !== null ? points[at] : null;
  const move = (e: React.PointerEvent<SVGSVGElement>) => {
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
    let best = 0, bd = Infinity;
    points.forEach(([t], i) => { const dd = Math.abs(g.x(t) - px); if (dd < bd) { bd = dd; best = i; } });
    setAt(best);
  };
  const day = (t: number) => new Date(t).toLocaleDateString([], { month: "short", day: "numeric", year: g.t1 - g.t0 > 200 * 86400e3 ? "2-digit" : undefined });
  return (
    <div ref={box} className="series">
      <svg width={w} height={height} role="img" aria-label={label} onPointerMove={move} onPointerLeave={() => setAt(null)}>
        <text className="pchart-ax" x={w - P.r + 6} y={g.y(g.hi) + 4}>{format(g.hi)}</text>
        <text className="pchart-ax" x={w - P.r + 6} y={g.y(g.lo) + 4}>{format(g.lo)}</text>
        <text className="pchart-ax" x={P.l} y={height - 4}>{day(g.t0)}</text>
        <text className="pchart-ax" x={w - P.r} y={height - 4} textAnchor="end">{day(g.t1)}</text>
        <path className="pchart-line" d={g.d} />
        {cur && <><line className="pchart-cross" x1={g.x(cur[0])} x2={g.x(cur[0])} y1={P.t} y2={height - P.b} /><circle className="pchart-dot" cx={g.x(cur[0])} cy={g.y(cur[1])} r={4} /></>}
      </svg>
      <div className="faint small series-read">{cur ? `${format(cur[1])} on ${day(cur[0])}` : " "}</div>
    </div>
  );
}

function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void; label: string }) {
  return (
    <span className="seg" role="group" aria-label={label}>
      {options.map(([v, text]) => <button key={v} type="button" aria-pressed={v === value} onClick={() => onChange(v)}>{text}</button>)}
    </span>
  );
}

type Perp = { coin: string; mark: number; mid: number | null; oracle: number | null; basisPct: number | null; fundingPctPerHour: number; openInterestUsd: number; volume24hUsd: number; change24hPct: number; maxLeverage: number; source?: string };

/** Mark, oracle, basis and max leverage: what the table row above does not already say. */
export function PerpTiles({ coin }: { coin: string }) {
  const [p, setP] = useState<Perp | null>(null);
  useEffect(() => {
    let on = true;
    const load = () => api<Perp>(`/api/market/perp?coin=${encodeURIComponent(coin)}`).then((r) => { if (on) setP(r); }).catch(() => {});
    load(); const t = setInterval(load, 15000);
    return () => { on = false; clearInterval(t); };
  }, [coin]);
  if (!p) return null;
  return (
    <div className="tiles">
      <div><span>Mark</span><b className="num">{price(p.mark)}</b></div>
      <div><span>Oracle</span><b className="num">{p.oracle === null ? "n/a" : price(p.oracle)}</b></div>
      <div title="Mark minus oracle, as a share of the oracle price"><span>Basis</span><b className="num">{p.basisPct === null ? "n/a" : `${p.basisPct >= 0 ? "+" : ""}${p.basisPct.toFixed(3)}%`}</b></div>
      <div><span>Max leverage</span><b className="num">{p.maxLeverage}x</b></div>
    </div>
  );
}

type TicketData = { market: string | null; side: "long" | "short" | null; sizeUsd: number | null; leverage: number | null; stopPct: number | null; targetPct: number | null; mode: "practice" | "live" | null };

/**
 * Hyperliquid's own formula for an isolated position: liq = px - side * px * (1/lev - l) / (1 - l * side),
 * with l = 1 / (2 * max leverage). An estimate: the real level moves with fees and funding.
 */
function liqEstimate(px: number, side: "long" | "short", lev: number, maxLev: number): number | null {
  if (lev <= 1 && side === "long") return null;      // a 1x long is not liquidated above zero in practice
  const l = 1 / (2 * maxLev), sgn = side === "long" ? 1 : -1;
  const v = px - (sgn * px * (1 / lev - l)) / (1 - l * sgn);
  return Number.isFinite(v) && v > 0 ? v : null;
}

/** The quick trade ticket. Its button asks; the request card that replaces it is where the trade is approved. */
export function Ticket({ data }: { data: Partial<TicketData> }) {
  const [market, setMarket] = useState(data.market ?? "BTC");
  const [q, setQ] = useState("");
  const [found, setFound] = useState<{ coin: string; mark: number; maxLeverage: number }[] | null>(null);
  const [side, setSide] = useState<"long" | "short">(data.side ?? "long");
  const [size, setSize] = useState(String(data.sizeUsd ?? 50));
  const [lev, setLev] = useState(data.leverage ?? 2);
  const [stop, setStop] = useState(data.stopPct ? String(data.stopPct) : "");
  const [target, setTarget] = useState(data.targetPct ? String(data.targetPct) : "");
  const [mode, setMode] = useState<"practice" | "live">(data.mode ?? "practice");
  const [perp, setPerp] = useState<Perp | null>(null);
  const [info, setInfo] = useState<{ slippageBps: { practice: number; live: number }; userMaxLeverage: number | null; maxExposureUsd: number | null } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState<{ id: string; request: any } | null>(null);

  useEffect(() => { api("/api/trades/ticket-info").then(setInfo).catch(() => {}); }, []);
  useEffect(() => {
    let on = true; setPerp(null);
    const load = () => api<Perp>(`/api/market/perp?coin=${encodeURIComponent(market)}`).then((r) => { if (on) { setPerp(r); setErr(null); } }).catch((e) => { if (on) setErr((e as Error).message); });
    load(); const t = setInterval(load, 5000);
    return () => { on = false; clearInterval(t); };
  }, [market]);
  useEffect(() => {
    if (!q.trim()) { setFound(null); return; }
    let on = true;
    const t = setTimeout(() => { api<{ rows: any[] }>(`/api/market/search?q=${encodeURIComponent(q.trim())}&limit=6`).then((r) => { if (on) setFound(r.rows); }).catch(() => {}); }, 180);
    return () => { on = false; clearTimeout(t); };
  }, [q]);

  const maxLev = Math.max(1, Math.floor(Math.min(perp?.maxLeverage ?? 1, info?.userMaxLeverage ?? Infinity)));
  useEffect(() => { if (perp && lev > maxLev) setLev(maxLev); }, [perp, maxLev, lev]);
  const sizeN = Number(size), stopN = stop ? Number(stop) : undefined, targetN = target ? Number(target) : undefined;
  const okSize = Number.isFinite(sizeN) && sizeN > 0;
  const liq = perp && okSize ? liqEstimate(perp.mark, side, lev, perp.maxLeverage) : null;
  const slip = info ? info.slippageBps[mode] / 100 : null;
  // the account limit caps the position's value (margin times leverage), not the margin
  const over = info?.maxExposureUsd != null && okSize && sizeN * lev > info.maxExposureUsd;

  if (asked) return (
    <div className="stack">
      <TradeRequest id={asked.id} initial={asked.request} />
      <button type="button" className="linkbtn" style={{ alignSelf: "flex-start" }} onClick={() => setAsked(null)}>Set up another trade</button>
    </div>
  );
  const ask = async () => {
    setBusy(true); setErr(null);
    try { setAsked(await api("/api/trades", { body: { venue: "hyperliquid", market, side, sizeUsd: sizeN, leverage: lev, stopPct: stopN, targetPct: targetN, mode } })); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="card ticket">
      <div className="card-h">
        <span className="card-t">Quick trade</span>
        <span className="faint small grow">Hyperliquid{mode === "live" ? "" : ", practice"}</span>
        <Seg label="Money" value={mode} onChange={setMode} options={[["practice", "Practice"], ["live", "Live"]] as const} />
      </div>
      {mode === "live" && <div className="trade-real small">Real money on Hyperliquid</div>}
      <div className="ticket-b">
        <div className="ticket-mkt">
          <input className="input" value={q} placeholder={`Market: ${market}`} aria-label="Search markets" onChange={(e) => setQ(e.target.value)} />
          {perp && <span className="num ticket-px">{price(perp.mark)} <span className={`chip ${perp.change24hPct >= 0 ? "good" : "bad"}`}>{pct(perp.change24hPct)}</span></span>}
          {found && q && (
            <div className="ticket-found" role="listbox">
              {found.length === 0 ? <div className="faint small">No market matches.</div> : found.map((f) => (
                <button key={f.coin} type="button" role="option" aria-selected={f.coin === market} onClick={() => { setMarket(f.coin); setQ(""); setFound(null); }}>
                  <span className="grow">{f.coin}</span><span className="num faint">{price(f.mark)}</span><span className="faint small">up to {f.maxLeverage}x</span>
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="ticket-row">
          <Seg label="Side" value={side} onChange={setSide} options={[["long", "Long"], ["short", "Short"]] as const} />
          <label className="ticket-f"><span>Margin</span><span className="ticket-in">$<input className="num" inputMode="decimal" value={size} aria-label="Margin in dollars" onChange={(e) => setSize(e.target.value)} /></span></label>
        </div>
        <label className="ticket-lev">
          <span>Leverage</span><span className="faint small grow">Max {maxLev}x</span><b className="chip num">{lev}x</b>
          <input type="range" min={1} max={maxLev} step={1} value={Math.min(lev, maxLev)} aria-label="Leverage" onChange={(e) => setLev(Number(e.target.value))} />
        </label>
        <div className="ticket-row">
          <label className="ticket-f"><span>Stop</span><span className="ticket-in">-<input className="num" inputMode="decimal" placeholder="none" value={stop} aria-label="Stop percent" onChange={(e) => setStop(e.target.value)} />%</span></label>
          <label className="ticket-f"><span>Target</span><span className="ticket-in">+<input className="num" inputMode="decimal" placeholder="none" value={target} aria-label="Target percent" onChange={(e) => setTarget(e.target.value)} />%</span></label>
        </div>
        <div className="tiles three">
          <div><span>Order value at mark</span><b className="num">{okSize ? usd(sizeN * lev) : "n/a"}</b></div>
          <div><span>Max slippage</span><b className="num">{slip === null ? "n/a" : `${slip}%`}</b></div>
          <div title="Estimated with Hyperliquid's formula for an isolated position; fees and funding move it."><span>Est. liquidation</span><b className="num">{liq === null ? "none at this leverage" : price(liq)}</b></div>
        </div>
        {over && <div className="err">This position would be {usd(sizeN * lev)}, above your limit of {usd(info!.maxExposureUsd!)}.</div>}
        {err && <div className="err">{err}</div>}
        <div className="ticket-go">
          <button type="button" className="btn primary" disabled={busy || !okSize || !perp || over} onClick={ask}>{side === "long" ? "Long" : "Short"} {market} {lev}x</button>
          <span className="faint small">tome asks you to approve it next. Nothing is placed by this button.</span>
        </div>
      </div>
    </div>
  );
}

/** A watch: one condition, told when it holds. It never trades. */
export function Watch({ data }: { data: { id: string; draft: any } }) {
  const [s, setS] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async () => { try { setS(await api(`/api/strategies/${data.id}`)); } catch (e) { setErr((e as Error).message); } };
  useEffect(() => { void load(); const t = setInterval(load, 5000); return () => clearInterval(t); }, [data.id]);
  const draft = s?.strategy?.draft ?? data.draft;
  const sig = draft.signals[0], trig = draft.triggers[0];
  const status: string = s?.strategy?.status ?? "draft";
  const v = s?.lastEval?.values?.[sig.id], met = s?.lastEval?.met?.[trig.id];
  const act = async (path: "start" | "stop") => {
    setBusy(true); setErr(null);
    try { await api(`/api/strategies/${data.id}/${path}`, { body: path === "start" ? { mode: "alerts" } : {} }); await load(); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="card watch">
      <div className="card-h">
        <span className="card-t grow">{draft.name}</span>
        <span className="chip" title="How often tome tells you">{Number(draft.limits?.maxRuns ?? 1) === 1 ? "Once" : "Every time"}</span>
        {status === "running" ? <span className="chip good">Watching</span> : status === "done" ? <span className="chip info">Told you</span> : null}
      </div>
      <div className="card-b watch-b">
        <div className="grow">
          <div>{trig.label}</div>
          <div className="faint small">{sig.label}{v !== undefined ? <>: <b className="num">{fmtValue(v, UNIT[sig.kind])}</b> now</> : status === "running" ? ", waiting for the first reading" : ""}</div>
        </div>
        {status === "running" || s?.lastEval ? (met === true ? <span className="chip good">Met</span> : met === false ? <span className="chip">Not met</span> : null) : null}
        {status === "running"
          ? <button type="button" className="btn" disabled={busy} onClick={() => void act("stop")}>Stop watching</button>
          : status === "done" ? null
          : <button type="button" className="btn primary" disabled={busy} onClick={() => void act("start")}>Watch</button>}
      </div>
      {err && <div className="card-b err">{err}</div>}
    </div>
  );
}

const FG_RANGES = [["1M", "1M"], ["3M", "3M"], ["1Y", "1Y"], ["ALL", "ALL"]] as const;
export function FearGreed({ data }: { data: { value: number; label: string; at: string; source?: string } }) {
  const [range, setRange] = useState<(typeof FG_RANGES)[number][0]>("3M");
  const [h, setH] = useState<{ points: [number, number][]; latest?: { value: number; label: string } } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { let on = true; setErr(null); api<any>(`/api/market/fear-greed?range=${range}`).then((r) => { if (on) setH(r); }).catch((e) => { if (on) setErr((e as Error).message); }); return () => { on = false; }; }, [range]);
  const cur = h?.latest ?? data;
  return (
    <div className="card">
      <div className="card-h"><span className="card-t grow">Fear and greed</span><Seg label="Range" value={range} onChange={setRange} options={FG_RANGES} /></div>
      <div className="card-b">
        <div className="fg-now"><b className="num">{cur.value}</b><span>{cur.label}</span><span className="faint small grow">0 is extreme fear, 100 is extreme greed</span></div>
        {err ? <div className="err">{err}</div> : h ? <SeriesLine points={h.points} format={(v) => String(Math.round(v))} label={`Fear and greed index, ${range}`} /> : <div className="pchart-empty small faint">Loading history.</div>}
        <div className="faint small">Source: alternative.me Crypto Fear and Greed Index</div>
      </div>
    </div>
  );
}

type Item = { title: string; by?: string; url?: string; at: string };
function Items({ items, open = "Open", empty }: { items: Item[]; open?: string; empty: string }) {
  if (items.length === 0) return <div className="card-b faint small">{empty}</div>;
  return (
    <div className="items">
      {items.map((it, i) => (
        <div key={i} className="item">
          <div className="item-t">{it.title}</div>
          <div className="faint small row">{it.by && <span>{it.by}</span>}<span>{ago(it.at)}</span><span className="grow" />{it.url && <a href={it.url} target="_blank" rel="noreferrer">{open}</a>}</div>
        </div>
      ))}
    </div>
  );
}
export function News({ data }: { data: { query: string | null; items: Item[] } }) {
  return (
    <div className="card">
      <div className="card-h"><span className="card-t">News</span><span className="faint small grow">{data.query ? `about ${data.query}` : "latest headlines"}</span></div>
      <Items items={data.items} open="Read" empty="No headlines matched." />
    </div>
  );
}
export function Posts({ data }: { data: { handle: string; items: Item[]; error?: string } }) {
  return (
    <div className="card">
      <div className="card-h"><span className="card-t">Recent posts</span><span className="faint small grow">@{data.handle.replace(/^@/, "")} on X</span></div>
      {data.error ? <div className="card-b err">{data.error}</div> : <Items items={data.items} open="View post" empty="No recent posts found." />}
    </div>
  );
}

type TraderRow = { rank: number; name: string | null; address: string; pnlUsd: number; volumeUsd: number | null };
const short = (a: string) => (a.length > 12 ? `${a.slice(0, 6)}...${a.slice(-4)}` : a);
export function Traders({ data }: { data: { venue: "polymarket" | "hyperliquid"; period: string; rows: TraderRow[]; source?: string } }) {
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [trades, setTrades] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const can = data.venue === "polymarket";
  useEffect(() => {
    if (!open) return;
    let on = true; setTrades(null); setErr(null);
    api<{ rows: any[] }>(`/api/traders/trades?venue=${data.venue}&address=${open}`).then((r) => { if (on) setTrades(r.rows); }).catch((e) => { if (on) setErr((e as Error).message); });
    return () => { on = false; };
  }, [open, data.venue]);
  const period = data.period === "all" ? "all time" : `past ${data.period}`;
  return (
    <div className="card">
      <div className="card-h"><span className="card-t">Top traders</span><span className="faint small grow">{data.venue === "polymarket" ? "Polymarket" : "Hyperliquid"}, by profit, {period}</span></div>
      <div style={{ overflowX: "auto" }}>
        <table className="tbl">
          <thead><tr><th>#</th><th>Trader</th><th className="r">Profit</th><th className="r hide-sm">Volume</th></tr></thead>
          <tbody>
            {(all ? data.rows : data.rows.slice(0, 8)).map((r) => (
              <tr key={r.address} className={open === r.address ? "sel" : undefined} onClick={can ? () => setOpen(open === r.address ? null : r.address) : undefined} style={can ? { cursor: "pointer" } : undefined}>
                <td className="faint">{r.rank}</td>
                <td>{can ? <button type="button" className="linklike" aria-expanded={open === r.address}>{r.name || short(r.address)}</button> : r.name || short(r.address)}</td>
                <td className={`r ${r.pnlUsd >= 0 ? "pos" : "neg"}`}>{signed(r.pnlUsd)}</td>
                <td className="r hide-sm">{r.volumeUsd === null ? "n/a" : compactUsd(r.volumeUsd)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {open && (
        <div className="items traders-t">
          <div className="faint small item">Recent trades of {data.rows.find((r) => r.address === open)?.name || short(open)}</div>
          {err ? <div className="item err">{err}</div> : !trades ? <div className="item faint small">Loading.</div> : trades.length === 0 ? <div className="item faint small">No recent trades.</div> : trades.slice(0, 8).map((t, i) => (
            <div key={i} className="item">
              <div className="row"><span className={`chip ${String(t.side).toLowerCase() === "buy" ? "good" : "bad"}`}>{String(t.side).toUpperCase()} {t.outcome}</span><span className="grow item-t">{t.title}</span></div>
              <div className="faint small row"><span className="num">{usd(Number(t.sizeUsd))} at {(Number(t.price) * 100).toFixed(1)}c</span><span>{ago(t.at)}</span><span className="grow" />{t.url && <a href={t.url} target="_blank" rel="noreferrer">Market</a>}</div>
            </div>
          ))}
        </div>
      )}
      <div className="card-b faint small row">{can && !open ? <span className="grow">Pick a trader to see their recent trades.</span> : <span className="grow" />}{data.rows.length > 8 && <button type="button" className="linkbtn" onClick={() => setAll((x) => !x)}>{all ? "Show fewer" : `Show all ${data.rows.length}`}</button>}</div>
    </div>
  );
}
