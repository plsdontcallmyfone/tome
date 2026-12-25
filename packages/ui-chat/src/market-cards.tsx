// The research cards tome answers with, in the landing page's widget design ("Follow what matters to you"):
// markets, prediction markets, fear and greed, news, posts, top traders, portfolio. Unlike the landing page's
// snapshot, every figure here comes from a tool result or the API; what cannot be read is said, never filled in.
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, compactUsd, pct, price, usd } from "./api";
import { PriceChart } from "./price-chart";
import { CoinMark } from "./coin";
import { ago, PerpTiles, Seg, SeriesLine, signed } from "./widgets";

/** Sends a message as the user, so a card's button can start the next step. Null while a turn runs or outside a chat. */
export const SendContext = createContext<((text: string) => void) | null>(null);

// ---- the pieces every card is made of

function hash(s: string) { let h = 0; for (const c of s.toLowerCase()) h = (31 * h + c.charCodeAt(0)) >>> 0; return h; }
const TINTS = [["#f59a4a", "#e0408f"], ["#4a9cf0", "#3fc99a"], ["#a07bf0", "#ee6fb5"], ["#e3b13c", "#e2563f"], ["#45bcc4", "#5b86ee"]] as const;
/** A trader has no picture in the data: a gradient made from the address, the same one every time. */
function Avatar({ seed }: { seed: string }) {
  const [a, b] = TINTS[hash(seed) % TINTS.length]!;
  return <span className="wx-logo" aria-hidden style={{ background: `linear-gradient(135deg, ${a}, ${b})` }} />;
}
/** A market's own logo as Hyperliquid serves it, or its first letter when there is none. */
export function CoinLogo({ coin }: { coin: string }) {
  return <CoinMark market={coin} className="wx-logo" fallback={<Letter name={coin.replace(/^.*:/, "")} />} />;
}
const Letter = ({ name }: { name: string }) => <span className="wx-logo letter" aria-hidden>{name.slice(0, 1).toUpperCase()}</span>;

const I = ({ children }: { children: ReactNode }) => <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{children}</svg>;
const GlobeIcon = () => <I><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.6 2.5 3.9 5.5 3.9 9S14.6 18.5 12 21c-2.6-2.5-3.9-5.5-3.9-9S9.4 5.5 12 3z" /></I>;
const GaugeIcon = () => <I><path d="M4.5 18a9 9 0 1 1 15 0" /><path d="m12 14 4-4" /></I>;
const BookIcon = () => <I><path d="M12 6.5C10 5 7 4.5 3.5 4.5v13c3.5 0 6.5.5 8.5 2 2-1.5 5-2 8.5-2v-13C17 4.5 14 5 12 6.5zM12 6.5v13" /></I>;
const PieIcon = () => <I><path d="M20.5 15.5A9 9 0 1 1 8.5 3.5" /><path d="M20.5 11.5A8 8 0 0 0 12.5 3.5v8z" /></I>;
const TrophyIcon = () => <I><path d="M7 4h10v6a5 5 0 0 1-10 0zM7 6H4c0 3 1 4.5 3.2 5M17 6h3c0 3-1 4.5-3.2 5M12 15v4M8.5 20h7" /></I>;
const XIcon = () => <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.005 4.15H5.059z" /></svg>;
const Chevron = () => <I><path d="m14.5 6-6 6 6 6" /></I>;

