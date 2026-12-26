"use client";
// Everything the account holds and did, across strategies and one-off trades (docs/WIDGETS.md, Portfolio).
// Practice and live are separate books: the switch picks one, they are never added together.
import Link from "next/link";
import { useEffect, useState } from "react";
import { api, price, usd } from "@/lib/api";
import { CoinMark, isAddress, marketName, refreshBalance, usePracticeBalance, useTradeMode, type TradeModeView, type LiveWallet } from "@tome/ui-chat";
import { PnlLine, ago, signed } from "@/components/strategy-side";
import "../workflow.css";
import "./portfolio.css";

type Mode = "practice" | "live";
type From = { strategyId: string | null; strategyName: string | null };
type Open = From & { id: string; market: string; side: string; size: number; entryPx: number; stopPx: number | null; targetPx: number | null; markPx: number | null; unrealisedUsd: number | null; openedAt: string };
type Act = From & { kind: "order" | "request"; id: string; request_kind?: string; market: string; side: string | null; size_usd: number | null; leverage: number | null; status: string; fill_px?: number | null; reason?: string | null; at: string };
type Book = { mode: Mode; realisedUsd: number; unrealisedUsd: number | null; closed: number; points: [number, number][]; open: Open[]; activity: Act[] };
type Balance = { cashUsd: number; inPositionsUsd: number | null; equityUsd: number | null; open: number; unpriced: number };

const FIRST = 8;
const money = (v: number | null | undefined) => (v === null || v === undefined ? "n/a" : usd(v));
const tone = (v: number | null) => (!v ? "" : v > 0 ? "pos" : "neg");
const gain = (v: number) => (v === 0 ? usd(0) : signed(v));
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export default function PortfolioPage() {
  // live by default: the page opens on Live when a wallet is switched on for any venue, else on Practice and says why
  const [picked, setMode] = useState<Mode | null>(null);
  const { view } = useTradeMode();
  const mode: Mode | null = picked ?? view?.mode ?? null;
  const [b, setB] = useState<Book | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const { balance } = usePracticeBalance();
  useEffect(() => {
    if (!mode) return;
    let on = true;
    const load = () => api<Book>(`/api/portfolio?mode=${mode}`).then((r) => { if (on) { setB(r); setErr(null); } }).catch((e) => { if (on) setErr((e as Error).message); });
    load(); const t = setInterval(load, 10000);
    return () => { on = false; clearInterval(t); };
  }, [mode, tick]);
  useEffect(() => { setB(null); }, [mode]);
  return (
    <div className="page pf">
      <div className="pf-head">
        <div className="grow">
          <h1 className="h1">Portfolio</h1>
          <p className="sub">{mode === null ? "\u00a0" : mode === "practice" ? "Practice money at real prices." : "Your own wallets, real money on mainnet."}</p>
        </div>
        <span className="pf-seg" role="group" aria-label="Money">
          {(["live", "practice"] as const).map((m) => <button key={m} type="button" aria-pressed={mode === m} disabled={mode === null} onClick={() => setMode(m)}>{cap(m)}</button>)}
        </span>
      </div>
      {mode === "practice" && view?.mode === "practice" && view.reason && <Why text={view.reason} />}
      {err && <p className="err">{err}</p>}
      {!b || !mode ? !err && <p className="faint">Loading.</p> : (
        <div className="pf-stack">
          <Overview b={b} balance={mode === "practice" ? balance : null} wallets={mode === "live" ? view : null} onReset={() => { refreshBalance(); setTick((x) => x + 1); }} />
          <Positions open={b.open} />
          <Activity key={mode} rows={b.activity} />
        </div>
      )}
    </div>
  );
}

