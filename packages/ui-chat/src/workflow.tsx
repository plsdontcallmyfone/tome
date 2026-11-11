// The workflow view: a strategy drawn as a live graph, Signal -> Trigger -> Action, left to right.
// Everything on a node comes from the stored draft, the engine's evaluations or a live market read.
// Layout is computed from the draft (three columns, measured node heights); nothing is dragged.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, getStream, usd } from "./api";
import { fmtValue, UNIT } from "./cards";
import { PriceChart } from "./price-chart";

export type SignalDetail = { items?: { title: string; by?: string; url?: string; at: string }[]; question?: string; url?: string; label?: string };
type Eval = { at?: string; values: Record<string, number>; met: Record<string, any>; fired?: boolean; detail?: Record<string, SignalDetail> | null } | null;
export type StrategyLive = { strategy: any; lastEval: Eval; positions: any[]; orders: any[]; pending?: { id: string }[] };

/** One strategy, kept current from the events stream (the engine says when it evaluated or acted). */
export function useStrategyLive(id: string) {
  const [s, setS] = useState<StrategyLive | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(async () => {
    try { setS(await api<StrategyLive>(`/api/strategies/${id}`)); setErr(null); } catch (e) { setErr((e as Error).message); }
  }, [id]);
  useEffect(() => {
    void load();
    const ac = new AbortController();
    let stop = false;
    (async () => {
      while (!stop) {
        try {
          await getStream("/api/events", (ev, d) => {
            if (ev !== "engine" || !d || d.strategyId !== id) return;
            if (d.type === "evaluation") setS((cur) => cur ? { ...cur, lastEval: { at: new Date().toISOString(), values: d.values ?? {}, met: { ...(d.met ?? {}), _missing: d.missing ?? d.met?._missing ?? {} }, fired: d.fired, detail: d.detail ?? cur.lastEval?.detail ?? null } } : cur);
            else void load();
          }, ac.signal);
        } catch { /* dropped: retried below */ }
        if (stop) break;
        await new Promise((r) => setTimeout(r, 3000));
      }
    })();
    const t = setInterval(load, 15000);   // a slow safety net under the stream
    return () => { stop = true; ac.abort(); clearInterval(t); };
  }, [id, load]);
  return { s, err, reload: load };
}

const OP: Record<string, string> = { lt: "less than", lte: "at most", gt: "greater than", gte: "at least", crosses_above: "crosses above", crosses_below: "crosses below", change_pct_gte: "rises by at least", change_pct_lte: "falls by at least", event: "happens" };
const KIND: Record<string, string> = { price: "Price", funding: "Funding", open_interest: "Open interest", liquidations: "Liquidations", x_posts: "X posts", x_mentions: "X mentions", news: "News", polymarket: "Polymarket", wallet: "Wallet", calendar: "Calendar", forecast: "Forecast", indicator: "Indicator", fear_greed: "Fear and greed", time: "Schedule" };
const VENUE: Record<string, string> = { hyperliquid: "Hyperliquid", solana: "Solana" };
const W = { signal: 284, trigger: 244, action: 296 }, GAP_X = 64, GAP_Y = 28, TAB = 24;   // TAB: room for a signal's tab
const X = { signal: 0, trigger: W.signal + GAP_X, action: W.signal + GAP_X + W.trigger + GAP_X };
const WORLD_W = X.action + W.action;

function window24(secs?: number) {
  if (!secs) return "";
  return secs >= 86400 ? ` over ${Math.round(secs / 86400)} d` : secs >= 3600 ? ` over ${Math.round(secs / 3600)} h` : ` over ${Math.round(secs / 60)} min`;
}