function Head({ icon, title, caption, children, back }: { icon?: ReactNode; title: ReactNode; caption?: ReactNode; children?: ReactNode; back?: { label: string; go: () => void } }) {
  return (
    <div className="wx-h">
      {back && <button type="button" className="wx-back" aria-label={back.label} onClick={back.go}><Chevron /></button>}
      {icon && <span className="wx-ic">{icon}</span>}
      <div className="wx-ht"><div className="wx-t">{title}</div>{caption && <div className="wx-cap">{caption}</div>}</div>
      {children}
    </div>
  );
}
/** One line of a list. With onClick the whole line is a button. */
function Row({ lead, meta, label, value, sub, tone, onClick, aria, wrap }: { lead?: ReactNode; meta?: ReactNode; label: ReactNode; value?: ReactNode; sub?: ReactNode; tone?: number; onClick?: () => void; aria?: string; wrap?: boolean }) {
  const inner = (
    <>
      {lead}
      <span className="wx-row-m">{meta && <span className="wx-cap one">{meta}</span>}<span className={wrap ? "wx-row-l wrap" : "wx-row-l"}>{label}</span></span>
      {value !== undefined && <span className="wx-row-v num"><b className={tone === undefined || tone === 0 ? undefined : tone > 0 ? "pos" : "neg"}>{value}</b>{sub && <span className="wx-cap">{sub}</span>}</span>}
    </>
  );
  return onClick ? <button type="button" className="wx-row" onClick={onClick} aria-label={aria}>{inner}</button> : <div className="wx-row">{inner}</div>;
}
/** The dimmed cents of the design: $916.21 with .21 quieter. */
function Money({ v }: { v: number }) {
  const m = /^(.*\d)(\.\d+)$/.exec(usd(v));
  return m && Math.abs(v) >= 1 ? <>{m[1]}<span className="wx-dim">{m[2]}</span></> : <>{usd(v)}</>;
}
const More = ({ all, n, set }: { all: boolean; n: number; set: (v: boolean) => void }) => <button type="button" className="wx-more" onClick={() => set(!all)}>{all ? "Show fewer" : `Show all ${n}`}</button>;

// ---- markets: one perp or stock in full, several as a list that drives the chart

const plain = (coin: string) => coin.replace(/^.*:/, "");
export function Quotes({ rows }: { rows: any[] }) {
  const listed = rows.filter((r) => !r.error), missing = rows.filter((r) => r.error);
  const [pick, setPick] = useState<string | null>(listed[0]?.market ?? null);
  const cur = listed.find((r) => r.market === pick);
  const many = listed.length > 1;
  return (
    <div className="card wx">
      {cur && <Head icon={<CoinLogo coin={cur.market} />} title={plain(cur.market)} caption={cur.market.includes(":") ? "Stock or commodity perp, Hyperliquid" : "Perp, Hyperliquid"} />}
      {many && (
        <div className="wx-tabs" role="group" aria-label="Market">
          {listed.map((r) => (
            <button key={r.market} type="button" aria-pressed={r.market === pick} onClick={() => setPick(r.market)}>
              {plain(r.market)} <span className={`num ${r.change24hPct >= 0 ? "pos" : "neg"}`}>{pct(r.change24hPct, 1)}</span>
            </button>
          ))}
        </div>
      )}
      {cur && (
        <>
          <PriceChart key={cur.market} coin={cur.market} />
          <PerpTiles coin={cur.market} quote={cur} />
        </>
      )}
      {missing.map((r) => <div key={r.market} className="wx-note">{r.market}: {r.error}</div>)}
    </div>
  );
}

// ---- prediction markets

export interface OutcomeSideView { market: string; name: string; mid?: number | null; mark?: number | null; prevDayPx?: number | null }
export interface OutcomeView { id: number; question: string; expiry: string | null; dayVolumeUsd?: number | null; fields?: Record<string, string>; sides: OutcomeSideView[] }
export const sidePx = (s?: OutcomeSideView) => { const v = s?.mid ?? s?.mark; return typeof v === "number" && Number.isFinite(v) ? v : null; };
/** A chance the way people read one: 88%, 6.4%, under 1%. */
export const chance = (v: number | null) => (v === null ? "n/a" : v < 0.01 ? "<1%" : v > 0.99 ? ">99%" : v < 0.1 ? `${(v * 100).toFixed(1)}%` : `${Math.round(v * 100)}%`);
const cents = (v: number | null) => (v === null ? "no price" : `${+(v * 100).toPrecision(3)}¢`);
/** "Fed decision (January 2027): Increase?" is one answer of a bigger question: the event, then the answer. */
export function splitQuestion(q: string): { event: string | null; label: string } {
  const m = /^(.{12,}): ([^:]{1,60})\?$/.exec(q);
  return m ? { event: m[1]!, label: m[2]!.replace(/^./, (c) => c.toUpperCase()) } : { event: null, label: q };
}
const ends = (iso: string | null) => (iso ? `ends ${new Date(iso).toLocaleString([], Date.parse(iso) - Date.now() < 2 * 86400e3 ? { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" } : { month: "short", day: "numeric", year: "numeric" })}` : null);
const traded = (v?: number | null) => (typeof v === "number" && Number.isFinite(v) ? (v > 0 ? `${compactUsd(v)} today` : "no trades today") : null);
/** The coin a price question is about, when Hyperliquid's own fields name one. */
const coinOf = (m: OutcomeView) => m.fields?.perp ?? /^Will (?:the price of )?([A-Za-z0-9]+(?::[A-Z0-9]+)?) be (?:above|below)/.exec(m.question)?.[1] ?? null;
const mark = (m: OutcomeView) => { const c = coinOf(m); return c ? <CoinLogo coin={c} /> : <span className="wx-logo letter" aria-hidden><GlobeIcon /></span>; };
const meter = (v: number | null) => <span className="wx-meter" aria-hidden><i style={{ width: `${Math.round((v ?? 0) * 100)}%` }} /></span>;