/** What it is worth and how it has done; beside it, where the money sits. Live has no single balance, so it leads with the result. */
function Overview({ b, balance, wallets, onReset }: { b: Book; balance: Balance | null; wallets: TradeModeView | null; onReset: () => void }) {
  const practice = b.mode === "practice";
  const total = b.unrealisedUsd === null ? null : b.realisedUsd + b.unrealisedUsd;
  const held = balance?.inPositionsUsd ?? null;
  const share = balance && held !== null && balance.cashUsd + held > 0 ? Math.max(0, Math.min(1, held / (balance.cashUsd + held))) : null;
  return (
    <section className={`pf-top${practice ? " practice-cash" : ""}`} aria-label="Overview">
      <div className="pf-card pf-worth">
        <span className="pf-k">{practice ? "Equity" : "Profit and loss"}</span>
        {practice ? (
          <>
            <b className="pf-big num">{balance ? money(balance.equityUsd) : "..."}</b>
            <span className="pf-under"><b className={`num ${tone(total)}`}>{total === null ? "n/a" : gain(total)}</b> profit and loss</span>
          </>
        ) : <b className={`pf-big num ${tone(total)}`}>{total === null ? "n/a" : gain(total)}</b>}
        <div className={`pf-chart ${tone(b.realisedUsd)}`}>
          {b.points.length > 0 ? <PnlLine points={b.points} from={b.points[0]![0]} height={150} /> : (
            <div className="pf-flat"><i aria-hidden /><span>Your result is drawn here once a trade closes.</span></div>
          )}
        </div>
      </div>
      <div className="pf-card pf-split">
        {practice && (
          <>
            <div className="pf-bar" role="img" aria-label={share === null ? "Not known now" : `${Math.round(share * 100)}% in positions, the rest in cash`}>
              {share !== null && <><i className="cash" style={{ flexGrow: 1 - share }} />{share > 0 && <i className="held" style={{ flexGrow: share }} />}</>}
            </div>
            <div className="pf-line"><span className="dot cash">Cash</span><b className="num" data-testid="pc-cash">{balance ? money(balance.cashUsd) : "..."}</b></div>
            <div className="pf-line"><span className="dot held">In positions</span><b className="num">{balance ? money(held) : "..."}</b></div>
            {balance && held === null && balance.unpriced > 0 ? <p className="pf-small">{balance.unpriced} without a price now</p> : null}
            <hr />
          </>
        )}
        {!practice && <Wallets view={wallets} />}
        <div className="pf-line"><span>Open result</span><b className={`num ${tone(b.unrealisedUsd)}`}>{b.open.length === 0 ? "nothing open" : b.unrealisedUsd === null ? "no price for some" : gain(b.unrealisedUsd)}</b></div>
        <div className="pf-line"><span>Closed result</span><b className={`num ${tone(b.realisedUsd)}`}>{b.closed === 0 ? "none closed" : gain(b.realisedUsd)}</b></div>
        {b.closed > 0 && <div className="pf-line"><span>Closed trades</span><b className="num">{b.closed}</b></div>}
        {practice && <Reset onReset={onReset} />}
      </div>
    </section>
  );
}

/** Sets practice USDC back to the start; asks once more inline. */
function Reset({ onReset }: { onReset: () => void }) {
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
  return (
    <div className="pf-reset">
      {asking ? (
        <>
          <p className="pf-small">Close every practice position and set practice USDC back to the starting amount? Your history stays.</p>
          <div className="row">
            <button type="button" className="btn danger" disabled={busy} onClick={reset}>{busy ? "Resetting" : "Yes, reset"}</button>
            <button type="button" className="btn" disabled={busy} onClick={() => setAsking(false)}>Keep it</button>
          </div>
        </>
      ) : (
        <>
          <p className="pf-small" role="status">{note ?? "Practice trades pay the venue's real fees."}</p>
          <button type="button" className="btn" onClick={() => { setNote(null); setAsking(true); }}>Reset practice</button>
        </>
      )}
      {err ? <p className="err">{err}</p> : null}
    </div>
  );
}

/** Why the page opened on practice when live is the default: the server's sentence, with a way to Keys. */
function Why({ text }: { text: string }) {
  const keys = /Keys\.?$/.test(text.trim());
  return (
    <div className="pf-why" role="note">
      <span className="grow">{keys ? text.trim().replace(/\s*Turn (one|it) on in Keys\.?$/, "") : text}</span>
      {keys && <Link className="btn small" href="/keys">{/Turn it on/.test(text) ? "Turn it on in Keys" : "Turn one on in Keys"}</Link>}
    </div>
  );
}

