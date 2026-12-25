// The workflow view: a strategy drawn as a live graph, Signal -> Trigger -> Action, left to right.
// Everything on a node comes from the stored draft, the engine's evaluations or a live market read.
// Layout is computed from the draft (three columns, measured node heights); nothing is dragged.
// Narrow pages (under 700px) get the same cards as vertical steps. Replay plays the last recorded firing
// along the edges from the strategy's own evaluations (motion from real data only). `mini` is the same
// graph scaled into a list card, not interactive.
import { networkLabel } from "./networks";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, getStream, usd } from "./api";
import { fmtValue, TradeRequest, UNIT } from "./cards";
import { PriceChart } from "./price-chart";
import { CoinMark, isAddress, logoCoin } from "./coin";

export type SignalItem = {
  id?: string; title: string; by?: string; url?: string; at: string;
  /** reader kind: "x", "news", ... (only when the reader says) */
  source?: string;
  /** bare handle; name is the X display name; avatar only from the reader (the page may not load it) */
  handle?: string; name?: string; avatar?: string;
  /** the item that satisfied the trigger */
  match?: boolean;
  sentiment?: "positive" | "negative" | "neutral";
};
export type SignalDetail = { items?: SignalItem[]; question?: string; url?: string; label?: string };
type Eval = { at?: string; values: Record<string, number>; met: Record<string, any>; fired?: boolean; detail?: Record<string, SignalDetail> | null } | null;
export type PendingRef = { id: string; actionId?: string | null };
export type StrategySpend = { budgetUsd: number | null; perTradeUsd: number | null; maxRuns: number | null; runs: number | null; dailyLossUsd: number | null; expiresAt: string | null; checkEverySecs: number | null; usedUsd: number | null };
export type StrategyRefusal = { actionId: string; reason: "cash" | "limit"; message: string; cashUsd?: number; neededUsd?: number; at?: string } | null;
/** lastEval.met._sentiment[triggerId]: what Claude read this check for a sentiment trigger */
export type SentimentTally = { positive: number; negative: number; neutral: number; unclassified: number; subject?: string | null; reason: null | "cap" | "no_classifier" | "error" };
export type StrategyLive = {
  strategy: any; lastEval: Eval; positions: any[]; orders: any[];
  pending?: PendingRef[];
  /** the lanes contract (docs/WORKFLOW-POLISH.md); absent on an older API */
  spend?: StrategySpend | null; lastCheckedAt?: string | null; refusal?: StrategyRefusal;
  /** the mode Start opens on for a draft (live by default when a wallet is on for every venue; else practice and why) */
  defaultMode?: { mode: "practice" | "alerts" | "live"; reason: string | null };
};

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
            if (d.type === "evaluation") setS((cur) => cur ? { ...cur, lastCheckedAt: new Date().toISOString(), lastEval: { at: new Date().toISOString(), values: d.values ?? {}, met: { ...(d.met ?? {}), _missing: d.missing ?? d.met?._missing ?? {}, ...(d.sentiment ? { _sentiment: d.sentiment } : {}) }, fired: d.fired, detail: d.detail ?? cur.lastEval?.detail ?? null } } : cur);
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

/** Which waiting request belongs to which action: by `actionId`, or the only action there is. The rest are loose. */
export function placePending(draft: any, pending: PendingRef[] | undefined): { byAction: Map<string, PendingRef[]>; loose: PendingRef[] } {
  const byAction = new Map<string, PendingRef[]>(), loose: PendingRef[] = [];
  const ids = new Set<string>((draft?.actions ?? []).map((a: any) => a.id));
  const only = draft?.actions?.length === 1 ? String(draft.actions[0].id) : null;
  for (const p of pending ?? []) {
    const k = p.actionId && ids.has(p.actionId) ? p.actionId : only;
    if (k) byAction.set(k, [...(byAction.get(k) ?? []), p]); else loose.push(p);
  }
  return { byAction, loose };
}

/** A market as people say it: "NVDA" for xyz:NVDA, a short address for a token, "prediction market N, Yes" for a side. */
export function marketName(m: string | null | undefined): string {
  const s = String(m ?? "");
  const o = /^outcome:(\d+):(\w+)$/.exec(s);
  if (o) return `prediction market ${o[1]}, ${o[2] === "yes" ? "Yes" : o[2] === "no" ? "No" : o[2]}`;
  const dex = /^([a-z]+):([A-Za-z0-9]+)$/.exec(s);
  if (dex) return dex[2]!;
  if (isAddress(s)) { const known = logoCoin(s); if (known) return known; }
  if (/^0x[0-9a-fA-F]{40}$/.test(s)) return `${s.slice(0, 6)}\u2026${s.slice(-4)}`;
  if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s)) return `${s.slice(0, 4)}\u2026${s.slice(-4)}`;
  return s;
}

const OP: Record<string, string> = { lt: "less than", lte: "at most", gt: "greater than", gte: "at least", crosses_above: "crosses above", crosses_below: "crosses below", change_pct_gte: "rises by at least", change_pct_lte: "falls by at least", event: "happens", sentiment_positive: "reads as good news", sentiment_negative: "reads as bad news" };
const KIND: Record<string, string> = { price: "Price", funding: "Funding", open_interest: "Open interest", liquidations: "Liquidations", x_posts: "X posts", x_mentions: "X mentions", news: "News", polymarket: "Polymarket", wallet: "Wallet", calendar: "Calendar", forecast: "Forecast", indicator: "Indicator", fear_greed: "Fear and greed", time: "Schedule" };
const VENUE: Record<string, string> = { hyperliquid: "Hyperliquid", solana: "Solana", evm: "Ethereum" };
const FEED = new Set(["x_posts", "x_mentions", "news"]);
const W = { signal: 280, trigger: 236, action: 304 }, GAP_X = 68, GAP_Y = 32, TAB = 24;   // TAB: room for a signal's tab
const X = { signal: 0, trigger: W.signal + GAP_X, action: W.signal + GAP_X + W.trigger + GAP_X };
const WORLD_W = X.action + W.action;
const sentimentOf = (t: any): "positive" | "negative" | null => (t?.op === "sentiment_positive" ? "positive" : t?.op === "sentiment_negative" ? "negative" : null);