export function Outcomes({ data }: { data: { network?: string; markets?: OutcomeView[] } }) {
  const rows = data?.markets ?? [], network = data?.network ?? "testnet";
  const [open, setOpen] = useState<number | null>(null);
  const sel = rows.find((m) => m.id === open);
  // answers of one event: say the event once, above them
  const events = new Set(rows.map((m) => splitQuestion(m.question).event)), shared = rows.length > 1 && events.size === 1 ? [...events][0] : null;
  const where = network === "mainnet" ? "Hyperliquid, live odds" : "Hyperliquid test network, not real odds";
  return (
    <div className="card wx">
      {sel ? <OutcomeDetail key={sel.id} m={sel} network={network} back={() => setOpen(null)} /> : (
        <div className="wx-pane">
          <Head icon={<GlobeIcon />} title="Prediction markets" caption={where} />
          {rows.length === 0 ? <div className="wx-note">No open prediction market matches this right now.</div> : (
            <>{shared && <div className="wx-event">{shared}</div>}<div className="wx-list">
              {rows.map((m) => {
                const q = splitQuestion(m.question), v = sidePx(m.sides[0]);
                return <Row key={m.id} lead={mark(m)} wrap meta={shared ? undefined : q.event ?? undefined} onClick={() => setOpen(m.id)} aria={`${m.question} ${chance(v)}. Show the market`}
                  label={<>{q.label}{meter(v)}</>} value={chance(v)} sub={[m.sides[0] && m.sides[0].name !== "Yes" ? m.sides[0].name : null, traded(m.dayVolumeUsd)].filter(Boolean).join(", ") || undefined} />;
              })}
            </div></>
          )}
        </div>
      )}
    </div>
  );
}