const amt = (n: number, unit: string) => (unit === "USD" || unit === "USDC" ? `${usd(n)}${unit === "USDC" ? " USDC" : ""}` : `${n.toLocaleString("en-US", { maximumFractionDigits: n >= 1 ? 4 : 6 })} ${unit}`);
const addrShort = (a: string) => (a.length > 12 ? `${a.slice(0, 6)}...${a.slice(-4)}` : a);

// Chain marks: the coin icons tome shows everywhere (Hyperliquid's), and Base's own mark (public/site/venues/marks).
const chainMark = (w: LiveWallet): string | null => {
  if (w.venue === "hyperliquid") return "https://app.hyperliquid.xyz/coins/HYPE.svg";
  if (w.venue === "solana") return "https://app.hyperliquid.xyz/coins/SOL.svg";
  if (w.network === "arbitrum") return "https://app.hyperliquid.xyz/coins/ARB.svg";
  if (w.network === "base") return "/site/venues/marks/base.svg";
  if (w.network === "ethereum") return "https://app.hyperliquid.xyz/coins/ETH.svg";
  return null;
};
// a wallet line's token: dollar lines (a perps account) read as USDC
const lineCoin = (unit: string) => (unit === "USD" || unit === "usd" ? "USDC" : unit);

/** What the live wallets hold, read from each venue now. A wallet that could not be read says so and has no figure. */
function Wallets({ view }: { view: TradeModeView | null }) {
  if (!view) return <p className="pf-small">Reading your wallets.</p>;
  if (view.balances.length === 0) return <><p className="pf-small">No wallet is switched on for live trading. <Link href="/keys">Turn one on in Keys</Link>.</p><hr /></>;
  return (
    <>
      <div className="pf-line"><span>In your wallets</span><b className="num" data-testid="pf-live-total">{view.totalUsd === null ? "not all readable" : usd(view.totalUsd)}</b></div>
      {view.balances.map((w: LiveWallet) => (
        <div key={`${w.venue}:${w.network}:${w.address}`} className="pf-wallet">
          <div className="pf-line pf-whead">
            <span className="pf-wname">
              {chainMark(w) ? <img className="pf-chain" src={chainMark(w)!} alt="" width={22} height={22} /> : <span className="pf-chain" />}
              <span>{w.name}<span className="pf-addr" title={w.address}>{addrShort(w.address)}</span></span>
            </span>
            <b className="num">{w.usd === null ? "n/a" : usd(w.usd)}</b>
          </div>
          {w.lines.map((l) => (
            <div key={l.label} className="pf-line pf-sub">
              <span className="pf-tok"><CoinMark market={lineCoin(l.unit)} className="pf-coin" fallback={<span className="pf-coin" />} />{l.label}</span>
              <span className="num">{amt(l.amount, l.unit)}</span>
            </div>
          ))}
          {w.error && <p className="pf-small">{w.error}</p>}
        </div>
      ))}
      {view.balances.some((w) => w.lines.some((l) => l.unit === "SOL" || l.unit === "ETH")) && <p className="pf-small">SOL and ETH are valued at the Hyperliquid price.</p>}
      <hr />
    </>
  );
}

function Source({ s }: { s: From }) {
  return s.strategyId ? <Link href={`/strategies/${s.strategyId}`}>{s.strategyName ?? "Strategy"}</Link> : <>One-off trade</>;
}

function Mark({ market }: { market: string }) {
  return <CoinMark market={market} className="pf-logo" fallback={<span className="pf-logo letter" aria-hidden>{market.startsWith("outcome:") ? "?" : marketName(market).charAt(0).toUpperCase()}</span>} />;
}