/** A right-angle path with rounded corners from (x1,y1) to (x2,y2), turning at mx. */
function elbow(x1: number, y1: number, x2: number, y2: number, mx: number) {
  const r = Math.min(10, Math.abs(y2 - y1) / 2, Math.abs(mx - x1), Math.abs(x2 - mx));
  if (r < 1) return `M${x1} ${y1}L${x2} ${y2}`;
  const d = y2 > y1 ? 1 : -1;
  return `M${x1} ${y1}H${mx - r}Q${mx} ${y1} ${mx} ${y1 + d * r}V${y2 - d * r}Q${mx} ${y2} ${mx + r} ${y2}H${x2}`;
}

/** A small line of this strategy's own recorded readings for one signal. */
function Spark({ rows, id }: { rows: { at: string; values: Record<string, number> }[]; id: string }) {
  const pts = rows.map((r) => r.values?.[id]).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (pts.length < 3) return null;
  const lo = Math.min(...pts), hi = Math.max(...pts), span = hi - lo || 1, w = 260, h = 40;
  const d = pts.map((v, i) => `${i ? "L" : "M"}${((i / (pts.length - 1)) * w).toFixed(1)} ${(h - 3 - ((v - lo) / span) * (h - 6)).toFixed(1)}`).join("");
  return (
    <div className="wf-spark">
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label={`${pts.length} recorded readings`}><path d={d} /></svg>
      <span className="faint">{pts.length} readings recorded by this strategy</span>
    </div>
  );
}