const O_RANGES = [["1D", "1D"], ["1W", "1W"], ["1M", "1M"], ["ALL", "ALL"]] as const;
function OutcomeDetail({ m, network, back }: { m: OutcomeView; network: string; back: () => void }) {
  const send = useContext(SendContext);
  const [live, setLive] = useState<OutcomeView & { open?: boolean }>(m);
  const [range, setRange] = useState<(typeof O_RANGES)[number][0]>("1W");
  const [pts, setPts] = useState<[number, number][] | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    let on = true;
    const load = () => api(`/api/outcomes/${m.id}?network=${network}`).then((r) => { if (on) setLive(r); }).catch(() => { /* keeps the last prices */ });
    void load(); const t = setInterval(load, 10_000);
    return () => { on = false; clearInterval(t); };
  }, [m.id, network]);
  useEffect(() => {
    let on = true; setPts(null); setErr(false);
    api<{ points: [number, number][] }>(`/api/outcomes/${m.id}/history?range=${range}&network=${network}`).then((r) => { if (on) setPts(r.points); }).catch(() => { if (on) setErr(true); });
    return () => { on = false; };
  }, [m.id, network, range]);
  const q = splitQuestion(live.question), yes = live.sides[0], no = live.sides[1], v = sidePx(yes);
  const prev = yes?.prevDayPx, move = v !== null && prev ? (v - prev) * 100 : null;
  // no mode in the message: tome uses live when a Hyperliquid wallet is switched on, else practice and says why
  const buy = (s: OutcomeSideView) => send?.(`I want to buy ${s.name} on "${live.question}" (${s.market}, ${network}).`);
  return (
    <div className="wx-pane in">
      <Head back={{ label: "Back to the list", go: back }} icon={mark(m)} title={q.label} caption={q.event ?? ends(live.expiry)} />
      <div className="wx-panel">
        <div className="wx-hero">
          <b className="num">{chance(v)}</b><span className="faint">{yes?.name === "Yes" ? "chance" : yes?.name}</span>
          {move !== null && Math.abs(move) >= 0.05 && <span className={`chip ${move >= 0 ? "good" : "bad"}`} title="Change in the last day, in percentage points">{move > 0 ? "+" : ""}{move.toFixed(1)} pts</span>}
          <span className="grow" />
          <Seg label="Range" value={range} onChange={setRange} options={O_RANGES} />
        </div>
        {err ? <div className="pchart-empty small faint">The price history could not be read.</div>
          : !pts ? <div className="pchart-empty small faint">Loading price history.</div>
          : pts.length < 2 ? <div className="pchart-empty small faint">Not enough trades in this range to draw.</div>
          : <SeriesLine points={pts} format={(x) => chance(x)} label={`Chance over time, ${range}`} dot />}
      </div>
      <div className="wx-tiles">
        <div><span>Traded today</span><b className="num">{typeof live.dayVolumeUsd === "number" ? compactUsd(live.dayVolumeUsd) : "n/a"}</b></div>
        <div><span>Ends</span><b>{live.expiry ? ends(live.expiry)!.slice(5) : "no end date"}</b></div>
      </div>
      <div className="wx-buy">
        {[yes, no].map((s, i) => s && <button key={s.market} type="button" className={i === 0 ? "up" : "down"} disabled={!send || sidePx(s) === null || live.open === false} onClick={() => buy(s)}>{s.name} <span className="num">{cents(sidePx(s))}</span></button>)}
      </div>
      <div className="wx-cap">A share pays $1 if it is right. This only tells tome what you want: it asks before any trade.</div>
    </div>
  );
}

// ---- fear and greed

const FG_RANGES = [["1M", "1M"], ["3M", "3M"], ["1Y", "1Y"], ["ALL", "ALL"]] as const;
// the bands of the index: width of each and its colour
const BANDS = [[25, "var(--wx-red)"], [20, "var(--wx-orange)"], [11, "var(--wx-yellow)"], [19, "var(--wx-green)"], [25, "var(--wx-green)"]] as const;
export function bandColor(v: number) { let end = 0; for (const [w, c] of BANDS) { end += w; if (v < end) return c; } return BANDS[4][1]; }
export function FearGreed({ data }: { data: { value: number; label: string | null; at: string; source?: string } }) {
  const [range, setRange] = useState<(typeof FG_RANGES)[number][0]>("3M");
  const [h, setH] = useState<{ points: [number, number][]; latest?: { value: number; label: string | null } } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { let on = true; setErr(null); api<any>(`/api/market/fear-greed?range=${range}`).then((r) => { if (on) setH(r); }).catch((e) => { if (on) setErr((e as Error).message); }); return () => { on = false; }; }, [range]);
  const cur = h?.latest ?? data;
  return (
    <div className="card wx">
      <Head icon={<GaugeIcon />} title="Fear & Greed Index" caption="Crypto, from alternative.me, updated daily" />
      <div className="wx-panel">
        <div className="wx-hero fg-now"><b style={{ color: bandColor(cur.value) }}>{cur.label ?? "Index"}</b><b className="num wx-dim">{cur.value}</b></div>
        <div className="wx-gauge" role="img" aria-label={`${cur.value} out of 100`}>
          <svg width="14" height="9" viewBox="0 0 14 9" style={{ left: `${cur.value}%` }}><path fill="currentColor" d="M3 1.25C1.65 1.25 1 2.55 1.85 3.55L6.15 7.85c.75.9 1.95.9 2.7 0l4.3-4.3c.85-1 .2-2.3-1.15-2.3H3z" /></svg>
          {BANDS.map(([w, c], i) => <i key={i} style={{ width: `${w}%`, background: c }} />)}
        </div>
        <Seg label="Range" value={range} onChange={setRange} options={FG_RANGES} />
        {err ? <div className="err">{err}</div> : h ? <SeriesLine points={h.points} format={(v) => String(Math.round(v))} label={`Fear and greed index, ${range}`} dot /> : <div className="pchart-empty small faint">Loading history.</div>}
      </div>
    </div>
  );
}

