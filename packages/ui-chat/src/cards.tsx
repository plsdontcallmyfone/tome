// Live cards the assistant answers with. Every number here comes from a tool result or the API.
import { keyNetworkLabel, networkLabel, realMoneyLine } from "./networks";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { api, compactUsd, pct, price, usd, webLink } from "./api";
import { FearGreed, News, Outcomes, PortfolioCard, Posts, Quotes, Traders } from "./market-cards";
import { Detail, Workflow } from "./workflow";
import { Ticket, Watch } from "./widgets";
import { useChatActions } from "./chat-actions";
import { refreshBalance } from "./cash";
import { CoinMark, logoCoin } from "./coin";

export type Card = { kind: string; data: any };

export function CardView({ card }: { card: Card }) {
  switch (card.kind) {
    case "quotes": return <Quotes rows={card.data} />;
    case "expressions": return <Expressions data={card.data} />;
    case "signal": return <SignalReading data={card.data} />;
    case "strategy": return <Strategy id={card.data.id} initial={card.data.draft} />;
    case "ideas": return <IdeasFound data={card.data} />;
    case "outcomes": return <Outcomes data={card.data} />;
    case "idea": return <IdeaSaved data={card.data} />;
    case "rules": return <RulesProposal data={card.data} />;
    case "trade": return <TradeRequest id={card.data.id} initial={card.data.request} cashAfterUsd={card.data.cashAfterUsd} modeNote={card.data.modeNote ?? null} />;
    case "account": return <AccountCard data={card.data} />;
    case "choices": return <Choices data={card.data} />;
    case "ticket": return <Ticket data={card.data ?? {}} />;
    case "watch": return <Watch data={card.data} />;
    case "fear_greed": return <FearGreed data={card.data} />;
    case "news": return <News data={card.data} />;
    case "posts": return <Posts data={card.data} />;
    case "portfolio": return <PortfolioCard data={card.data} />;
    case "traders": return <Traders data={card.data} />;
    case "research": return <Briefing data={card.data} />;
    case "trading": return <TradingProfile data={card.data} />;
    case "error": return <ErrorCard message={card.data?.message} />;
    default: return null;
  }
}

/** A failed turn: one plain sentence, and Retry when the host can send the message again. */
export function ErrorCard({ message, onRetry }: { message?: string; onRetry?: () => void }) {
  return (
    <div className="card card-b row error-card" role="alert">
      <span className="dot-bad" aria-hidden />
      <span className="grow">{message || "Something went wrong. Try again."}</span>
      {onRetry ? <button type="button" className="btn small" onClick={onRetry}>Retry</button> : null}
    </div>
  );
}

const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** my_account: practice USDC, open positions, waiting trades and keys, every figure from the tool's result. */
function AccountCard({ data }: { data: any }) {
  const p = data?.practice ?? {};
  const positions: any[] = data?.positions ?? [];
  const waiting: any[] = data?.waiting ?? [];
  const keys: any[] = data?.keys ?? [];
  const posName = (x: any) => (String(x.market).startsWith("outcome:") ? String(x.market) : x.venue === "solana" || x.venue === "evm" ? shortAddr(String(x.market)) : String(x.market));
  return (
    <div className="card account-card">
      <div className="card-h"><span className="card-t grow">{data?.name ? `${data.name}'s account` : "Your account"}</span><span className="faint small">Practice USDC</span></div>
      <div className="tiles three account-tiles">
        <div><span>Cash</span><b className="num">{fin(p.cashUsd) ? usd(p.cashUsd) : "n/a"}</b></div>
        <div><span>In positions</span><b className="num">{fin(p.inPositionsUsd) ? usd(p.inPositionsUsd) : "n/a"}</b></div>
        <div><span>Equity</span><b className="num">{fin(p.equityUsd) ? usd(p.equityUsd) : "n/a"}</b></div>
      </div>
      {fin(p.unpriced) && p.unpriced > 0 ? <div className="card-b faint small">{p.unpriced === 1 ? "1 position has" : `${p.unpriced} positions have`} no price right now, so equity is not shown.</div> : null}
      <div className="card-b brief-sec">
        <div className="brief-k">Open positions</div>
        {positions.length === 0 ? <div className="faint small">None.</div> : positions.slice(0, 8).map((x) => (
          <div key={x.id} className="row small account-row">
            <span className="grow" style={{ minWidth: 0 }}>{posName(x)} {x.side}<span className="faint"> {x.mode}{fin(x.sizeUsd) ? `, ${usd(x.sizeUsd)}` : ""}</span></span>
            {fin(x.pnlUsd) ? <span className={`num ${x.pnlUsd >= 0 ? "pos" : "neg"}`}>{x.pnlUsd >= 0 ? "+" : ""}{usd(x.pnlUsd)}</span> : <span className="faint">no price</span>}
          </div>
        ))}
        {positions.length > 8 ? <div className="faint small">and {positions.length - 8} more on the portfolio page.</div> : null}
      </div>
      {waiting.length > 0 ? (
        <div className="card-b brief-sec">
          <div className="brief-k">Waiting for you</div>
          {waiting.map((w) => <div key={w.id} className="row small"><span className="grow">{w.summary}</span><span className={`chip ${w.awaitingSignature ? "warn" : ""}`}>{w.awaitingSignature ? "Needs a signature" : w.mode === "live" ? "Live" : "Practice"}</span></div>)}
        </div>
      ) : null}
      <div className="card-b brief-sec">
        <div className="brief-k">Live trading</div>
        <div className="small">{data?.live?.possible ? `Keys switched on: ${keys.map((k) => `${k.label} (${keyNetworkLabel(String(k.network))})`).join(", ")}.` : <span className="faint">No trading key is switched on, so only practice works.</span>}</div>
      </div>
      <div className="actions-row"><a className="btn small" {...webLink("/portfolio")}>Portfolio</a>{!data?.live?.possible ? <a className="btn small" {...webLink("/keys")}>Keys</a> : null}</div>
    </div>
  );
}

/**
 * ask_choice: a question with answers to tap. A tap sends the answer as the user's next message. The chips
 * turn off once one was used or anything was said after this card; the answer sent is marked.
 */