function window24(secs?: number) {
  if (!secs) return "";
  return secs >= 86400 ? ` over ${Math.round(secs / 86400)} d` : secs >= 3600 ? ` over ${Math.round(secs / 3600)} h` : ` over ${Math.round(secs / 60)} min`;
}
const stamp = (iso: string) => new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** A right-angle path with rounded corners from (x1,y1) to (x2,y2), turning at mx. */
function elbow(x1: number, y1: number, x2: number, y2: number, mx: number) {
  const r = Math.min(10, Math.abs(y2 - y1) / 2, Math.abs(mx - x1), Math.abs(x2 - mx));
  if (r < 1) return `M${x1} ${y1}L${x2} ${y2}`;
  const d = y2 > y1 ? 1 : -1;
  return `M${x1} ${y1}H${mx - r}Q${mx} ${y1} ${mx} ${y1 + d * r}V${y2 - d * r}Q${mx} ${y2} ${mx + r} ${y2}H${x2}`;
}

// ------------------------------------------------------------------------------------------- icons
export const Svg = ({ children, size = 14, label }: { children: React.ReactNode; size?: number; label?: string }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden={label ? undefined : true} role={label ? "img" : undefined} aria-label={label}>{children}</svg>
);
const IcoSignal = () => <Svg><path d="M4.9 19.1a10 10 0 0 1 0-14.2" /><path d="M7.8 16.2a6 6 0 0 1 0-8.4" /><circle cx="12" cy="12" r="2" /><path d="M16.2 7.8a6 6 0 0 1 0 8.4" /><path d="M19.1 4.9a10 10 0 0 1 0 14.2" /></Svg>;
const IcoTrigger = () => <Svg><path d="M5 22h14" /><path d="M5 2h14" /><path d="M17 22v-4.2a2 2 0 0 0-.6-1.4L12 12l-4.4 4.4a2 2 0 0 0-.6 1.4V22" /><path d="M7 2v4.2a2 2 0 0 0 .6 1.4L12 12l4.4-4.4a2 2 0 0 0 .6-1.4V2" /></Svg>;
const IcoAction = () => <Svg><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8Z" /></Svg>;
const IcoCheck = () => <Svg size={11}><path d="M20 6 9 17l-5-5" /></Svg>;
const IcoClock = () => <Svg size={11}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></Svg>;
const IcoChevron = ({ open }: { open: boolean }) => <Svg size={14}><path d={open ? "m18 15-6-6-6 6" : "m6 9 6 6 6-6"} /></Svg>;
const IcoReplay = () => <Svg size={16}><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /></Svg>;
const IcoUp = () => <Svg size={11}><path d="M7 17 17 7" /><path d="M8 7h9v9" /></Svg>;
const IcoDown = () => <Svg size={11}><path d="M7 7l10 10" /><path d="M17 8v9H8" /></Svg>;
const IcoCoin = () => <Svg size={12}><circle cx="12" cy="12" r="9" /><path d="M14.5 9a2.5 2 0 0 0-2.5-1.5c-1.4 0-2.5.7-2.5 2s1.1 1.7 2.5 2 2.5.8 2.5 2-1.1 2-2.5 2a2.5 2 0 0 1-2.5-1.5" /><path d="M12 6v1.5M12 16.5V18" /></Svg>;
const IcoLayers = () => <Svg size={12}><path d="m12 2 9 5-9 5-9-5 9-5Z" /><path d="m3 12 9 5 9-5" /><path d="m3 17 9 5 9-5" /></Svg>;
const IcoShield = () => <Svg size={12}><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" /></Svg>;
const IcoRepeat = () => <Svg size={12}><path d="m17 2 4 4-4 4" /><path d="M3 11v-1a4 4 0 0 1 4-4h14" /><path d="m7 22-4-4 4-4" /><path d="M21 13v1a4 4 0 0 1-4 4H3" /></Svg>;

/** A source mark for a signal: a letter badge per reader kind (no brand logos drawn). */
function SourceMark({ kind, source }: { kind: string; source?: string }) {
  const s = source ?? (kind.startsWith("x_") ? "x" : kind === "news" ? "news" : kind);
  if (s === "x") return <span className="wf-src x" role="img" aria-label="X">X</span>;
  if (s === "news") return <span className="wf-src" role="img" aria-label="News"><Svg size={12}><path d="M4 22h14a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v16a2 2 0 0 1-2 2Zm0 0a2 2 0 0 1-2-2v-9c0-1.1.9-2 2-2h2" /><path d="M18 14h-8M15 18h-5M10 6h8v4h-8z" /></Svg></span>;
  if (kind === "price" || kind === "indicator" || kind === "funding" || kind === "open_interest") return <span className="wf-src" role="img" aria-label={KIND[kind] ?? kind}><Svg size={12}><path d="M3 3v18h18" /><path d="m7 15 4-4 3 3 5-6" /></Svg></span>;
  if (kind === "time" || kind === "calendar") return <span className="wf-src" role="img" aria-label={KIND[kind] ?? kind}><Svg size={12}><rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></Svg></span>;
  return <span className="wf-src" role="img" aria-label={KIND[kind] ?? kind}><IcoSignal /></span>;
}