// ---- news and posts

type Item = { title: string; by?: string; url?: string; at: string };
export function News({ data }: { data: { query: string | null; items: Item[] } }) {
  const [all, setAll] = useState(false);
  return (
    <div className="card wx">
      <Head icon={<BookIcon />} title="News Feed" caption={data.query ? `Headlines about ${data.query}` : "Latest headlines"} />
      {data.items.length === 0 ? <div className="wx-note">No headlines matched.</div> : (
        <div className="wx-stack items">
          {(all ? data.items : data.items.slice(0, 5)).map((it, i) => {
            const inner = <><span className="wx-by"><Letter name={it.by ?? "?"} /><span className="one">{it.by ?? "Unknown source"}</span><time dateTime={it.at}>{ago(it.at)}</time></span><span className="wx-head">{it.title}</span></>;
            return it.url ? <a key={i} className="wx-item item" href={it.url} target="_blank" rel="noreferrer">{inner}</a> : <div key={i} className="wx-item item">{inner}</div>;
          })}
        </div>
      )}
      {data.items.length > 5 && <More all={all} n={data.items.length} set={setAll} />}
    </div>
  );
}
export function Posts({ data }: { data: { handle: string; items: Item[]; error?: string } }) {
  const handle = data.handle.replace(/^@/, "");
  return (
    <div className="card wx">
      <Head icon={<XIcon />} title="Recent posts" caption={`@${handle}`} />
      {data.error ? <div className="wx-note err">{data.error}</div> : data.items.length === 0 ? <div className="wx-note">No recent posts found.</div> : (
        <div className="wx-stack items">
          {data.items.map((it, i) => (
            <article key={i} className="wx-item item">
              <span className="wx-by"><Avatar seed={it.by ?? handle} /><span className="one">{it.by ?? `@${handle}`}</span><time dateTime={it.at}>{ago(it.at)}</time></span>
              <p className="wx-post">{it.title}</p>
              {it.url && <a className="wx-link" href={it.url} target="_blank" rel="noreferrer">View post</a>}
            </article>
          ))}
        </div>
      )}
    </div>
  );
}

// ---- top traders: the list, and a trader's own recent trades behind each row

type TraderRow = { rank: number; name: string | null; address: string; pnlUsd: number; volumeUsd: number | null };
type Trade = { side: string | null; outcome: string | null; title: string | null; sizeUsd: number | null; price: number | null; at: string | null; url: string | null };
const short = (a: string) => (a.length > 12 ? `${a.slice(0, 6)}...${a.slice(-4)}` : a);
export function Traders({ data }: { data: { venue: "polymarket" | "hyperliquid"; period: string; rows: TraderRow[]; source?: string } }) {
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const can = data.venue === "polymarket";
  const sel = data.rows.find((r) => r.address === open);
  const period = data.period === "all" ? "all time" : `past ${data.period}`;
  return (
    <div className="card wx">
      {sel ? <TraderTrades r={sel} venue={data.venue} period={period} back={() => setOpen(null)} /> : (
        <div className="wx-pane">
          <Head icon={<TrophyIcon />} title="Top traders" caption={`${can ? "Polymarket" : "Hyperliquid"}, by profit, ${period}`} />
          <div className="wx-list">
            {(all ? data.rows : data.rows.slice(0, 5)).map((r) => (
              <Row key={r.address} lead={<Avatar seed={r.address} />} label={r.name || short(r.address)} value={signed(r.pnlUsd)} tone={r.pnlUsd}
                sub={r.volumeUsd === null ? undefined : `${compactUsd(r.volumeUsd)} traded`} onClick={can ? () => setOpen(r.address) : undefined} aria={can ? `Recent trades by ${r.name || short(r.address)}` : undefined} />
            ))}
          </div>
          {data.rows.length > 5 && <More all={all} n={data.rows.length} set={setAll} />}
        </div>
      )}
    </div>
  );
}
function TraderTrades({ r, venue, period, back }: { r: TraderRow; venue: string; period: string; back: () => void }) {
  const [trades, setTrades] = useState<Trade[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let on = true;
    api<{ rows: Trade[] }>(`/api/traders/trades?venue=${venue}&address=${r.address}`).then((x) => { if (on) setTrades(x.rows); }).catch((e) => { if (on) setErr((e as Error).message); });
    return () => { on = false; };
  }, [r.address, venue]);
  return (
    <div className="wx-pane in">
      <Head back={{ label: "Back to top traders", go: back }} icon={<Avatar seed={r.address} />} title={r.name || short(r.address)} caption="Recent trades">
        <b className={`num wx-side ${r.pnlUsd >= 0 ? "pos" : "neg"}`} title={`Profit, ${period}`}>{signed(r.pnlUsd)}</b>
      </Head>
      {err ? <div className="wx-note err">{err}</div> : !trades ? <div className="wx-note">Loading.</div> : trades.length === 0 ? <div className="wx-note">No recent trades.</div> : (
        <div className="wx-list">
          {trades.slice(0, 8).map((t, i) => (
            <Row key={i} meta={[t.side?.toUpperCase(), t.outcome, t.price === null ? null : `at ${cents(t.price)}`].filter(Boolean).join(" ")}
              label={t.url ? <a href={t.url} target="_blank" rel="noreferrer">{t.title ?? "Market"}</a> : t.title ?? "Market"}
              value={t.sizeUsd === null ? "n/a" : <Money v={t.sizeUsd} />} sub={t.at ? ago(t.at) : undefined} />
          ))}
        </div>
      )}
    </div>
  );
}