/** What a reading was about: the newest post or headline, the market's question, or the index's word. */
export function Detail({ d, match = false }: { d?: SignalDetail | null; match?: boolean }) {
  if (!d) return null;
  const it = d.items?.[0];
  return (
    <div className="wf-detail">
      {d.label && <span className="chip">{d.label}</span>}
      {d.question && <div className="wf-q">{d.url ? <a href={d.url} target="_blank" rel="noreferrer">{d.question}</a> : d.question}</div>}
      {it && (
        <div className="wf-item">
          <div className="row small faint">{it.by && <b>{it.by}</b>}<span>{new Date(it.at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span><span className="grow" />{match && <span className="chip good">Match</span>}</div>
          <div className="wf-item-t">{it.title}</div>
          {it.url && <a className="small" href={it.url} target="_blank" rel="noreferrer">Open</a>}
          {(d.items?.length ?? 0) > 1 && <span className="faint small">and {d.items!.length - 1} more</span>}
        </div>
      )}
    </div>
  );
}

export type WorkflowEdit = { actionId: string; field: "usd" | "leverage" | "stopPct" | "targetPct"; value: number } | { triggerId: string; field: "value"; value: number };

function Editable({ value, suffix = "", prefix = "", onSave, label }: { value: number | undefined; prefix?: string; suffix?: string; onSave?: (v: number) => void; label: string }) {
  const [on, setOn] = useState(false);
  const [text, setText] = useState("");
  if (!onSave) return <b className="num">{value === undefined ? "none" : `${prefix}${value}${suffix}`}</b>;
  if (!on) return (
    <button type="button" className="wf-edit" aria-label={`Change ${label}`} onClick={() => { setText(value === undefined ? "" : String(value)); setOn(true); }}>
      <b className="num">{value === undefined ? "none" : `${prefix}${value}${suffix}`}</b>
      <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M12 20h9" /><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>
    </button>
  );
  const done = () => { const v = Number(text); setOn(false); if (text.trim() && Number.isFinite(v) && v > 0 && v !== value) onSave(v); };
  return <input className="wf-input num" autoFocus inputMode="decimal" aria-label={label} value={text} onChange={(e) => setText(e.target.value)} onBlur={done} onKeyDown={(e) => { if (e.key === "Enter") done(); if (e.key === "Escape") setOn(false); }} />;
}

/** embedded: inside a scrolling page (a chat card), so a plain wheel scrolls the page and only pinch zooms. */
export function Workflow({ id, live, draft: shown, onEdit, readOnly = false, embedded = false }: { id: string; live: StrategyLive | null; draft?: any; onEdit?: (e: WorkflowEdit) => void; readOnly?: boolean; embedded?: boolean }) {
  const draft = shown ?? live?.strategy?.draft;
  const old = Boolean(shown);                       // an older revision: structure only, no live state
  const ev = old ? null : live?.lastEval ?? null;
  const status: string = live?.strategy?.status ?? "draft";
  const running = !old && status === "running";
  const edit = readOnly || old || running ? undefined : onEdit;
  const [evals, setEvals] = useState<{ at: string; values: Record<string, number> }[]>([]);
  useEffect(() => {
    if (old) return;
    let on = true;
    const load = () => api<{ rows: any[] }>(`/api/strategies/${id}/evaluations?limit=200`).then((r) => { if (on) setEvals(r.rows ?? []); }).catch(() => {});
    load(); const t = setInterval(load, 60000);
    return () => { on = false; clearInterval(t); };
  }, [id, old]);

  // measured heights -> positions
  const els = useRef(new Map<string, HTMLDivElement>());
  const [hs, setHs] = useState<Record<string, number>>({});
  const reg = (key: string) => (el: HTMLDivElement | null) => { if (el) els.current.set(key, el); else els.current.delete(key); };
  useLayoutEffect(() => {
    const measure = () => {
      const next: Record<string, number> = {};
      els.current.forEach((el, k) => { next[k] = el.offsetHeight; });
      setHs((cur) => (Object.keys(next).length === Object.keys(cur).length && Object.keys(next).every((k) => cur[k] === next[k]) ? cur : next));
    };
    measure();
    const ro = new ResizeObserver(measure);
    els.current.forEach((el) => ro.observe(el));
    return () => ro.disconnect();
  }, [draft]);

  const lay = useMemo(() => {
    if (!draft) return null;
    const col = (items: any[], pre: string, gap = GAP_Y) => {
      let y = 0; const pos: Record<string, { y: number; h: number }> = {};
      for (const it of items) { const h = hs[pre + it.id] ?? 140; pos[it.id] = { y, h }; y += h + gap; }
      return { pos, total: Math.max(0, y - gap) };
    };
    // triggers sit in the order of the signal they watch, so edges cross as little as possible
    const order = new Map<string, number>(draft.signals.map((x: any, i: number) => [x.id, i]));
    const triggers = [...draft.triggers].sort((a: any, b: any) => (order.get(a.signal) ?? 0) - (order.get(b.signal) ?? 0));
    const S = col(draft.signals, "s:", GAP_Y + TAB), T = col(triggers, "t:"), A = col(draft.actions, "a:");
    const height = Math.max(S.total, T.total, A.total, 120);
    const off = (c: { total: number }) => (height - c.total) / 2;
    const mid = (c: { pos: Record<string, { y: number; h: number }>; total: number }, k: string) => off(c) + (c.pos[k]?.y ?? 0) + (c.pos[k]?.h ?? 0) / 2;
    const top = (c: { pos: Record<string, { y: number; h: number }>; total: number }, k: string) => off(c) + (c.pos[k]?.y ?? 0);
    // actions that wait on the same triggers share one "and" join
    const all = triggers.map((t: any) => t.id);
    const groups = new Map<string, { when: string[]; actions: string[] }>();
    for (const a of draft.actions) {
      const when: string[] = Array.isArray(a.when) && a.when.length ? a.when : all;
      const key = [...when].sort().join("|");
      const g = groups.get(key) ?? { when, actions: [] };
      g.actions.push(a.id); groups.set(key, g);
    }
    return { triggers, S, T, A, height, mid, top, groups: [...groups.values()] };
  }, [draft, hs]);

  // pan and zoom
  const view = useRef<HTMLDivElement>(null);
  const [tf, setTf] = useState({ x: 0, y: 0, k: 1 });
  const touched = useRef(false);     // once the user pans or zooms, the view is theirs
  const fit = useCallback(() => {
    const el = view.current; if (!el || !lay) return;
    // embedded: fit the width and let the box take the height it needs; a page: fit both
    const k = embedded ? Math.min(1, (el.clientWidth - 32) / WORLD_W) : Math.min(1, (el.clientWidth - 40) / WORLD_W, (el.clientHeight - 96) / lay.height);
    const kk = Math.max(0.35, k);
    setTf({ k: kk, x: (el.clientWidth - WORLD_W * kk) / 2, y: embedded ? 28 : Math.max(24, (el.clientHeight - lay.height * kk) / 2) });
  }, [lay, embedded]);
  useEffect(() => { if (!touched.current && lay && Object.keys(hs).length) fit(); }, [lay, hs, fit]);
  const drag = useRef<{ x: number; y: number; tx: number; ty: number } | null>(null);
  const down = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest(".wf-node, .wf-ctl")) return;
    touched.current = true;
    drag.current = { x: e.clientX, y: e.clientY, tx: tf.x, ty: tf.y };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const moveP = (e: React.PointerEvent) => { const d = drag.current; if (d) setTf((t) => ({ ...t, x: d.tx + e.clientX - d.x, y: d.ty + e.clientY - d.y })); };
  const zoom = (f: number, cx?: number, cy?: number) => setTf((t) => {
    touched.current = true;
    const el = view.current; const k = Math.min(1.6, Math.max(0.35, t.k * f));
    const px = cx ?? (el ? el.clientWidth / 2 : 0), py = cy ?? (el ? el.clientHeight / 2 : 0);
    return { k, x: px - ((px - t.x) / t.k) * k, y: py - ((py - t.y) / t.k) * k };
  });
  useEffect(() => {
    const el = view.current; if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (embedded && !(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) { const r = el.getBoundingClientRect(); zoom(Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top); }
      else { touched.current = true; setTf((t) => ({ ...t, x: t.x - e.deltaX, y: t.y - e.deltaY })); }
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [embedded, Boolean(draft && lay)]);   // the view only exists once there is a draft to lay out

  if (!draft || !lay) return <div className="wf-view"><div className="wf-empty faint">Loading the workflow.</div></div>;
  const met = (tid: string): boolean | null | undefined => ev?.met?.[tid];
  const missing: Record<string, string> = ev?.met?._missing ?? {};
  const filled = (live?.orders ?? []).filter((o: any) => o.status === "filled" || o.status === "practice");
  const pending = old ? [] : live?.pending ?? [];
  const sigOf = new Map<string, any>(draft.signals.map((x: any) => [x.id, x]));
  const branched = draft.actions.some((a: any) => Array.isArray(a.when) && a.when.length);
  const runs: Record<string, number> = (!old && live?.strategy?.action_runs) || {};
  const maxRuns = Number(draft.limits?.maxRuns ?? 1);

  const edges: { d: string; lit: boolean; key: string }[] = [];
  for (const t of lay.triggers) {
    edges.push({ key: `s-${t.id}`, lit: met(t.id) === true, d: elbow(X.signal + W.signal, lay.mid(lay.S, t.signal), X.trigger, lay.mid(lay.T, t.id), X.signal + W.signal + GAP_X / 2) });
  }
  const joins: { x: number; y: number; lit: boolean; key: string }[] = [];
  const x0 = X.trigger + W.trigger, x1 = X.action;
  lay.groups.forEach((g, gi) => {
    const allMet = g.when.every((t) => met(t) === true);
    if (g.when.length === 1) {
      for (const a of g.actions) edges.push({ key: `t-${g.when[0]}-${a}`, lit: allMet, d: elbow(x0, lay.mid(lay.T, g.when[0]!), x1, lay.mid(lay.A, a), x0 + GAP_X / 2) });
      return;
    }
    const jy = g.when.reduce((sum, t) => sum + lay.mid(lay.T, t), 0) / g.when.length;
    const jx = x0 + GAP_X / 2;
    joins.push({ x: jx, y: jy, lit: allMet, key: `j${gi}` });
    for (const t of g.when) edges.push({ key: `tj-${gi}-${t}`, lit: met(t) === true, d: elbow(x0, lay.mid(lay.T, t), jx, jy, x0 + 14) });
    for (const a of g.actions) edges.push({ key: `ja-${gi}-${a}`, lit: allMet, d: elbow(jx, jy, x1, lay.mid(lay.A, a), x1 - 16) });
  });

  return (
    <div className="wf-view" ref={view} onPointerDown={down} onPointerMove={moveP} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
      style={{ backgroundPosition: `${tf.x}px ${tf.y}px`, backgroundSize: `${20 * tf.k}px ${20 * tf.k}px`, ...(embedded ? { height: Math.round(lay.height * tf.k + 84) } : null) }}>
      <div className="wf-world" style={{ transform: `translate(${tf.x}px, ${tf.y}px) scale(${tf.k})`, width: WORLD_W, height: lay.height }}>
        <svg className="wf-edges" width={WORLD_W} height={lay.height} aria-hidden>
          {edges.map((e) => <path key={e.key} d={e.d} pathLength={1} className={e.lit ? "lit" : undefined} />)}
        </svg>
        {joins.map((j) => <span key={j.key} className={`wf-join${j.lit ? " lit" : ""}`} style={{ left: j.x, top: j.y }}>and</span>)}

        {draft.signals.map((sig: any) => {
          const v = ev?.values?.[sig.id];
          const coin = (sig.kind === "price" || sig.kind === "indicator") && (sig.params?.venue ?? "hyperliquid") === "hyperliquid" && typeof sig.params?.market === "string" ? sig.params.market : null;
          return (
            <div key={sig.id} ref={reg("s:" + sig.id)} className="wf-node signal" style={{ left: X.signal, top: lay.top(lay.S, sig.id), width: W.signal }}>
              <div className="wf-tab">Signal</div>
              <div className="wf-h"><span className="grow">{sig.label}</span><span className="chip">{KIND[sig.kind] ?? sig.kind}</span></div>
              <div className="wf-b">
                {missing[sig.id] ? <div className="wf-note warn">No reading: {missing[sig.id]}</div>
                  : v !== undefined ? <div className="wf-val num">{fmtValue(v, UNIT[sig.kind])}{!running && ev?.at ? <span className="wf-asof">at the last check, {new Date(ev.at).toLocaleDateString([], { month: "short", day: "numeric" })}</span> : null}</div>
                  : !coin || embedded ? <div className="wf-note faint">{running ? "Waiting for the first reading." : "Read when the strategy runs."}</div> : null}
                <Detail d={ev?.detail?.[sig.id]} match={draft.triggers.some((t: any) => t.signal === sig.id && met(t.id) === true)} />
                {embedded ? null : coin ? <PriceChart coin={coin} compact /> : <Spark rows={evals} id={sig.id} />}
              </div>
            </div>
          );
        })}

        {lay.triggers.map((t: any) => {
          const m = met(t.id), sig = sigOf.get(t.signal), v = ev?.values?.[t.signal];
          const none = Boolean(missing[t.signal]);
          return (
            <div key={t.id} ref={reg("t:" + t.id)} className={`wf-node trigger${m === true ? " met" : ""}`} style={{ left: X.trigger, top: lay.top(lay.T, t.id), width: W.trigger }}>
              <div className="wf-h">
                <span className="wf-k grow">Trigger</span>
                {m === true ? <span className="chip good">Met</span> : none ? <span className="chip warn">No reading</span> : m === false ? <span className="chip">Not yet</span> : running ? <span className="chip warn">Checking</span> : null}
              </div>
              <div className="wf-b">
                <div className="wf-say">{t.label}</div>
                <div className="wf-rule">
                  {v !== undefined && <span className="chip info num">{fmtValue(v, UNIT[sig?.kind])}</span>}
                  <span className="faint">{OP[t.op] ?? t.op}{window24(t.windowSecs)}</span>
                  {t.op !== "event" && <Editable label="the threshold" value={t.value} onSave={edit ? (value) => edit({ triggerId: t.id, field: "value", value }) : undefined} />}
                </div>
              </div>
            </div>
          );
        })}

        {draft.actions.map((a: any, i: number) => {
          // with branches the actions fire apart, so a fill is matched to its action by market and side
          const due = (Array.isArray(a.when) && a.when.length ? a.when : draft.triggers.map((t: any) => t.id)).every((t: string) => met(t) === true);
          const f = branched ? filled.find((o: any) => o.market === a.market && (!a.side || o.side === a.side)) : filled[i];
          const ran = Number(runs[a.id] ?? 0);
          const verb = a.kind === "open" ? (a.side === "short" ? "Short" : "Long") : a.kind === "close" ? "Close" : a.kind === "buy" ? "Buy" : "Sell";
          const usdSize = "usd" in a.size ? a.size.usd : undefined;
          return (
            <div key={a.id} ref={reg("a:" + a.id)} className={`wf-node action${f ? " met" : ""}`} style={{ left: X.action, top: lay.top(lay.A, a.id), width: W.action }}>
              <div className="wf-h">
                <span className="wf-k grow">Action</span>
                {f ? <span className={`chip ${f.status === "filled" ? "good" : "info"}`}>{f.status === "filled" ? "Filled" : "Practice fill"}</span>
                  : pending.length > 0 && (!branched || due) ? <span className="chip warn">Asked</span>
                  : running ? <span className="chip">Waiting</span> : null}
              </div>
              <div className="wf-b">
                <div className="wf-say"><b>{verb}</b> {a.market} <span className="faint">on</span> {VENUE[a.venue] ?? a.venue}</div>
                <dl className="wf-kv">
                  <dt>Margin</dt><dd>{usdSize !== undefined ? <Editable label="the margin" prefix="$" value={usdSize} onSave={edit ? (value) => edit({ actionId: a.id, field: "usd", value }) : undefined} /> : <b className="num">{a.size.pctOfBudget}% of budget</b>}</dd>
                  {a.kind === "open" && <><dt>Leverage</dt><dd><Editable label="the leverage" suffix="x" value={a.leverage ?? 1} onSave={edit ? (value) => edit({ actionId: a.id, field: "leverage", value }) : undefined} />{usdSize !== undefined && <span className="faint"> {usd(usdSize * (a.leverage ?? 1))} position</span>}</dd></>}
                  {(a.kind === "open" || a.kind === "buy") && <>
                    <dt>Take</dt><dd><Editable label="the target" prefix="+" suffix="%" value={a.targetPct} onSave={edit ? (value) => edit({ actionId: a.id, field: "targetPct", value }) : undefined} /></dd>
                    <dt>Stop</dt><dd><Editable label="the stop" prefix="-" suffix="%" value={a.stopPct} onSave={edit ? (value) => edit({ actionId: a.id, field: "stopPct", value }) : undefined} /></dd>
                  </>}
                </dl>
                {a.venue === "hyperliquid" && !embedded && <PriceChart coin={a.market} compact />}
                {branched && maxRuns > 1 && <div className="wf-note faint">Ran {ran} of {maxRuns}</div>}
                {(branched ? due : i === 0) && pending.length > 0 && !f && <div className="wf-note warn">tome is asking to place this trade. Approve or reject it in the column on the right.</div>}
              </div>
            </div>
          );
        })}
      </div>
      <div className="wf-ctl" role="group" aria-label="Zoom">
        <button type="button" aria-label="Zoom out" onClick={() => zoom(1 / 1.2)}>−</button>
        <button type="button" aria-label="Zoom in" onClick={() => zoom(1.2)}>+</button>
        <button type="button" className="wide" onClick={() => { touched.current = false; fit(); }}>Fit</button>
      </div>
    </div>
  );
}