function Choices({ data }: { data: any }) {
  const chat = useChatActions();
  const options: string[] = Array.isArray(data?.options) ? data.options.map(String) : [];
  const [picked, setPicked] = useState<string | null>(null);
  const answered = picked ?? chat?.nextUser ?? null;
  const off = !chat || !chat.latest || chat.busy || picked !== null;
  return (
    <div className="card choices" role="group" aria-label={String(data?.question ?? "Choose an answer")}>
      <div className="card-b choices-b">
        <div className="choices-q">{String(data?.question ?? "")}</div>
        <div className="choices-row">
          {options.map((o) => (
            <button key={o} type="button" className={`btn small choice${answered === o ? " picked" : ""}`} disabled={off} aria-pressed={answered === o}
              onClick={() => { if (off) return; setPicked(o); chat!.send(o); }}>{o}</button>
          ))}
          {data?.allowCustom ? <button type="button" className="btn small choice ghost" disabled={off} onClick={() => chat?.focusComposer()}>Something else</button> : null}
        </div>
      </div>
    </div>
  );
}
const hoursText = (h: number) => (h < 1 ? "within the hour" : h < 48 ? `in ${Math.round(h)} h` : `in ${Math.round(h / 24)} days`);
const EVENT: Record<string, string> = { macro_print: "CPI-type prints", central_bank: "central bank decisions" };

/** research: the briefing on one market, every figure from the tool's own result. */
function Briefing({ data }: { data: any }) {
  const m = data?.market ?? {};
  const pos = data?.yours?.position;
  const events: any[] = data?.events ?? [];
  const moves: any[] = data?.eventMoves ?? [];
  const ideas: any[] = data?.ideas ?? [];
  const flags: any[] = data?.yours?.flags ?? [];
  return (
    <div className="card">
      <div className="card-h">
        <span className="card-t grow">{data.coin}</span>
        <span className="faint small">Hyperliquid, {data.cached ? "recent" : "live"}</span>
      </div>
      <div className="tiles brief-tiles">
        <div><span>Price</span><b className="num">{fin(m.price) ? price(m.price) : "n/a"}</b></div>
        <div><span>24h</span><b className={`num ${fin(m.change24hPct) ? (m.change24hPct >= 0 ? "pos" : "neg") : ""}`}>{fin(m.change24hPct) ? pct(m.change24hPct) : "n/a"}</b></div>
        <div title="Positive means longs pay shorts"><span>Funding / h</span><b className="num">{fin(m.fundingPctPerHour) ? `${m.fundingPctPerHour.toFixed(5)}%` : "n/a"}</b></div>
        <div><span>Open interest</span><b className="num">{fin(m.openInterestUsd) ? compactUsd(m.openInterestUsd) : "n/a"}</b></div>
      </div>
      {data.summary ? <div className="card-b">{data.summary}</div> : null}
      {events.length > 0 || moves.length > 0 ? (
        <div className="card-b brief-sec">
          <div className="brief-k">Coming up</div>
          {events.length === 0 ? <div className="faint small">No FOMC or CPI in the next two weeks.</div> : events.map((e) => (
            <div key={`${e.name}${e.at}`} className="row small"><span className="grow">{e.name}</span><span className="faint">{fin(e.inHours) ? hoursText(e.inHours) : ""}</span></div>
          ))}
          {moves.map((x) => (
            <div key={`${x.catalystType}${x.horizonHours}`} className="faint small">
              After {EVENT[x.catalystType] ?? x.catalystType}, {data.coin} moved {x.eventMovePct}% on average over {x.horizonHours} h, against {x.ordinaryMovePct}% on other days ({x.pastEvents} past events).
            </div>
          ))}
        </div>
      ) : null}
      {ideas.length > 0 ? (
        <div className="brief-sec">
          <div className="brief-k card-b" style={{ paddingBottom: 0 }}>Ideas from tome users</div>
          {ideas.map((r) => (
            <a key={r.id} className="strip-row" {...webLink(`/ideas/${r.id}`)}>
              <span className="grow" style={{ minWidth: 0 }}><span style={{ display: "block", fontWeight: 550 }}>{r.title ?? "Untitled"}</span><span className="faint small">{r.author}, {r.direction}</span></span>
              <strong className="num">{fin(r.score) ? Math.round(r.score) : ""}</strong>
            </a>
          ))}
        </div>
      ) : null}
      <div className="card-b brief-sec">
        <div className="brief-k">You</div>
        {pos ? (
          <div className="small">
            {pos.side === "long" ? "Long" : "Short"} {pos.size} {data.coin}{fin(pos.entryPx) ? ` from ${price(pos.entryPx)}` : ""}
            {fin(pos.unrealizedPnlUsd) ? <>, <span className={pos.unrealizedPnlUsd >= 0 ? "pos" : "neg"}>{usd(pos.unrealizedPnlUsd)}</span> unrealised</> : null}
            <span className="faint"> on your linked {pos.network} account</span>
          </div>
        ) : <div className="faint small">{data?.yours?.linked ? "No open position here on your linked accounts." : "No linked trading account, so tome cannot see your position."}</div>}
        {flags.length > 0 ? <div className="faint small">{flags.length === 1 ? "1 recent coach note" : `${flags.length} recent coach notes`} on {data.coin}: {flags[0].line}</div> : null}
      </div>
    </div>
  );
}