// ---- portfolio

type Held = { id: string; market: string; side: string; size: number | null; entryPx: number | null; markPx: number | null; unrealisedUsd: number | null; openedAt: string };
type Portfolio = { mode: "practice" | "live"; realisedUsd: number; unrealisedUsd: number | null; closed: number; points: [number, number][]; open: Held[]; activity: any[]; wallets?: { name: string; usd: number | null }[] | null };
const SLICES = ["#ee7b00", "#e8b93a", "#a568f9", "#6fa82a", "#f1424e", "#ed50a7", "#4181ff"];
/** What a position is worth now, or null when it cannot be priced. */
const worth = (p: Held) => (p.size === null || p.markPx === null ? null : Math.abs(p.size) * p.markPx);
export function slices(open: Held[]): { market: string; usd: number; share: number }[] {
  const by = new Map<string, number>();
  for (const p of open) { const w = worth(p); if (w) by.set(p.market, (by.get(p.market) ?? 0) + w); }
  const total = [...by.values()].reduce((a, b) => a + b, 0);
  return [...by].sort((a, b) => b[1] - a[1]).map(([market, v]) => ({ market, usd: v, share: v / total }));
}
const mktName = (m: string) => (m.startsWith("outcome:") ? `Prediction ${m.split(":")[1]} ${m.split(":")[2]}` : plain(m).length > 20 ? short(m) : plain(m));