/** Initials for a byline when there is no picture (or the page may not load one). */
function Avatar({ by, src }: { by?: string; src?: string }) {
  const [bad, setBad] = useState(false);
  const letters = (by ?? "?").replace(/^@/, "").replace(/^the\s+/i, "").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";
  if (src && !bad) return <img className="wf-av" src={src} alt="" referrerPolicy="no-referrer" loading="lazy" onError={() => setBad(true)} />;
  return <span className="wf-av" aria-hidden>{letters}</span>;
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

/** A post or headline as a card: byline, handle, time, Match, the text, a link out. */
function Post({ it, match, more }: { it: SignalItem; match: boolean; more: number }) {
  const news = it.source === "news";
  // X items: name is the display name, by is "@handle"; news items: by is the outlet
  const handle = (it.handle ?? (it.by?.startsWith("@") ? it.by : ""))?.replace(/^@/, "") || null;
  const who = it.name ?? (it.by && !it.by.startsWith("@") ? it.by : handle ? `@${handle}` : undefined);
  return (
    <div className="wf-post">
      <div className="wf-post-h">
        <Avatar by={who} src={it.avatar} />
        <div className="wf-post-who">
          {who && <b>{who}</b>}
          {handle && <span className="faint">@{handle}</span>}
        </div>
        <span className="faint wf-post-at">{stamp(it.at)}</span>
      </div>
      {(match || it.sentiment) && (
        <div className="wf-post-tags">
          {match && <span className="chip good">Match</span>}
          {it.sentiment && it.sentiment !== "neutral" && <span className={`chip ${it.sentiment === "positive" ? "good" : "bad"}`}>{it.sentiment === "positive" ? "Reads positive" : "Reads negative"}</span>}
          {it.sentiment === "neutral" && <span className="chip">Reads neutral</span>}
        </div>
      )}
      <div className="wf-post-t">{it.title}</div>
      {(it.url || more > 0) && (
        <div className="wf-post-f">
          {more > 0 && <span className="faint">and {more} more</span>}
          <span className="grow" />
          {it.url && <a href={it.url} target="_blank" rel="noreferrer">{news ? "Read article" : "View post"}</a>}
        </div>
      )}
    </div>
  );
}

/** What a reading was about: the newest post or headline, the market's question, or the index's word. */
export function Detail({ d, match = false }: { d?: SignalDetail | null; match?: boolean }) {
  if (!d) return null;
  const items = d.items ?? [];
  // the reader marks the item that satisfied the trigger; an older reader does not, so the newest stands in
  const marked = items.findIndex((x) => x.match === true);
  const it = marked >= 0 ? items[marked] : items[0];
  return (
    <div className="wf-detail">
      {d.label && <span className="chip">{d.label}</span>}
      {d.question && <div className="wf-q">{d.url ? <a href={d.url} target="_blank" rel="noreferrer">{d.question}</a> : d.question}</div>}
      {it && <Post it={it} match={marked >= 0 || (items.every((x) => x.match === undefined) && match)} more={items.length - 1} />}
    </div>
  );
}

export type WorkflowEdit = { actionId: string; field: "usd" | "leverage" | "stopPct" | "targetPct"; value: number } | { triggerId: string; field: "value"; value: number };

function Editable({ value, suffix = "", prefix = "", onSave, label }: { value: number | undefined; prefix?: string; suffix?: string; onSave?: (v: number) => void; label: string }) {
  const [on, setOn] = useState(false);
  const [text, setText] = useState("");
  if (!onSave) return <b className="num">{value === undefined ? "none" : `${prefix}${value}${suffix}`}</b>;
  if (!on) return (
    <button type="button" className="wf-edit" aria-label={`Change ${label}, now ${value === undefined ? "none" : `${prefix}${value}${suffix}`}`} onClick={() => { setText(value === undefined ? "" : String(value)); setOn(true); }}>
      <b className="num">{value === undefined ? "none" : `${prefix}${value}${suffix}`}</b>
      <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M12 20h9" /><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>
    </button>
  );
  const done = () => { const v = Number(text); setOn(false); if (text.trim() && Number.isFinite(v) && v > 0 && v !== value) onSave(v); };
  return <input className="wf-input num" autoFocus inputMode="decimal" aria-label={label} value={text} onChange={(e) => setText(e.target.value)} onBlur={done} onKeyDown={(e) => { if (e.key === "Enter") done(); if (e.key === "Escape") setOn(false); }} />;
}

// ------------------------------------------------------------------------- prediction market reads
const outcomeReads = new Map<string, Promise<any>>();
/** One prediction market (question, both sides' prices), read once per page. */
function useOutcome(market: string | null, network?: string) {
  const m = market ? /^outcome:(\d+):(\w+)$/.exec(market) : null;
  const [o, setO] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!m) return;
    const id = m[1]!, key = `${id}:${network ?? ""}`;
    let on = true;
    let p = outcomeReads.get(key);
    if (!p) { p = api(`/api/outcomes/${id}${network === "mainnet" ? "?network=mainnet" : ""}`); outcomeReads.set(key, p); p.catch(() => outcomeReads.delete(key)); }
    p.then((r) => { if (on) setO(r); }).catch((e) => { if (on) setErr((e as Error).message); });
    return () => { on = false; };
  }, [market, network]);
  if (!m) return null;
  const side = o?.sides?.find((s: any) => s.side === m[2]) ?? null;
  return { id: m[1]!, side: m[2]!, market: o, sideRow: side, err };
}

// ------------------------------------------------------------------------------------------- nodes
/** where a node sits on the canvas (left out in the vertical steps) */
type Pos = { left: number; top: number; width: number };
type NodeShell = { kind: "signal" | "trigger" | "action"; title: React.ReactNode; chip?: React.ReactNode; open: boolean; onToggle: () => void; className?: string; style?: Pos; refEl?: (el: HTMLDivElement | null) => void; children: React.ReactNode; label: string };
function Node({ kind, title, chip, open, onToggle, className = "", style, refEl, children, label }: NodeShell) {
  const bodyId = useId();
  return (
    <div ref={refEl} className={`wf-node ${kind} ${className}`.trim()} style={style} role="group" aria-label={label}>
      {kind === "signal" && <div className="wf-tab"><IcoSignal /> Signal</div>}
      <div className="wf-h">
        {kind !== "signal" && <span className="wf-k">{kind === "trigger" ? <IcoTrigger /> : <IcoAction />}{kind === "trigger" ? "Trigger" : "Action"}</span>}
        {kind === "signal" && <span className="wf-k-title">{title}</span>}
        <span className="grow" />
        {chip}
        <button type="button" className="wf-fold" aria-expanded={open} aria-controls={bodyId} aria-label={open ? `Collapse ${label}` : `Expand ${label}`} onClick={onToggle}><IcoChevron open={open} /></button>
      </div>
      {kind !== "signal" && !open && <div className="wf-sum">{title}</div>}
      <div id={bodyId} className="wf-b" hidden={!open}>{children}</div>
    </div>
  );
}