/** my_trading: the user's own record on their linked accounts, only the fields the tool returned. */
function TradingProfile({ data }: { data: any }) {
  if (!data || data.linked === 0) {
    return (
      <div className="card card-b row">
        <span className="grow"><span style={{ fontWeight: 550, display: "block" }}>No trading account linked</span><span className="faint small">Link a Hyperliquid address on the Coach page and tome reads your trades from it.</span></span>
        <a className="btn small" {...webLink("/coach")}>Coach</a>
      </div>
    );
  }
  const p = data.profile ?? {};
  const recent: any[] = data.recent ?? [];
  const flags: any[] = data.flags ?? [];
  const coins = Object.entries((p.byCoin ?? {}) as Record<string, { trips: number; netPnlUsd: number }>).sort((a, b) => b[1].netPnlUsd - a[1].netPnlUsd);
  const hold = (h: unknown) => (fin(h) ? (h < 1 ? `${Math.round(h * 60)} min` : h < 48 ? `${h.toFixed(1)} h` : `${(h / 24).toFixed(1)} days`) : "n/a");
  return (
    <div className="card">
      <div className="card-h"><span className="card-t grow">Your trading</span><span className="faint small">last {data.days} days, {p.trips ?? 0} round trips</span></div>
      {!p.trips ? <div className="card-b faint small">No closed round trips in this window on your linked accounts.</div> : (
        <>
          <div className="tiles brief-tiles">
            <div><span>Net</span><b className={`num ${fin(p.netPnlUsd) ? (p.netPnlUsd >= 0 ? "pos" : "neg") : ""}`}>{fin(p.netPnlUsd) ? usd(p.netPnlUsd) : "n/a"}</b></div>
            <div><span>Win rate</span><b className="num">{fin(p.winRate) ? `${Math.round(p.winRate * 100)}%` : "n/a"}</b><small>{p.wins} of {p.trips}</small></div>
            <div title="Average win divided by average loss"><span>Payoff</span><b className="num">{fin(p.payoff) ? p.payoff.toFixed(2) : "n/a"}</b></div>
            <div><span>Fees</span><b className="num">{fin(p.feesUsd) ? usd(p.feesUsd) : "n/a"}</b></div>
          </div>
          <div className="card-b brief-sec">
            <div className="row small"><span className="grow">Winners held</span><span className="num">{hold(p.avgHoldWinnersH)}</span></div>
            <div className="row small"><span className="grow">Losers held</span><span className="num">{hold(p.avgHoldLosersH)}</span></div>
            {fin(p.averagedDownShare) ? <div className="row small"><span className="grow">Added to a loser</span><span className="num">{Math.round(p.averagedDownShare * 100)}% of trips</span></div> : null}
          </div>
          {coins.length > 0 ? (
            <div style={{ overflowX: "auto" }}>
              <table className="tbl">
                <thead><tr><th>Market</th><th className="r">Trips</th><th className="r">Net</th></tr></thead>
                <tbody>{coins.slice(0, 6).map(([c, v]) => (
                  <tr key={c}><td>{c}</td><td className="r">{v.trips}</td><td className={`r ${v.netPnlUsd >= 0 ? "pos" : "neg"}`}>{usd(v.netPnlUsd)}</td></tr>
                ))}</tbody>
              </table>
            </div>
          ) : null}
        </>
      )}
      {recent.length > 0 && !p.trips ? (
        <div className="card-b faint small">{recent.length === 1 ? "1 trade" : `${recent.length} trades`} still open or partly closed.</div>
      ) : null}
      {flags.length > 0 ? (
        <div className="card-b brief-sec">
          <div className="brief-k">Coach notes</div>
          {flags.slice(0, 3).map((f, i) => (
            <div key={i} className="row small"><span className={`chip ${f.severity === "high" ? "bad" : f.severity === "warn" ? "warn" : ""}`}>{f.coin ?? "all"}</span><span className="grow">{f.line}</span></div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function Expressions({ data }: { data: any }) {
  const rows = [...data.rows].sort((a: any, b: any) => (b.rewardToRisk ?? -1e9) - (a.rewardToRisk ?? -1e9));
  return (
    <div className="card">
      <div className="card-h">
        <span className="card-t">Fastest horse</span>
        {data.pick ? <span className="chip good">{data.pick}</span> : <span className="chip">no liquid pick</span>}
        <span className="grow" />
      </div>
      <div style={{ overflowX: "auto" }}>
        <table className="tbl">
          <thead><tr><th>Market</th><th className="r">Move if right</th><th className="r">Risk</th><th className="r hide-sm">Carry cost</th><th className="r">Reward to risk</th><th className="r hide-sm">Volume 24h</th></tr></thead>
          <tbody>
            {rows.map((r: any) => r.error ? (
              <tr key={r.market}><td>{r.market}</td><td colSpan={5} className="faint">{r.error}</td></tr>
            ) : (
              <tr key={r.market} className={r.market === data.pick ? "pick" : ""}>
                <td>{r.market}{!r.liquid && <span className="faint small"> thin</span>}</td>
                <td className="r">{r.expectedMovePct.toFixed(1)}%</td>
                <td className="r">{r.riskPct.toFixed(1)}%</td>
                <td className={`r hide-sm ${r.carryCostPct <= 0 ? "pos" : "neg"}`}>{pct(r.carryCostPct, 2)}</td>
                <td className="r"><strong>{r.rewardToRisk.toFixed(2)}</strong></td>
                <td className="r hide-sm">{compactUsd(r.volume24hUsd)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="card-b faint small">Move if right scales the expected move by how much each market usually moves. Risk is a typical move over the horizon. Carry cost is the funding you pay over it; green means you get paid.</div>
    </div>
  );
}

function IdeasFound({ data }: { data: any }) {
  return (
    <div className="card">
      <div className="card-h"><span className="card-t grow">Ideas from tome users</span><span className="faint small">{data.rows.length} found</span></div>
      {data.rows.length === 0 ? <div className="card-b faint small">Nobody has saved an idea close to this yet.</div> : data.rows.map((r: any) => (
        <a key={r.id} className="strip-row" {...webLink(`/ideas/${r.id}`)}>
          <span className="grow" style={{ minWidth: 0 }}><span style={{ display: "block", fontWeight: 600 }}>{r.title ?? "Untitled"}</span><span className="faint small">{r.yours ? "You" : r.author}, {r.direction}{r.resolved ? ", resolved" : r.newIdea ? ", new" : ""}</span></span>
          <strong className="num">{r.score !== null ? Math.round(r.score) : ""}</strong>
        </a>
      ))}
    </div>
  );
}

function IdeaSaved({ data }: { data: any }) {
  return (
    <div className="card card-b row">
      <span className="grow"><span style={{ fontWeight: 600 }}>{data.title}</span><span className="faint small" style={{ display: "block" }}>{data.status === "merged" ? "Merged into an earlier, near identical idea" : "Saved privately. Judges are scoring it."}</span></span>
      <a className="btn small" {...webLink(`/ideas/${data.id}`)}>Open</a>
    </div>
  );
}

function SignalReading({ data }: { data: any }) {
  const r = data.reading;
  return (
    <div className="card card-b stack" style={{ gap: 8 }}>
      <div className="row">
        <span className="grow">{data.signal.label}</span>
        {r.ok ? <strong className="num">{fmtValue(r.value, r.unit)}</strong> : <span className="faint">{r.reason}</span>}
      </div>
      {r.ok && r.detail ? <Detail d={r.detail} /> : null}
    </div>
  );
}

export function fmtValue(v: number, unit?: string) {
  if (v === undefined || v === null || !Number.isFinite(v)) return "n/a";
  if (unit === "usd") return v > 1e6 ? compactUsd(v) : price(v);
  if (unit === "pct_per_hour") return `${v.toFixed(5)}% / h`;
  if (unit === "pct") return `${v.toFixed(1)}%`;
  if (unit === "index") return v.toFixed(1);
  // the time signal reads epoch milliseconds: show the reader's local date and time
  if (unit === "ms") return new Date(v).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  return String(+v.toFixed(4));
}
export const UNIT: Record<string, string> = { price: "usd", funding: "pct_per_hour", open_interest: "usd", indicator: "index", fear_greed: "index", polymarket: "pct", time: "ms" };

/** The strategy chain: Signal -> Trigger -> Action, live from the engine once it runs. */
export function Strategy({ id, initial }: { id: string; initial?: any }) {
  const [s, setS] = useState<any>(null);
  // null until the user picks: then the server's default (live when a wallet is on for every venue it trades on)
  const [picked, setMode] = useState<"practice" | "alerts" | "live" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async () => { try { setS(await api(`/api/strategies/${id}`)); } catch (e) { setErr((e as Error).message); } };
  const st0 = s?.strategy;
  const mode: "practice" | "alerts" | "live" = picked
    ?? (st0 && st0.status !== "draft" && (st0.mode === "live" || st0.mode === "alerts" || st0.mode === "practice") ? st0.mode : s?.defaultMode?.mode ?? "practice");
  const modeReason: string | null = !picked && mode === "practice" ? s?.defaultMode?.reason ?? null : null;
  useEffect(() => { load(); const t = setInterval(load, 4000); return () => clearInterval(t); }, [id]);
  // wide enough (the web chat): draw the graph; narrow (the panel, a phone): the chain
  const box = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const el = box.current; if (!el) return;
    const ro = new ResizeObserver(() => setWide(el.clientWidth >= 620));
    ro.observe(el); return () => ro.disconnect();
  }, [Boolean(s?.strategy?.draft ?? initial)]);
  const draft = s?.strategy?.draft ?? initial;
  if (!draft) return null;
  const status: string = s?.strategy?.status ?? "draft";
  const running = status === "running";
  const ev = s?.lastEval;
  const filled = (s?.orders ?? []).filter((o: any) => o.status === "filled" || o.status === "practice");
  const start = async () => {
    setBusy(true); setErr(null);
    try { await api(`/api/strategies/${id}/start`, { body: { mode } }); await load(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const stop = async () => { try { await api(`/api/strategies/${id}/stop`, { body: {} }); await load(); } catch (e) { setErr((e as Error).message); } };
  return (
    <div className="card strategy-card" ref={box}>
      <div className="card-h">
        <span className="card-t grow">{draft.name}</span>
        <a className="btn small" {...webLink(`/strategies/${id}`)}>Open workflow</a>
        <StatusChip status={status} mode={s?.strategy?.mode} />
      </div>
      {wide ? <div className="card-graph"><Workflow id={id} live={s} readOnly embedded /></div> : null}
      <div className="chain" hidden={wide}>
        {draft.signals.map((sig: any) => (
          <div key={sig.id}>
            <div className="node">
              <div className="node-k"><span className="grow">Signal</span>{ev && ev.values?.[sig.id] !== undefined && <span className="num">{fmtValue(ev.values[sig.id], UNIT[sig.kind])}</span>}{ev?.met?._missing?.[sig.id] && <span className="chip warn">{ev.met._missing[sig.id]}</span>}</div>
              <div className="node-v">{sig.label}</div>
            </div>
            <div className="link" />
          </div>
        ))}
        {draft.triggers.map((t: any) => {
          const met = ev?.met?.[t.id];
          return (
            <div key={t.id}>
              <div className={`node ${met ? "met" : ""}`}>
                <div className="node-k"><span className="grow">Trigger</span>{running || ev ? (met === true ? <span className="chip good">Met</span> : met === false ? <span className="chip">Not yet</span> : <span className="chip warn">Checking</span>) : null}</div>
                <div className="node-v">{t.label}</div>
              </div>
              <div className="link" />
            </div>
          );
        })}
        {draft.actions.map((a: any, i: number) => (
          <div key={a.id}>
            <div className="node">
              <div className="node-k"><span className="grow">Action</span>{filled[i] ? <span className={`chip ${filled[i].status === "filled" ? "good" : "info"}`}>{filled[i].status === "filled" ? "Filled" : "Practice fill"}</span> : running ? <span className="chip">Waiting</span> : null}</div>
              <div className="node-v">{a.label}</div>
              <dl className="kv" style={{ marginTop: 8 }}>
                <dt>Margin</dt><dd>{"usd" in a.size ? usd(a.size.usd) : `${a.size.pctOfBudget}% of budget`}</dd>
                {a.leverage && <><dt>Position</dt><dd>{"usd" in a.size ? usd(a.size.usd * a.leverage) : "n/a"} at {a.leverage}x</dd></>}
                {a.stopPct && <><dt>Stop</dt><dd>-{a.stopPct}% on the position</dd></>}
                {a.targetPct && <><dt>Target</dt><dd>+{a.targetPct}% on the position</dd></>}
              </dl>
            </div>
          </div>
        ))}
      </div>
      {(s?.positions ?? []).length > 0 && (
        <div style={{ borderTop: "1px solid var(--line-soft)" }}>
          <table className="tbl">
            <thead><tr><th>Position</th><th className="r">Entry</th><th className="r">Exit</th><th className="r">Result</th></tr></thead>
            <tbody>{s.positions.map((p: any) => (
              <tr key={p.id}>
                <td>{p.side} {Number(p.size)} {p.market} <span className="faint small">{p.mode}</span></td>
                <td className="r">{price(Number(p.entry_px))}</td>
                <td className="r">{p.exit_px ? price(Number(p.exit_px)) : <span className="faint">open</span>}</td>
                <td className={`r ${Number(p.pnl_usd) >= 0 ? "pos" : "neg"}`}>{p.pnl_usd !== null ? usd(Number(p.pnl_usd)) : ""}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      <div className="actions-row">
        {running ? (
          <HoldButton onHold={stop}>Hold to stop and close</HoldButton>
        ) : status === "draft" || status === "stopped" ? (
          <>
            <div className="seg" role="group" aria-label="Mode">
              {(["practice", "alerts", "live"] as const).map((m) => <button key={m} aria-pressed={mode === m} onClick={() => setMode(m)}>{m === "practice" ? "Practice" : m === "alerts" ? "Alerts only" : "Live"}</button>)}
            </div>
            <button className="btn primary" disabled={busy} onClick={start}>Start</button>
            <span className="faint small grow hint">{mode === "practice" ? "Pretend money at real prices." : mode === "alerts" ? "Tells you when it would trade." : "Real money from your own wallet. Asks before every trade."}</span>
            {modeReason && <ModeNote text={modeReason} className="wide" />}
          </>
        ) : <span className="faint small">This strategy finished.</span>}
        {err && <span className="err">{err}</span>}
        {s?.strategy?.last_error && <span className="err">{s.strategy.last_error}</span>}
      </div>
    </div>
  );
}

export function StatusChip({ status, mode }: { status: string; mode?: string }) {
  if (status === "running") return <span className="chip good">Running{mode ? `, ${mode === "alerts" ? "alerts" : mode}` : ""}</span>;
  if (status === "done") return <span className="chip info">Done</span>;
  if (status === "stopped") return <span className="chip">Stopped</span>;
  if (status === "error") return <span className="chip bad">Error</span>;
  return <span className="chip">Draft</span>;
}

/** Hold for 1.2 s so a stop never fires by accident. */
export function HoldButton({ onHold, children }: { onHold: () => void; children: React.ReactNode }) {
  const [p, setP] = useState(0);
  const t = useRef<number | null>(null);
  const begin = () => {
    const t0 = performance.now();
    const tick = () => {
      const f = Math.min(1, (performance.now() - t0) / 1200);
      setP(f);
      if (f >= 1) { t.current = null; setP(0); onHold(); return; }
      t.current = requestAnimationFrame(tick);
    };
    t.current = requestAnimationFrame(tick);
  };
  const end = () => { if (t.current) cancelAnimationFrame(t.current); t.current = null; setP(0); };
  return (
    <button className="btn danger hold" onPointerDown={begin} onPointerUp={end} onPointerLeave={end}
      onKeyDown={(e) => { if ((e.key === " " || e.key === "Enter") && !t.current) begin(); }} onKeyUp={end}>
      <div className="fill" style={{ transform: `scaleX(${p})` }} />
      <span>{children}</span>
    </button>
  );
}

const fmtRule = (v: unknown, unit?: string) => (v === undefined || v === null ? "not set" : Array.isArray(v) ? v.join(", ") : `${v}${unit ? " " + unit : ""}`);

/** Rule changes tome proposes. Nothing is saved until the user confirms here. */
function RulesProposal({ data }: { data: any }) {
  const [state, setState] = useState<"open" | "saved" | "dismissed">("open");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const act = async (what: "confirm" | "dismiss") => {
    setBusy(true); setErr(null);
    try { await api(`/api/coach/rules/proposals/${data.proposalId}/${what}`, { body: {} }); setState(what === "confirm" ? "saved" : "dismissed"); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="card">
      <div className="card-h"><span className="card-t">Your rules</span>
        {state === "saved" ? <span className="chip good">Saved</span> : state === "dismissed" ? <span className="chip">Not saved</span> : <span className="chip warn">Waiting for you</span>}
        <span className="grow" /><a className="small muted" {...webLink("/coach")}>Coach</a></div>
      <div style={{ overflowX: "auto" }}>
        <table className="tbl">
          <thead><tr><th>Rule</th><th className="r">Now</th><th className="r">New</th></tr></thead>
          <tbody>{(data.changes ?? []).map((c: any) => <tr key={c.rule}><td>{c.label ?? c.rule}</td><td className="r faint">{fmtRule(c.from, c.unit)}</td><td className="r">{fmtRule(c.to, c.unit)}</td></tr>)}</tbody>
        </table>
      </div>
      {state === "open" && (
        <div className="actions-row">
          <button className="btn primary" disabled={busy} onClick={() => act("confirm")}>Confirm</button>
          <button className="btn" disabled={busy} onClick={() => act("dismiss")}>Dismiss</button>
          {err && <span className="err">{err}</span>}
        </div>
      )}
    </div>
  );
}

const shortAddr = (m: string) => (m.length > 12 ? `${m.slice(0, 4)}...${m.slice(-4)}` : m);
const mmss = (ms: number) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const bps = (n: number) => `${(n / 100).toFixed(2)}%`;

/** A token amount short enough to read at a glance; the exact one goes in the title. */
const amount = (n: number) => n.toLocaleString("en-US", { maximumSignificantDigits: Math.abs(n) >= 1000 ? 7 : 5 });

/** A safety check's value in words a person reads: the raw figure means little without its unit. */
export function checkValue(c: { id?: string; value?: unknown }): string | null {
  const v = c.value;
  if (v == null || typeof v === "boolean") return null; // the tick or cross already says it
  if (typeof v !== "number") return String(v);
  switch (c.id) {
    case "liquidity": return compactUsd(v);
    case "organic_score": return `${v} of 100`;
    case "top_holders": return `${v}%`;
    case "age": return v >= 8760 ? `${(v / 8760).toFixed(1)} years` : v >= 48 ? `${Math.floor(v / 24)} days` : `${v} hours`;
    default: return v.toLocaleString("en-US");
  }
}
const CHECK_LABEL: Record<string, string> = { liquidity: "Liquidity", organic_score: "Organic trading score", top_holders: "Held by the top holders", age: "Age of its first pool" };

/** The venue's safety checks: one line when all is well, opened when one fails. A noted check was not judged, and is not counted as passed. */
function SafetyChecks({ checks }: { checks: any[] }) {
  const state = (c: any) => (c.pass === false || c.ok === false ? "bad" : c.note ? "skip" : "good");
  const count = (w: string) => checks.filter((c) => state(c) === w).length;
  const bad = count("bad"), skip = count("skip"), good = count("good");
  const parts = [bad ? `${bad} failed` : "", good ? `${good} passed` : "", skip ? `${skip} not checked` : ""].filter(Boolean);
  return (
    <details className="trade-checks" open={bad > 0} data-bad={bad > 0 || undefined}>
      <summary>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M12 3 5 5.6v5.6c0 4.4 2.9 8 7 9.8 4.1-1.8 7-5.4 7-9.8V5.6L12 3Z" />{bad ? <path d="M12 8.5v4M12 15.7v.1" /> : <path d="m9 12 2.2 2.2L15.2 10" />}</svg>
        <span className="grow">Safety checks</span>
        <span className="trade-checks-n">{parts.join(", ")}</span>
        <svg className="chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m6 9 6 6 6-6" /></svg>
      </summary>
      <ul>
        {checks.map((c: any, i: number) => {
          const st = state(c), v = checkValue(c);
          return (
            <li key={i} className={st}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" role="img" aria-label={st === "bad" ? "Fails" : st === "good" ? "Passes" : "Not checked"}>{st === "bad" ? <path d="M6 6l12 12M18 6 6 18" /> : st === "good" ? <path d="M20 6 9 17l-5-5" /> : <path d="M5 12h14" />}</svg>
              <span className="grow">{CHECK_LABEL[c.id] ?? String(c.label ?? c.name ?? c.id)}{c.note ? <em>{String(c.note)}</em> : null}</span>
              {v ? <span className="num">{v}</span> : null}
            </li>
          );
        })}
      </ul>
    </details>
  );
}

/**
 * What signs a live trade (docs/VAULT.md V2). tome's server holds no key: approving a live request returns
 * the exact payload to sign, a key in the vault on this device signs it, and the signed payload goes back.
 * The host app (the extension panel, the web app) provides this object through SignerContext or the card's
 * `signer` prop. Without one, a live request cannot be approved from this device and the card says so.
 */
export interface TradeSigner {
  /** a vault holding a key is unlocked on this device */
  ready: boolean;
  /** why not, in plain words, when `ready` is false (for example "Unlock your key vault to approve") */
  lockedReason?: string;
  /** whether this device's vault holds the key at this address; when absent the card assumes it does */
  holds?: (keyAddress: string) => boolean;
  /**
   * Sign the payload approve returned (`sign`; `summary` says in plain words what it is) and return the body
   * for POST /api/trades/:id/submit: Hyperliquid { signature: {r,s,v}, pre?: [{r,s,v}], post?: [{r,s,v}] },
   * Solana { signedTxBase64 }. Reject the promise when the user declines or the vault is locked.
   */
  sign: (sign: any, summary: string[]) => Promise<Record<string, unknown>>;
}
/** Default: no signer. Practice requests work everywhere; live ones need a host that provides one. */
export const SignerContext = createContext<TradeSigner | null>(null);

const keyShort = (a: string) => (a.length > 10 ? `${a.slice(0, 4)}..${a.slice(-2)}` : a);

/**
 * tome asks before every trade. This card is the ask: the resolved order, the price when it was asked,
 * the stop and target that approving pre-approves, the plan, and a countdown. Approve and Reject call the
 * API directly (no chat turn, no model). It keeps reading the request, so one answered somewhere else
 * (another tab, the extension) or expired updates here too. Every figure comes from the stored request.
 *
 * Practice: Approve fills at once. Live: Approve asks the API for the payload, the signer signs it on this
 * device ("Signing"), the card posts it back ("Sending"), then shows the fill. With no signer, or one that
 * is not ready, the card says why and never calls approve for a live request.
 */
/** cashAfterUsd: practice USDC left after this request, as the server worked it out. cashUsd: the practice cash
 *  now, when the host has it and the server gave no figure (a strategy's request): the card then works out the
 *  same sum the chat tool does (cash minus the margin minus the quoted fee). */
export function TradeRequest({ id, initial, onSettled, signer: signerProp, cashAfterUsd: givenAfter, cashUsd, modeNote }: { id: string; initial?: any; onSettled?: (status: string) => void; signer?: TradeSigner | null; cashAfterUsd?: number | null; cashUsd?: number | null; modeNote?: string | null }) {
  const ctxSigner = useContext(SignerContext);
  const signer = signerProp === undefined ? ctxSigner : signerProp;
  const [t, setT] = useState<any>(initial ?? null);
  const [busy, setBusy] = useState<"approve" | "signing" | "sending" | "reject" | null>(null);
  const [signing, setSigning] = useState<string[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  // the countdown runs on the server's clock: this is how far this device's clock is from it
  const skew = useRef(initial?.serverNow ? new Date(initial.serverNow).getTime() - Date.now() : 0);
  const take = (r: any) => { if (r?.serverNow) skew.current = new Date(r.serverNow).getTime() - Date.now(); setT(r); };
  const load = async () => { try { take(await api(`/api/trades/${id}`)); setErr(null); } catch (e) { setErr((e as Error).message); } };
  const status: string | undefined = t?.status;
  const open = status === "pending" || status === "approved";
  useEffect(() => { load(); }, [id]);
  useEffect(() => {
    if (!open) return;
    const p = setInterval(load, 2000);
    const c = setInterval(() => setNow(Date.now()), 250);
    return () => { clearInterval(p); clearInterval(c); };
  }, [id, open]);
  useEffect(() => { if (status && !open) onSettled?.(status); }, [status, open]);
  // a fill or a close moves the practice cash: the headers read it again
  useEffect(() => { if (status === "executed") refreshBalance(); }, [status]);
  if (!t) return err ? <div className="card card-b err">{err}</div> : null;

  const o = t.order ?? {}, qt = t.quote ?? {}, ex = t.exits ?? {}, res = t.result ?? {};
  const spend = Number(o.size_usd), fee = Number(qt.est_fee_usd ?? 0);
  const cashAfterUsd = fin(givenAfter) ? givenAfter : fin(cashUsd) && Number.isFinite(spend) ? cashUsd - spend - (Number.isFinite(fee) ? fee : 0) : null;
  const isClose = t.kind === "close";
  const outcome = String(o.market ?? "").startsWith("outcome:");
  // spot buys and prediction market shares: an amount, no leverage, no position value
  const sol = o.venue === "solana" || o.venue === "evm" || outcome;
  const name = o.symbol ? String(o.symbol) : outcome ? String(o.side_name ?? o.market) : sol ? shortAddr(String(o.market)) : String(o.market);
  const unit = outcome ? "shares" : sol ? (o.symbol ? String(o.symbol) : "tokens") : name;
  const netName = outcome ? `${networkLabel("hyperliquid", o.network)} prediction market`
    : o.venue === "evm" || o.venue === "solana" ? networkLabel(o.venue, o.network)
    : o.mode === "live" ? networkLabel("hyperliquid", o.network) : null;
  // live on a mainnet: one plain line that says real money moves
  const realMoney = realMoneyLine(o.venue ?? "hyperliquid", o.network, o.mode);
  // safety checks a venue ran before asking (Solana tokens through Jupiter): each one named, its value, pass or fail
  const checks: any[] = Array.isArray(qt.checks) ? qt.checks : Array.isArray(qt.safety?.checks) ? qt.safety.checks : [];
  const left = new Date(t.expiresAt).getTime() - (now + skew.current);
  const total = new Date(t.expiresAt).getTime() - new Date(t.createdAt).getTime();
  const live = o.mode === "live";
  // approved and prepared, but no device has signed it yet (this one failed to, or another one approved)
  const unsigned = status === "approved" && t.awaitingSignature === true && busy === null;
  const sending = busy === "approve" || busy === "signing" || busy === "sending" || (status === "approved" && !unsigned);
  const keyAddress: string | null = t.keyAddress ?? o.key_address ?? null;
  // why this device cannot sign a live request, or null when it can
  const cannotSign = !live ? null
    : !signer || (keyAddress && signer.holds && !signer.holds(keyAddress)) ? `This device does not hold the key${keyAddress ? ` for ${keyShort(keyAddress)}` : ""}`
    : !signer.ready ? signer.lockedReason ?? "Unlock your key vault to approve"
    : null;
  const act = async (what: "approve" | "reject") => {
    if (what === "approve" && cannotSign) return; // a live request is never approved from a device that cannot sign it
    setBusy(what); setErr(null);
    try {
      const r: any = await api(`/api/trades/${id}/${what}`, { body: {} });
      if (r?.status !== "sign") { take(r); return; }
      // live: the server prepared the payload; the key on this device signs it, then it goes back
      if (r.trade) take(r.trade);
      setSigning(Array.isArray(r.summary) ? r.summary : []);
      setBusy("signing");
      const body = await signer!.sign(r.sign, Array.isArray(r.summary) ? r.summary : []);
      setBusy("sending");
      take(await api(`/api/trades/${id}/submit`, { body }));
    } catch (e) { setErr((e as Error).message); await load(); } finally { setBusy(null); setSigning(null); }
  };
  const exitsWord = ex.stop_pct != null && ex.target_pct != null ? "stop and target" : ex.stop_pct != null ? "stop" : "target";
  const title = outcome ? (isClose ? `Sell ${o.label ?? name}` : String(o.label ?? `Buy ${name}`))
    : isClose ? (sol ? `Sell ${name}` : `Close ${name}${o.side ? ` ${o.side}` : ""}`) : sol ? `Buy ${name}` : `${o.side === "short" ? "Short" : "Long"} ${name}${o.leverage ? ` ${o.leverage}x` : ""}`;
  const from = t.source === "strategy" ? `Strategy${t.name ? `: ${t.name}` : ""}` : t.source === "agent" ? `Agent${t.name ? `: ${t.name}` : ""}` : "From this chat";
  const chip = status === "pending" ? (left > 0 ? <span className="chip warn">{t.urgent ? "Needs your signature" : "Waiting for you"}</span> : <span className="chip">Expired</span>)
    : unsigned ? <span className="chip warn">Needs a signature</span>
    : status === "approved" ? <span className="chip info">{busy === "signing" ? "Signing" : "Sending"}</span>
    : status === "executed" ? <span className="chip good">{isClose ? "Closed" : res.status === "practice" ? "Practice fill" : "Filled"}</span>
    : status === "failed" ? <span className="chip bad">Not placed</span>
    : status === "rejected" ? <span className="chip">Rejected</span> : <span className="chip">Expired</span>;
  return (
    <div className="card trade" data-status={status}>
      <div className="trade-h">
        <CoinMark market={logoCoin(o.market) ? o.market : o.symbol} className="trade-logo" fallback={<span className="trade-logo letter" aria-hidden>{(outcome ? "?" : name.replace(/^[a-z]+:/, "")).slice(0, 1).toUpperCase()}</span>} />
        <div className="grow trade-who">
          <span className="trade-t">{title}</span>
          <span className="trade-from">{o.mode === "live" ? <b>Live</b> : "Practice"}, {from[0]!.toLowerCase() + from.slice(1)}</span>
        </div>
        {chip}
      </div>
      {realMoney && <div className="trade-real small">{realMoney}</div>}
      {!live && !isClose && modeNote && <ModeNote text={modeNote} />}
      <div className="trade-hero">
        {isClose ? (
          <>
            {Number.isFinite(Number(o.size)) && <div><span>{sol ? "You sell" : "You close"}</span><b className="num">{Number(o.size)} <small>{unit}</small></b></div>}
            {qt.est_pnl_usd != null && <div><span>Result if closed then</span><b className={`num ${Number(qt.est_pnl_usd) >= 0 ? "pos" : "neg"}`}>{usd(Number(qt.est_pnl_usd))}</b></div>}
          </>
        ) : (
          <>
            <div><span>{sol ? "You pay" : "Margin"}</span><b className="num">{usd(Number(o.size_usd))}{o.pay ? <small> {String(o.pay)}</small> : null}</b></div>
            {!sol ? <div><span>Position at {o.leverage}x</span><b className="num">{usd(Number(o.notional_usd))}</b>{Number.isFinite(Number(o.size)) && <em className="num" title={`${Number(o.size)} ${unit}`}>about {amount(Number(o.size))} {unit}</em>}</div>
              : Number.isFinite(Number(o.size)) && <div><span>{outcome ? "You get" : "You get about"}</span><b className="num" title={`${Number(o.size)} ${unit}`}>{outcome ? Number(o.size) : amount(Number(o.size))} <small>{unit}</small></b></div>}
          </>
        )}
      </div>
      <div className="trade-px">
        {isClose && qt.entry_px != null && <div><span>Entry</span><b className="num">{price(Number(qt.entry_px))}</b></div>}
        {qt.px != null && <div><span>Price when asked</span><b className="num">{price(Number(qt.px))}</b></div>}
        {!isClose && ex.stop_pct != null && <div className="stop"><span>Stop</span><b className="num">{ex.stop_px != null ? price(Number(ex.stop_px)) : `-${ex.stop_pct}%`}</b><em>-{ex.stop_pct}% on the position</em></div>}
        {!isClose && ex.target_pct != null && <div className="target"><span>Target</span><b className="num">{ex.target_px != null ? price(Number(ex.target_px)) : `+${ex.target_pct}%`}</b><em>+{ex.target_pct}% on the position</em></div>}
      </div>
      <dl className="trade-kv">
        {outcome && o.question && <div className="wide"><dt>Question</dt><dd>{String(o.question)}</dd></div>}
        {netName && <div><dt>Network</dt><dd>{netName}</dd></div>}
        {o.account_label && <div><dt>Account</dt><dd>{o.account_label}</dd></div>}
        {qt.est_slippage_bps != null && <div><dt>Estimated slippage</dt><dd>{bps(Number(qt.est_slippage_bps))}</dd></div>}
        {o.max_slippage_bps != null && qt.est_slippage_bps == null && <div><dt>Slippage limit</dt><dd>{bps(Number(o.max_slippage_bps))}</dd></div>}
        {qt.est_fee_usd != null && <div><dt>Estimated fee</dt><dd>{usd(Number(qt.est_fee_usd), 4)}{qt.fee_note ? <span className="faint"> ({qt.fee_note})</span> : null}</dd></div>}
        {!isClose && !live && fin(cashAfterUsd) && (status === "pending" || status === "approved") && <div><dt>Cash after</dt><dd>{usd(cashAfterUsd)}<span className="faint"> practice USDC</span></dd></div>}
        {qt.route && <div><dt>Route</dt><dd>{typeof qt.route === "string" ? qt.route : String(qt.route?.label ?? qt.route?.name ?? "")}</dd></div>}
      </dl>
      {checks.length > 0 && <SafetyChecks checks={checks} />}
      <div className="trade-plan" title={t.plan}>{t.plan}</div>
      {!isClose && (ex.stop_pct != null || ex.target_pct != null) && status === "pending" && left > 0 && (
        <div className="trade-note faint small">
          {!live ? `Approving also approves the ${exitsWord} above. ${exitsWord === "stop and target" ? "They act" : "It acts"} without asking again.`
            : sol ? "Stops and targets on Solana only fire while a device holding this key is open."
            : ex.on_venue ? `Approving also places the ${exitsWord} above on Hyperliquid, so ${exitsWord === "stop and target" ? "they fire" : "it fires"} with this device off.`
            : `The ${exitsWord} above ${exitsWord === "stop and target" ? "are" : "is"} not placed on Hyperliquid: ${exitsWord === "stop and target" ? "they only fire" : "it only fires"} while a device holding this key is open.`}
        </div>
      )}
      {signing && signing.length > 0 && (
        <div className="trade-note small" role="status">{signing.map((line, i) => <div key={i}>{line}</div>)}</div>
      )}
      {cannotSign && (status === "pending" && left > 0 || unsigned) && <div className="trade-note small" role="status">{cannotSign}</div>}
      <div className="actions-row">
        {status === "pending" && left > 0 || sending || unsigned ? (
          <>
            <button className="btn primary" disabled={busy !== null || sending || cannotSign !== null} onClick={() => act("approve")}>
              {busy === "signing" ? "Signing" : sending ? "Sending" : unsigned ? "Sign and send" : "Approve"}
            </button>
            {!sending && <button className="btn" disabled={busy !== null} onClick={() => act("reject")}>Reject</button>}
            <span className="grow" />
            {!sending && (
              <span className={`trade-count${left < 20_000 ? " soon" : ""}`} role="timer" aria-label="Time left to answer">
                <span className="faint small">Expires in</span> <span className="num">{mmss(left)}</span>
                <span className="trade-bar" aria-hidden><span style={{ transform: `scaleX(${total > 0 ? Math.max(0, Math.min(1, left / total)) : 0})` }} /></span>
              </span>
            )}
          </>
        ) : status === "executed" ? (
          <span className="trade-done">
            {isClose
              ? <>Closed{res.fill_px != null ? <> at <strong className="num">{price(Number(res.fill_px))}</strong></> : null}{res.pnl_usd != null ? <>, <span className={Number(res.pnl_usd) >= 0 ? "pos" : "neg"}>{usd(Number(res.pnl_usd))}</span></> : null}.</>
              : <>{res.status === "practice" ? "Practice fill" : "Filled"}: <strong className="num">{Number(res.fill_sz)} {unit}</strong> at <strong className="num">{price(Number(res.fill_px))}</strong>.</>}
            {t.latencyMs != null && <span className="faint"> Order sent <span className="num">{t.latencyMs} ms</span> after you approved.</span>}
          </span>
        ) : status === "failed" ? (
          <span className="err">{res.reason ?? "The order was not placed."}</span>
        ) : status === "rejected" ? (
          <span className="faint">{res.reason && res.reason !== "rejected by you" ? `Cancelled: ${res.reason}. Nothing was traded.` : "You rejected this. Nothing was traded."}</span>
        ) : (
          <span className="faint">Expired without an answer. Nothing was traded.</span>
        )}
        {err && <span className="err">{err}</span>}
      </div>
      {status === "executed" && !isClose && res.positionId ? <FollowUps positionId={String(res.positionId)} name={name} side={sol ? null : (o.side ?? null)} /> : null}
    </div>
  );
}

/**
 * After a fill: Set stop, Take profit and Close half send a short message as the user (tome then proposes
 * it); Close closes the position directly (practice at once; live becomes a close request shown here).
 * Only while the position is still open; the message chips only inside a chat.
 */
function FollowUps({ positionId, name, side }: { positionId: string; name: string; side: string | null }) {
  const chat = useChatActions();
  const [pos, setPos] = useState<{ open: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [closeReq, setCloseReq] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => api(`/api/positions/${positionId}`).then((p) => { if (live) setPos(p); }).catch(() => { if (live) setPos(null); });
    load();
    window.addEventListener("tome:balance", load);
    return () => { live = false; window.removeEventListener("tome:balance", load); };
  }, [positionId]);
  const what = side ? `my ${name} ${side}` : `my ${name}`;
  const close = async () => {
    setBusy(true); setErr(null);
    try {
      const r: any = await api(`/api/positions/${positionId}/close`, { body: {} });
      if (r?.trade) setCloseReq(r.trade);
      else { setDone(typeof r?.closed === "string" ? r.closed : "Closed."); setPos({ open: false }); refreshBalance(); }
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  if (closeReq) return <div className="followups-req"><TradeRequest id={String(closeReq.id)} initial={closeReq} /></div>;
  if (done) return <div className="followups faint small" role="status">{done}</div>;
  if (!pos?.open) return null;
  const say = (text: string) => chat?.send(text);
  const off = busy || Boolean(chat?.busy);
  return (
    <div className="followups" role="group" aria-label="Next steps for this position">
      {chat ? (
        <>
          <button type="button" className="btn small" disabled={off} onClick={() => say(`Set a stop on ${what}`)}>Set stop</button>
          <button type="button" className="btn small" disabled={off} onClick={() => say(`Set a take profit on ${what}`)}>Take profit</button>
          <button type="button" className="btn small" disabled={off} onClick={() => say(`Close half of ${what}`)}>Close half</button>
        </>
      ) : null}
      <button type="button" className="btn small" disabled={busy} onClick={close}>{busy ? "Closing" : "Close"}</button>
      {err ? <span className="err small">{err}</span> : null}
    </div>
  );
}

/**
 * Why a trade, ticket or strategy is practice when live is the default (owner 2026-12-25): one plain sentence from
 * the server, with a link to Keys when it ends by pointing there.
 */
export function ModeNote({ text, className = "" }: { text: string; className?: string }) {
  const keys = /Keys\.?$/.test(text.trim());
  const body = keys ? text.trim().replace(/\s*Turn (one|it) on in Keys\.?$/, "") : text;
  return (
    <div className={`mode-note small ${className}`.trim()} role="note">
      <span>{body}</span>
      {keys && <> <a {...webLink("/keys")}>{/Turn it on/.test(text) ? "Turn it on in Keys" : "Turn one on in Keys"}</a>.</>}
    </div>
  );
}