export function PortfolioCard({ data }: { data: Portfolio }) {
  const [mode, setMode] = useState(data.mode);
  const [p, setP] = useState<Portfolio>(data);
  const [tab, setTab] = useState<"held" | "activity">("held");
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let on = true;
    const load = () => api<Portfolio>(`/api/portfolio?mode=${mode}`).then((r) => { if (on) { setP(r); setErr(null); } }).catch((e) => { if (on) setErr((e as Error).message); });
    void load(); const t = setInterval(load, 15_000);
    return () => { on = false; clearInterval(t); };
  }, [mode]);
  // while the other mode loads, never show one mode's figures under the other's name
  const ready = p.mode === mode && Array.isArray(p.open);
  const parts = useMemo(() => (ready ? slices(p.open) : []), [p, ready]);
  const total = ready && p.unrealisedUsd !== null ? p.realisedUsd + p.unrealisedUsd : null;
  return (
    <div className="card wx">
      <Head icon={<PieIcon />} title="Portfolio" caption={mode === "practice" ? "Practice money" : "Live positions"}><Seg label="Mode" value={mode} onChange={setMode} options={[["practice", "Practice"], ["live", "Live"]] as const} /></Head>
      {err && <div className="wx-note err">{err}</div>}
      {!ready ? <div className="wx-note">{err ? "" : "Loading."}</div> : (
        <>
          <div className="wx-panel">
            <div className="wx-hero"><b className={`num ${total === null || total === 0 ? "" : total > 0 ? "pos" : "neg"}`}>{total === null ? "n/a" : `${total >= 0 ? "+" : "-"}${usd(Math.abs(total))}`}</b><span className="faint">profit and loss</span></div>
            {parts.length > 0 && <Donut parts={parts} />}
            {parts.length === 0 && p.points.length > 1 && <SeriesLine points={p.points} format={(v) => signed(v)} label="Closed profit and loss over time" dot />}
          </div>
          <div className="wx-tiles">
            <div><span>Open</span><b className={`num ${!p.unrealisedUsd ? "" : p.unrealisedUsd > 0 ? "pos" : "neg"}`}>{p.unrealisedUsd === null ? "n/a" : signed(p.unrealisedUsd)}</b></div>
            <div><span>{p.closed} closed</span><b className={`num ${!p.realisedUsd ? "" : p.realisedUsd > 0 ? "pos" : "neg"}`}>{p.closed === 0 ? "none yet" : signed(p.realisedUsd)}</b></div>
            {mode === "live" && Array.isArray(data.wallets) && (
              <div><span>In your wallets</span><b className="num">{data.wallets.length === 0 ? "no wallet on" : data.wallets.every((w) => typeof w.usd === "number") ? usd(data.wallets.reduce((a, w) => a + (w.usd as number), 0)) : "n/a"}</b></div>
            )}
          </div>
          <div className="wx-tabs" role="group" aria-label="Show">
            <button type="button" aria-pressed={tab === "held"} onClick={() => setTab("held")}>Holdings</button>
            <button type="button" aria-pressed={tab === "activity"} onClick={() => setTab("activity")}>Activity</button>
          </div>
          <div className="wx-list">
            {tab === "held"
              ? p.open.length === 0 ? <div className="wx-note">Nothing open{mode === "practice" ? " in practice" : ""}.</div> : p.open.slice(0, 8).map((h) => {
                const w = worth(h);
                return <Row key={h.id} lead={h.market.startsWith("outcome:") ? <span className="wx-logo letter"><GlobeIcon /></span> : <CoinLogo coin={h.market} />} meta={`${h.side}, in at ${h.entryPx === null ? "n/a" : price(h.entryPx)}`} label={mktName(h.market)}
                  value={w === null ? "no price" : <Money v={w} />} sub={h.unrealisedUsd === null ? undefined : <span className={h.unrealisedUsd >= 0 ? "pos" : "neg"}>{h.unrealisedUsd >= 0 ? "+" : "-"}{usd(Math.abs(h.unrealisedUsd))}</span>} />;
              })
              : p.activity.length === 0 ? <div className="wx-note">Nothing yet.</div> : p.activity.slice(0, 8).map((a: any) => (
                <Row key={`${a.kind}-${a.id}`} meta={`${a.kind === "order" ? "Order" : "Request"}, ${a.status}`} label={`${a.side ?? ""} ${mktName(String(a.market ?? ""))}`.trim()} value={typeof a.size_usd === "number" ? <Money v={a.size_usd} /> : undefined} sub={ago(a.at)} />
              ))}
          </div>
        </>
      )}
    </div>
  );
}

function Donut({ parts }: { parts: { market: string; usd: number; share: number }[] }) {
  const [at, setAt] = useState(0);
  const cur = parts[Math.min(at, parts.length - 1)]!;
  const R = 62, C = 2 * Math.PI * R, gap = parts.length > 1 ? 4 : 0;
  let start = 0;
  return (
    <div className="wx-donut">
      <svg viewBox="0 0 170 170" role="img" aria-label={parts.map((p) => `${mktName(p.market)} ${(p.share * 100).toFixed(1)}%`).join(", ")}>
        {parts.map((p, i) => {
          const len = Math.max(1, p.share * C - gap), off = start * C; start += p.share;
          return <circle key={p.market} cx="85" cy="85" r={R} fill="none" stroke={SLICES[i % SLICES.length]} strokeWidth="28" strokeDasharray={`${len} ${C - len}`} strokeDashoffset={-off} transform="rotate(-90 85 85)" opacity={i === at ? 1 : 0.35} onPointerEnter={() => setAt(i)} onClick={() => setAt(i)} />;
        })}
      </svg>
      <div className="wx-donut-c"><b className="num">{(cur.share * 100).toFixed(1)}%</b><span>{mktName(cur.market)}</span></div>
    </div>
  );
}