/** A trigger named inline: inside a sentence the whole name is marked; on the trigger itself only the sentiment is a chip. */
function TriggerChip({ t, plain = false }: { t: any; plain?: boolean }) {
  const s = sentimentOf(t);
  if (plain) return s ? <span className="wf-tline"><span className={`chip ${s === "positive" ? "good" : "bad"} wf-schip`}>{s === "positive" ? <IcoUp /> : <IcoDown />}{s === "positive" ? "Positive" : "Negative"}</span> {t.label}</span> : <span>{t.label}</span>;
  if (!s) return <span className="wf-inl">{t.label}</span>;
  return <span className={`wf-inl ${s}`}><span className="wf-sent">{s === "positive" ? <IcoUp /> : <IcoDown />}{s === "positive" ? "Positive" : "Negative"}</span> {t.label}</span>;
}

type EvalRow = { at: string; values: Record<string, number>; met: Record<string, any>; fired?: boolean };

/**
 * embedded: inside a scrolling page (a chat card), so a plain wheel scrolls the page and only pinch zooms.
 * mini: a list card's picture of the graph; fits its box, nothing to click, no replay.
 */
export function Workflow({ id, live, draft: shown, onEdit, readOnly = false, embedded = false, mini = false, requestsInNodes = false, cashUsd, steps = false }: {
  id: string; live: StrategyLive | null; draft?: any; onEdit?: (e: WorkflowEdit) => void; readOnly?: boolean; embedded?: boolean; mini?: boolean;
  /** show each waiting trade request inside its action node (the strategy page) */
  requestsInNodes?: boolean;
  /** practice USDC not in a position, for "cash after" on a waiting request */
  cashUsd?: number | null;
  /** draw vertical steps instead of the canvas (narrow pages) */
  steps?: boolean;
}) {
  const draft = shown ?? live?.strategy?.draft;
  const old = Boolean(shown);                       // an older revision: structure only, no live state
  const ev = old ? null : live?.lastEval ?? null;
  const status: string = live?.strategy?.status ?? "draft";
  const running = !old && status === "running";
  const edit = readOnly || mini || old || running ? undefined : onEdit;
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const [evals, setEvals] = useState<EvalRow[]>([]);
  useEffect(() => {
    if (old || mini) return;
    let on = true;
    const load = () => api<{ rows: any[] }>(`/api/strategies/${id}/evaluations?limit=200`).then((r) => { if (on) setEvals(r.rows ?? []); }).catch(() => {});
    load(); const t = setInterval(load, 60000);
    return () => { on = false; clearInterval(t); };
  }, [id, old, mini]);

  // collapsed nodes, by key
  const [shut, setShut] = useState<Set<string>>(() => new Set());
  const toggle = (k: string) => setShut((cur) => { const n = new Set(cur); if (n.has(k)) n.delete(k); else n.add(k); return n; });

  // measured heights -> positions
  const els = useRef(new Map<string, HTMLDivElement>());
  const [hs, setHs] = useState<Record<string, number>>({});
  const reg = (key: string) => (el: HTMLDivElement | null) => { if (el) els.current.set(key, el); else els.current.delete(key); };
  useLayoutEffect(() => {
    if (steps) return;
    const measure = () => {
      const next: Record<string, number> = {};
      els.current.forEach((el, k) => { next[k] = el.offsetHeight; });
      setHs((cur) => (Object.keys(next).length === Object.keys(cur).length && Object.keys(next).every((k) => cur[k] === next[k]) ? cur : next));
    };
    measure();
    const ro = new ResizeObserver(measure);
    els.current.forEach((el) => ro.observe(el));
    return () => ro.disconnect();
  }, [draft, steps, live?.pending?.length]);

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
    const S = col(draft.signals, "s:", GAP_Y + TAB), T = col(triggers, "t:", GAP_Y * 3), A = col(draft.actions, "a:", GAP_Y * 1.5);
    const height = Math.max(S.total, T.total, A.total, 120);
    const off = (c: { total: number }) => (height - c.total) / 2;
    // an edge meets a node near its top half, so a tall node (a chart, a request) still reads as joined at its header
    const mid = (c: { pos: Record<string, { y: number; h: number }>; total: number }, k: string) => off(c) + (c.pos[k]?.y ?? 0) + Math.min((c.pos[k]?.h ?? 0) / 2, 120);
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
    // embedded: fit the width and let the box take the height it needs; a page or a mini: fit both
    const pad = mini ? 16 : 28;
    const kw = (el.clientWidth - (embedded ? 32 : pad)) / WORLD_W, kh = (el.clientHeight - (mini ? 16 : 96)) / lay.height;
    // a page keeps the cards readable: a graph much taller than the box (a request open in a node) is fitted
    // to the width and starts at the top, and the rest is a pan or a scroll away
    const k = embedded ? Math.min(1, kw) : mini ? Math.min(kw, kh) : Math.min(1, kw, Math.max(kh, kw * 0.92));
    const kk = mini ? k : Math.max(0.35, k);
    setTf({ k: kk, x: (el.clientWidth - WORLD_W * kk) / 2, y: embedded ? 28 : Math.max(mini ? 8 : 36, (el.clientHeight - lay.height * kk) / 2) });
  }, [lay, embedded, mini]);
  useEffect(() => { if (!touched.current && lay && Object.keys(hs).length) fit(); }, [lay, hs, fit]);
  useEffect(() => {
    const el = view.current; if (!el || steps) return;
    const ro = new ResizeObserver(() => { if (!touched.current) fit(); });
    ro.observe(el); return () => ro.disconnect();
  }, [fit, steps, Boolean(draft && lay)]);
  const drag = useRef<{ x: number; y: number; tx: number; ty: number } | null>(null);
  const down = (e: React.PointerEvent) => {
    if (mini || (e.target as HTMLElement).closest(".wf-node, .wf-ctl, .wf-replay")) return;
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
    const el = view.current; if (!el || steps || mini) return;
    const wheel = (e: WheelEvent) => {
      if (embedded && !(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) { const r = el.getBoundingClientRect(); zoom(Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top); }
      else { touched.current = true; setTf((t) => ({ ...t, x: t.x - e.deltaX, y: t.y - e.deltaY })); }
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [embedded, steps, mini, Boolean(draft && lay)]);   // the view only exists once there is a draft to lay out

  // Replay: the last firing (else the last check), lit in order: signals, edges into triggers, triggers, edges into actions, actions
  const [rp, setRp] = useState<{ row: EvalRow; step: number; fired: boolean } | null>(null);
  const rpTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => rpTimers.current.forEach(clearTimeout), []);
  const lastFire = useMemo(() => {
    for (let i = evals.length - 1; i >= 0; i--) if (evals[i]!.fired) return { row: evals[i]!, fired: true };
    return evals.length ? { row: evals[evals.length - 1]!, fired: false } : null;
  }, [evals]);
  const STEP = 520;
  const replay = () => {
    if (!lastFire) return;
    rpTimers.current.forEach(clearTimeout); rpTimers.current = [];
    const still = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (still) {
      // no motion: the final picture at once, held long enough to read
      setRp({ ...lastFire, step: 4 });
      rpTimers.current.push(setTimeout(() => setRp(null), 5000));
      return;
    }
    setRp({ ...lastFire, step: 0 });
    [1, 2, 3, 4].forEach((s) => rpTimers.current.push(setTimeout(() => setRp((c) => (c ? { ...c, step: s } : c)), s * STEP)));
    rpTimers.current.push(setTimeout(() => setRp(null), 4 * STEP + 2800));
  };

  if (!draft || !lay) return (
    <div className="wf-view wf-loading" aria-busy="true" aria-label="Loading the workflow">
      <div className="wf-skel" style={{ left: "6%", top: "34%", width: "24%", height: 150 }} />
      <div className="wf-skel" style={{ left: "38%", top: "22%", width: "20%", height: 76 }} />
      <div className="wf-skel" style={{ left: "38%", top: "60%", width: "20%", height: 76 }} />
      <div className="wf-skel" style={{ left: "66%", top: "14%", width: "26%", height: 200 }} />
      <div className="wf-skel" style={{ left: "66%", top: "58%", width: "26%", height: 170 }} />
    </div>
  );

  const metNow = (tid: string): boolean | null | undefined => ev?.met?.[tid];
  const metIn = (row: EvalRow | null, tid: string) => row?.met?.[tid];
  const missing: Record<string, string> = ev?.met?._missing ?? {};
  const filled = (live?.orders ?? []).filter((o: any) => o.status === "filled" || o.status === "practice");
  const placed = old ? { byAction: new Map<string, PendingRef[]>(), loose: [] as PendingRef[] } : placePending(draft, live?.pending);
  const sigOf = new Map<string, any>(draft.signals.map((x: any) => [x.id, x]));
  const trigOf = new Map<string, any>(draft.triggers.map((x: any) => [x.id, x]));
  const branched = draft.actions.some((a: any) => Array.isArray(a.when) && a.when.length);
  const runs: Record<string, number> = (!old && live?.strategy?.action_runs) || {};
  const maxRuns = Number(live?.spend?.maxRuns ?? draft.limits?.maxRuns ?? 1);
  const refusal = old ? null : live?.refusal ?? null;
  const whenOf = (a: any): string[] => (Array.isArray(a.when) && a.when.length ? a.when : draft.triggers.map((t: any) => t.id));
  const ranOf = (a: any) => Number(branched ? runs[a.id] ?? filled.filter((o: any) => o.market === a.market && (!a.side || o.side === a.side)).length : live?.strategy?.runs ?? 0);

  // replay state per element: which step lights what
  const rpRow = rp?.row ?? null;
  const rpDue = (a: any) => Boolean(a) && whenOf(a).every((t) => metIn(rpRow, t) === true);
  const rpSig = (sid: string) => rp !== null && draft.triggers.some((t: any) => t.signal === sid && metIn(rpRow, t.id) === true);
  const rpTrig = (tid: string) => rp !== null && rp.step >= 2 && metIn(rpRow, tid) === true;
  const rpEdgeST = (tid: string) => rp !== null && rp.step >= 1 && metIn(rpRow, tid) === true;
  const rpEdgeTA = (tids: string[], aid?: string) => rp !== null && rp.step >= 3 && tids.every((t) => metIn(rpRow, t) === true) && (!aid || rpDue(draft.actions.find((x: any) => x.id === aid)));
  const rpAct = (a: any) => rp !== null && rp.step >= 4 && rpDue(a);

  const edges: { d: string; lit: boolean; rp: boolean; key: string; arrow: boolean }[] = [];
  for (const t of lay.triggers) {
    edges.push({ key: `s-${t.id}`, arrow: true, lit: metNow(t.id) === true, rp: rpEdgeST(t.id), d: elbow(X.signal + W.signal, lay.mid(lay.S, t.signal), X.trigger - 3, lay.mid(lay.T, t.id), X.signal + W.signal + GAP_X / 2) });
  }
  const joins: { x: number; y: number; lit: boolean; rp: boolean; key: string }[] = [];
  const x0 = X.trigger + W.trigger, x1 = X.action - 3;
  lay.groups.forEach((g, gi) => {
    const allMet = g.when.every((t) => metNow(t) === true);
    if (g.when.length === 1) {
      for (const a of g.actions) edges.push({ key: `t-${g.when[0]}-${a}`, arrow: true, lit: allMet, rp: rpEdgeTA(g.when, a), d: elbow(x0, lay.mid(lay.T, g.when[0]!), x1, lay.mid(lay.A, a), x0 + GAP_X / 2) });
      return;
    }
    const jy = g.when.reduce((sum, t) => sum + lay.mid(lay.T, t), 0) / g.when.length;
    const jx = x0 + GAP_X / 2;
    joins.push({ x: jx, y: jy, lit: allMet, rp: rpEdgeTA(g.when), key: `j${gi}` });
    for (const t of g.when) edges.push({ key: `tj-${gi}-${t}`, arrow: false, lit: metNow(t) === true, rp: rp !== null && rp.step >= 3 && metIn(rpRow, t) === true, d: elbow(x0, lay.mid(lay.T, t), jx - 14, jy, x0 + 14) });
    for (const a of g.actions) edges.push({ key: `ja-${gi}-${a}`, arrow: true, lit: allMet, rp: rpEdgeTA(g.when, a), d: elbow(jx + 14, jy, x1, lay.mid(lay.A, a), x1 - 16) });
  });

  // ---------------------------------------------------------------------------- node renderers
  const signalNode = (sig: any, style?: Pos) => {
    const v = ev?.values?.[sig.id];
    // a price chart only for a price signal: an indicator or funding reading is not the market's price
    const coin = sig.kind === "price" && (sig.params?.venue ?? "hyperliquid") === "hyperliquid" && typeof sig.params?.market === "string" ? sig.params.market : null;
    const det = ev?.detail?.[sig.id];
    const src = det?.items?.find((x) => x.source)?.source;
    const k = "s:" + sig.id;
    const feed = FEED.has(sig.kind);
    const about = sig.params?.handle ? ` from @${String(sig.params.handle).replace(/^@/, "")}` : sig.params?.query ? ` about "${sig.params.query}"` : "";
    return (
      <Node key={sig.id} kind="signal" label={`Signal: ${sig.label}`} refEl={reg(k)} style={style} open={!shut.has(k)} onToggle={() => toggle(k)}
        className={rpSig(sig.id) ? "rp" : ""}
        title={<><SourceMark kind={sig.kind} source={src} /><span className="wf-name">{sig.label}</span></>}>
        {missing[sig.id] ? <div className="wf-note warn">No reading: {missing[sig.id]}</div>
          : v !== undefined && !feed ? <div className="wf-val num">{fmtValue(v, UNIT[sig.kind])}{!running && ev?.at ? <span className="wf-asof">at the last check, {new Date(ev.at).toLocaleDateString([], { month: "short", day: "numeric" })}</span> : null}</div>
          : v !== undefined && feed && !det?.items?.length ? <div className="wf-note faint">{fmtValue(v, UNIT[sig.kind])} {sig.kind === "news" ? "headlines" : "posts"} at the last check, none to show.</div>
          : !det && (!coin || embedded) ? <div className="wf-note faint">{running ? "Waiting for the first reading." : feed ? `Watches ${KIND[sig.kind]?.toLowerCase() ?? sig.kind}${about}. The matching post shows here once it runs.` : "Read when the strategy runs."}</div> : null}
        <Detail d={det} match={draft.triggers.some((t: any) => t.signal === sig.id && metNow(t.id) === true)} />
        {embedded ? null : coin ? <PriceChart coin={coin} compact /> : feed ? null : <Spark rows={evals} id={sig.id} />}
      </Node>
    );
  };

  const triggerNode = (t: any, style?: Pos) => {
    const m = metNow(t.id), sig = sigOf.get(t.signal), v = ev?.values?.[t.signal];
    const s = sentimentOf(t);
    const tally: SentimentTally | undefined = ev?.met?._sentiment?.[t.id];
    // a sentiment trigger with met === null had nothing it could read (past the cap, no classifier, an error)
    const none = Boolean(missing[t.signal]) || (s !== null && m === null && ev !== null);
    const k = "t:" + t.id;
    const chip = m === true ? <span className="chip good"><IcoCheck />Met</span> : none ? <span className="chip warn">No reading</span> : m === false ? <span className="chip">Not met</span> : running ? <span className="chip warn">Checking</span> : null;
    return (
      <Node key={t.id} kind="trigger" label={`Trigger: ${t.label}`} refEl={reg(k)} style={style} open={!shut.has(k)} onToggle={() => toggle(k)}
        className={`${m === true ? "met" : ""}${rpTrig(t.id) ? " rp" : ""}`} chip={chip} title={<TriggerChip t={t} plain />}>
        {s ? (
          <div className="wf-say"><TriggerChip t={t} plain /></div>
        ) : (
          <>
            <div className="wf-say">{t.label}</div>
            <div className="wf-rule">
              {v !== undefined && <span className="chip info num">{fmtValue(v, UNIT[sig?.kind])}</span>}
              <span className="faint">{OP[t.op] ?? t.op}{window24(t.windowSecs)}</span>
              {t.op !== "event" && <Editable label="the threshold" value={t.value} onSave={edit ? (value) => edit({ triggerId: t.id, field: "value", value }) : undefined} />}
            </div>
          </>
        )}
        {s && tally && (
          <div className="wf-tally">
            <span><b className="num">{tally.positive}</b> positive</span>
            <span><b className="num">{tally.negative}</b> negative</span>
            <span><b className="num">{tally.neutral}</b> neutral</span>
            {tally.unclassified > 0 && <span className="faint">{tally.unclassified} not read</span>}
          </div>
        )}
        {s && Number(t.value ?? 1) > 1 && <div className="wf-note faint">Needs at least {t.value} {s} posts in one check.</div>}
        {s && tally?.reason && <div className="wf-note warn">{tally.reason === "cap" ? "Past today's reading limit: new posts are read again tomorrow." : tally.reason === "no_classifier" ? "No model is set up to read posts, so this trigger cannot hold." : "Reading the posts failed this check. It tries again on the next one."}</div>}
      </Node>
    );
  };

  const actionNode = (a: any, style?: Pos) => {
    const k = "a:" + a.id;
    const due = whenOf(a).every((t: string) => metNow(t) === true);
    const ran = ranOf(a);
    const asks = (placed.byAction.get(a.id) ?? []).length > 0 || (placed.loose.length > 0 && (!branched || due));
    const refused = refusal && refusal.actionId === a.id;
    const chip = old ? null
      : asks ? <span className="chip warn">Needs your answer</span>
      : refused ? <span className="chip bad">{refusal!.reason === "cash" ? "Not enough cash" : "Held"}</span>
      : ran > 0 ? <span className="chip good"><IcoCheck />Completed {ran}{"\u00d7"}</span>
      : running ? <span className="chip"><IcoClock />Waiting</span> : null;
    const verb = a.kind === "open" ? (a.side === "short" ? "Short" : "Long") : a.kind === "close" ? "Close" : a.kind === "buy" ? "Buy" : "Sell";
    return (
      <Node key={a.id} kind="action" label={`Action: ${verb} ${marketName(a.market)}`} refEl={reg(k)} style={style} open={!shut.has(k)} onToggle={() => toggle(k)}
        className={`${ran > 0 ? "met" : ""}${rpAct(a) ? " rp" : ""}`} chip={chip}
        title={<span>{verb} {marketName(a.market)}</span>}>
        <ActionBody a={a} ran={ran} trigOf={trigOf} whenOf={whenOf} edit={edit} embedded={embedded} maxRuns={maxRuns}
          reqs={placed.byAction.get(a.id) ?? []} refusal={refusal && refusal.actionId === a.id ? refusal : null}
          positions={old ? [] : live?.positions ?? []} requestsInNodes={requestsInNodes && !mini} cashUsd={cashUsd} steps={steps} quiet={mini} />
      </Node>
    );
  };

  const replayBox = !old && !embedded && !mini && (
    <div className="wf-replay">
      {rp && <span className="wf-replay-say" role="status">{rp.fired ? `Replaying the firing of ${stamp(rp.row.at)}` : `The last check, ${stamp(rp.row.at)}. Nothing fired.`}</span>}
      <button type="button" className="wf-replay-b" disabled={!lastFire} onClick={replay} title={lastFire ? "Play the last firing along the graph" : "Nothing to replay until the strategy has run"}>
        <IcoReplay />Replay
      </button>
    </div>
  );

  if (steps) {
    return (
      <div className={`wf-steps${rp ? " replaying" : ""}`}>
        <div className="wf-steps-col">{draft.signals.map((s: any) => signalNode(s))}</div>
        <div className={`wf-step-line${rp && rp.step >= 1 ? " rp" : ""}`} aria-hidden />
        <div className="wf-steps-col">{lay.triggers.map((t: any) => triggerNode(t))}</div>
        <div className={`wf-step-line${rp && rp.step >= 3 ? " rp" : ""}`} aria-hidden />
        <div className="wf-steps-col">{draft.actions.map((a: any) => actionNode(a))}</div>
        {replayBox}
      </div>
    );
  }

  return (
    <div className={`wf-view${rp ? " replaying" : ""}${mini ? " mini" : ""}`} ref={view} onPointerDown={down} onPointerMove={moveP} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
      {...(mini ? { inert: true, "aria-hidden": true } : {})}
      style={{ backgroundPosition: `${tf.x}px ${tf.y}px`, backgroundSize: `${16 * tf.k}px ${16 * tf.k}px`, ...(embedded ? { height: Math.round(lay.height * tf.k + 84) } : null) }}>
      <div className="wf-world" style={{ transform: `translate(${tf.x}px, ${tf.y}px) scale(${tf.k})`, width: WORLD_W, height: lay.height }}>
        <svg className="wf-edges" width={WORLD_W} height={lay.height} aria-hidden>
          <defs>
            <marker id={`wfa${uid}`} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0.5 7 4 0 7.5Z" className="wf-arrow" /></marker>
            <marker id={`wfl${uid}`} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0.5 7 4 0 7.5Z" className="wf-arrow lit" /></marker>
          </defs>
          {edges.map((e) => <path key={e.key} d={e.d} className={e.lit ? "lit" : undefined} markerEnd={e.arrow ? `url(#${e.lit ? "wfl" : "wfa"}${uid})` : undefined} />)}
          {edges.filter((e) => e.rp).map((e) => <path key={"rp" + e.key} d={e.d} pathLength={1} className="rp" />)}
        </svg>
        {joins.map((j) => <span key={j.key} className={`wf-join${j.lit ? " lit" : ""}${j.rp ? " rp" : ""}`} style={{ left: j.x, top: j.y }}>and</span>)}
        {draft.signals.map((sig: any) => signalNode(sig, { left: X.signal, top: lay.top(lay.S, sig.id), width: W.signal }))}
        {lay.triggers.map((t: any) => triggerNode(t, { left: X.trigger, top: lay.top(lay.T, t.id), width: W.trigger }))}
        {draft.actions.map((a: any) => actionNode(a, { left: X.action, top: lay.top(lay.A, a.id), width: W.action }))}
      </div>
      {!mini && (
        <div className="wf-ctl" role="group" aria-label="Zoom">
          <button type="button" aria-label="Zoom out" onClick={() => zoom(1 / 1.2)}>{"\u2212"}</button>
          <button type="button" aria-label="Zoom in" onClick={() => zoom(1.2)}>+</button>
          <button type="button" className="wide" onClick={() => { touched.current = false; fit(); }}>Fit</button>
        </div>
      )}
      {replayBox}
    </div>
  );
}