function Positions({ open }: { open: Open[] }) {
  return (
    <section className="pf-card" aria-label="Open positions">
      <div className="pf-h"><h2>Open positions</h2>{open.length > 0 && <span className="pf-n num">{open.length}</span>}</div>
      {open.length === 0 ? (
        <div className="pf-empty">
          <p><b>Nothing open</b>Tell tome what you think will happen and it will prepare a trade.</p>
          <Link className="btn primary" href="/chat">Find a trade</Link>
        </div>
      ) : (
        <div className="pf-scroll">
          <table className="pf-tbl">
            <thead><tr><th>Market</th><th className="r pf-wide">Entry</th><th className="r">Now</th><th className="r hide-sm">Stop</th><th className="r hide-sm">Target</th><th className="r">Result</th></tr></thead>
            <tbody>{open.map((p) => (
              <tr key={p.id}>
                <td><div className="pf-mkt"><Mark market={p.market} /><span><b>{cap(marketName(p.market))}</b><small>{isAddress(p.market) ? "Bought" : cap(p.side)}, <Source s={p} /></small></span></div></td>
                <td className="r pf-wide">{price(p.entryPx)}</td>
                <td className="r">{p.markPx === null ? <span className="pf-none">no price</span> : price(p.markPx)}</td>
                <td className="r hide-sm">{p.stopPx ? price(p.stopPx) : <span className="pf-none">none</span>}</td>
                <td className="r hide-sm">{p.targetPx ? price(p.targetPx) : <span className="pf-none">none</span>}</td>
                <td className={`r pf-res ${tone(p.unrealisedUsd)}`}>{p.unrealisedUsd === null ? "n/a" : gain(p.unrealisedUsd)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}

const STATUS: Record<string, [string, string]> = {
  filled: ["Filled", "good"], executed: ["Done", "good"], practice: ["Practice fill", "good"], pending: ["Waiting for you", "warn"], approved: ["Approved", "warn"],
  sent: ["Sent", "warn"], failed: ["Failed", "bad"], rejected: ["Rejected", ""], expired: ["Expired", ""],
};

/** "Asked to buy SOL", "Long ETH", "Asked to close BTC": spot is bought and sold, everything else has a side. */
function actTitle(a: Act): string {
  const name = marketName(a.market), spot = isAddress(a.market);
  if (a.kind === "request") return a.request_kind === "close" ? `Asked to ${spot ? "sell" : "close"} ${name}` : spot ? `Asked to buy ${name}` : `Asked to open ${a.side ? `${a.side} ` : ""}${name}`;
  if (spot && a.side) return `${a.side === "long" || a.side === "buy" ? "Bought" : "Sold"} ${name}`;
  return `${a.side ? `${cap(a.side)} ` : ""}${name}`;
}

function Activity({ rows }: { rows: Act[] }) {
  const [show, setShow] = useState<"all" | "order" | "request">("all");
  const [more, setMore] = useState(false);
  const hits = show === "all" ? rows : rows.filter((a) => a.kind === show);
  const seen = more ? hits : hits.slice(0, FIRST);
  return (
    <section className="pf-card" aria-label="Activity">
      <div className="pf-h">
        <h2>Activity</h2>
        {rows.length > 0 && (
          <span className="pf-seg small" role="group" aria-label="Show">
            {([["all", "All"], ["order", "Orders"], ["request", "Requests"]] as const).map(([k, l]) => <button key={k} type="button" aria-pressed={show === k} onClick={() => { setShow(k); setMore(false); }}>{l}</button>)}
          </span>
        )}
      </div>
      {seen.length === 0 ? <p className="pf-quiet">{rows.length === 0 ? "Requests and fills show up here." : show === "order" ? "No orders yet." : "No requests yet."}</p> : (
        <ul className="pf-acts">
          {seen.map((a) => {
            const [word, color] = STATUS[a.status] ?? [cap(a.status), ""];
            return (
              <li key={a.kind + a.id}>
                <Mark market={a.market} />
                <div className="grow">
                  <b>{actTitle(a)}</b>
                  <small>{ago(a.at)}, <Source s={a} />{a.reason ? `, ${a.reason}` : ""}</small>
                </div>
                <div className="pf-amt">
                  {a.size_usd !== null && <b className="num">{usd(a.size_usd)}{a.leverage && a.leverage > 1 ? ` at ${a.leverage}x` : ""}</b>}
                  {a.fill_px ? <small className="num">at {price(a.fill_px)}</small> : null}
                </div>
                <span className={`chip ${color}`}>{word}</span>
              </li>
            );
          })}
        </ul>
      )}
      {hits.length > FIRST && <button type="button" className="pf-more" onClick={() => setMore((m) => !m)}>{more ? "Show fewer" : `Show all ${hits.length}`}</button>}
    </section>
  );
}