/** The inside of an action node: the sentence, the market, its chart, the footer, a refusal, a waiting request. */
function ActionBody({ a, ran, trigOf, whenOf, edit, embedded, maxRuns, reqs, refusal, positions, requestsInNodes, cashUsd, steps, quiet = false }: {
  a: any; ran: number; trigOf: Map<string, any>; whenOf: (a: any) => string[]; edit?: (e: WorkflowEdit) => void; embedded: boolean; maxRuns: number;
  reqs: PendingRef[]; refusal: StrategyRefusal; positions: any[]; requestsInNodes: boolean; cashUsd?: number | null; steps: boolean; quiet?: boolean;
}) {
  const out = useOutcome(typeof a.market === "string" && a.market.startsWith("outcome:") ? a.market : null, a.network);
  const usdSize: number | undefined = "usd" in a.size ? a.size.usd : undefined;
  const ts = whenOf(a).map((x) => trigOf.get(x)).filter(Boolean);
  const lead = ts.length === 1 ? (sentimentOf(ts[0]) ? <>If <TriggerChip t={ts[0]} /> says yes, </> : <>When <TriggerChip t={ts[0]} />, </>) : ts.length > 1 ? <>When all {ts.length} triggers hold, </> : null;
  const verb0 = a.kind === "open" ? (a.side === "short" ? "short" : "long") : a.kind === "close" ? "close" : a.kind === "buy" ? "buy" : "sell";
  const verb = lead ? verb0 : verb0[0]!.toUpperCase() + verb0.slice(1);
  const sideName = out ? (out.sideRow?.name ?? (out.side === "yes" ? "Yes" : out.side === "no" ? "No" : out.side)) : null;
  const saveUsd = edit ? (value: number) => edit({ actionId: a.id, field: "usd", value }) : undefined;
  const amount = usdSize !== undefined ? <Editable label="the amount" prefix="$" value={usdSize} onSave={saveUsd} /> : <b>{a.size.pctOfBudget}% of the budget</b>;
  const name = sideName ?? marketName(a.market);
  const letter = <span className="wf-badge" aria-hidden>{name[0]}</span>;
  const ticker = <span className="wf-tick">{out ? letter : <CoinMark market={a.market} className="wf-badge coin" fallback={letter} />}{name}</span>;
  const where = networkLabel(a.venue, a.network);
  const venue = VENUE[a.venue] ?? a.venue;
  const open = positions.filter((p: any) => !p.closed_at && p.market === a.market && (!a.side || p.side === a.side));
  return (
    <>
      <div className="wf-say">
        {lead}{verb}{" "}
        {out ? <>{amount} of {ticker} shares</>
          : a.kind === "buy" || a.kind === "sell" ? <>{amount} of {ticker}{a.venue !== "hyperliquid" ? <> on {where}</> : null}</>
          : <>{ticker} on <span className="wf-tick"><span className="wf-badge venue" aria-hidden>{venue[0]}</span>{venue}</span></>}
      </div>
      {out && (
        <div className="wf-q-box">
          <span className="wf-badge q" aria-hidden>?</span>
          <span>{out.market?.question ?? (out.err ? `Prediction market ${out.id} could not be read: ${out.err}` : "Reading the market.")}</span>
        </div>
      )}
      {embedded ? null
        : out ? <PriceChart coin={a.market} network={a.network} compact unit="cents" now={out.sideRow?.mid ?? null} prev={out.sideRow?.prevDayPx ?? null} />
        : a.venue === "hyperliquid" ? <PriceChart coin={a.market} compact />
        : null}
      <div className="wf-foot">
        {a.kind !== "close" && a.kind !== "sell" && (
          <div className="wf-foot-row"><IcoCoin /><span className="faint">{out || a.kind === "buy" ? "Spend" : "Allocate"}</span>{usdSize !== undefined ? <Editable label="the margin" prefix="$" value={usdSize} onSave={saveUsd} /> : <b>{a.size.pctOfBudget}% of budget</b>}
            {a.kind === "open" && usdSize !== undefined && (a.leverage ?? 1) > 1 && <span className="faint">for a {usd(usdSize * (a.leverage ?? 1))} position</span>}
          </div>
        )}
        <div className="wf-foot-row"><IcoLayers />
          {out ? <span className="faint">Prediction market, paid in full</span>
            : a.venue === "hyperliquid" && a.kind === "open" ? <><span className="faint">Perpetual</span><Editable label="the leverage" suffix={"\u00d7"} value={a.leverage ?? 1} onSave={edit ? (value) => edit({ actionId: a.id, field: "leverage", value }) : undefined} /><span className="faint">leverage</span></>
            : <span className="faint">Spot{a.venue !== "hyperliquid" ? ` on ${where}` : ""}</span>}
        </div>
        {(a.kind === "open" || a.kind === "buy") && (a.stopPct !== undefined || a.targetPct !== undefined || edit) && (
          <div className="wf-foot-row"><IcoShield /><span className="faint">Stop</span><Editable label="the stop" prefix="-" suffix="%" value={a.stopPct} onSave={edit ? (value) => edit({ actionId: a.id, field: "stopPct", value }) : undefined} /><span className="faint">take</span><Editable label="the target" prefix="+" suffix="%" value={a.targetPct} onSave={edit ? (value) => edit({ actionId: a.id, field: "targetPct", value }) : undefined} /></div>
        )}
        {maxRuns > 1 && <div className="wf-foot-row"><IcoRepeat /><span className="faint">Ran</span><b className="num">{ran} of {maxRuns}</b></div>}
        {open.length > 0 && <div className="wf-foot-row"><span className="wf-dot" aria-hidden /><span className="faint">{open.length === 1 ? "One position open" : `${open.length} positions open`}</span></div>}
      </div>
      {refusal && (
        <div className="wf-refusal" role="status">
          <b>{refusal.reason === "cash" ? "Not enough practice USDC" : "Held by a limit"}{refusal.at ? <span className="faint">, {stamp(refusal.at)}</span> : null}</b>
          {!/^not enough practice usdc\.?$/i.test(refusal.message.trim()) && <span>{refusal.message}</span>}
          {typeof refusal.cashUsd === "number" && typeof refusal.neededUsd === "number" && <span className="faint">You have {usd(refusal.cashUsd)}; this needs {usd(refusal.neededUsd)}.</span>}
        </div>
      )}
      {reqs.length > 0 && !quiet && (requestsInNodes
        ? <div className="wf-req">{reqs.map((p) => <TradeRequest key={p.id} id={p.id} cashUsd={typeof cashUsd === "number" && Number.isFinite(cashUsd) ? cashUsd : null} />)}</div>
        : <div className="wf-note warn">tome is asking to place this trade. {steps ? "Answer it above." : "Approve or reject it in the column on the right."}</div>)}
    </>
  );
}
