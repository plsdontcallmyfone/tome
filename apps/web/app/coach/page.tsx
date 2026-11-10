"use client";
// Coach: your own rules, the accounts tome reads, what it flagged, your numbers, and what tome keeps.
// Every figure here comes from the API (your venue fills, your rules, config defaults); when there is no
// data yet the page says so.
import { useCallback, useEffect, useState } from "react";
import { api, usd } from "@/lib/api";
import { HoldButton } from "@/components/cards";

type Eip1193 = { request: (a: { method: string; params?: unknown[] }) => Promise<any> };
const eth = (): Eip1193 | undefined => (window as any).ethereum;

// order and wording of the rules; units follow packages/coach RULE_LABELS
const RULES: { key: string; label: string; unit: string; help: string }[] = [
  { key: "maxLeverage", label: "Highest leverage", unit: "x", help: "Position size against your account." },
  { key: "maxRiskPctAtStop", label: "Most risked per trade", unit: "% of equity", help: "What you lose if the stop is hit. No stop counts the whole position." },
  { key: "stopRequiredWithinMin", label: "Stop set within", unit: "minutes", help: "After opening a position." },
  { key: "maxPositionPctEquity", label: "Largest position", unit: "% of equity", help: "One market, or one direction across related coins." },
  { key: "dailyLossLimitUsd", label: "Daily loss limit", unit: "USD", help: "No new trades after losing this much in a day." },
  { key: "maxTradesPerDay", label: "Most trades a day", unit: "trades", help: "" },
  { key: "coolOffAfterLosses", label: "Pause after losses in a row", unit: "losses", help: "" },
  { key: "coolOffMinutes", label: "Pause length", unit: "minutes", help: "" },
  { key: "eventBlackoutMin", label: "Nothing new before FOMC or CPI", unit: "minutes", help: "" },
  { key: "minHoldMin", label: "Shortest hold", unit: "minutes", help: "" },
  { key: "maxHoldHoursLosing", label: "Close a loser after", unit: "hours", help: "" },
];

const FLAG_LABEL: Record<string, string> = {
  overleveraged: "Overleveraged", no_stop: "No stop", stop_moved: "Stop moved away", risk_per_trade: "Too much risk", revenge: "Revenge trade",
  tilt: "Tilt", overtrading: "Overtrading", cutting_winners: "Cut a winner early", holding_losers: "Holding a loser", averaging_down: "Averaging down",
  against_plan: "Against your plan", event_risk: "Event risk", concentration: "Concentration", chasing: "Chasing", funding_bleed: "Funding bleed",
};

const short = (a: string) => `${a.slice(0, 6)}...${a.slice(-4)}`;
const when = (d: string | null) => (d ? new Date(d).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "never");
const num = (x: number | null | undefined, d = 2) => (x === null || x === undefined ? null : x.toLocaleString("en-US", { maximumFractionDigits: d }));
const hours = (h: number | null) => (h === null ? null : h < 1 ? `${Math.round(h * 60)} min` : h < 48 ? `${num(h, 1)} h` : `${num(h / 24, 1)} days`);

export default function CoachPage() {
  const [d, setD] = useState<any>(null);
  const [learn, setLearn] = useState<any>(null);
  const [defaults, setDefaults] = useState<Record<string, number> | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const c = await api("/api/coach");
      setD(c);
      api("/api/coach/learning").then(setLearn).catch(() => setLearn(null));
    } catch (e) { setErr((e as Error).message); }
  }, []);
  useEffect(() => {
    void load();
    api("/api/coach/defaults").then((r) => setDefaults(r.defaults)).catch(() => setDefaults(null));
  }, [load]);

  if (!d) return <div className="page"><h1 className="h1">Coach</h1>{err ? <p className="err" role="alert">{err}</p> : <p className="sub">Loading</p>}</div>;
  const p = learn?.profile;
  return (
    <div className="page coach">
      <h1 className="h1">Coach</h1>
      <p className="sub">tome reads your own trading, checks it against your own rules, and tells you when you drift.</p>
      {err && <p className="err" role="alert">{err}</p>}

      <Numbers p={p} rating={learn?.rating} linked={d.addresses.length} />

      <div className="cols">
        <div>
          <Flags flags={d.flags} linked={d.addresses.length} onSeen={load} />
          <Habits p={p} habits={learn?.habits} />
        </div>
        <div>
          <RulesCard rules={d.rules} defaults={defaults} onSaved={load} onError={setErr} />
          <Accounts rows={d.addresses} onChange={load} onError={setErr} />
          <Teach on={d.teach} />
          <YourData data={learn?.data} onDeleted={load} onError={setErr} />
        </div>
      </div>
    </div>
  );
}

function Numbers({ p, rating, linked }: { p: any; rating: any; linked: number }) {
  if (linked === 0) {
    return (
      <div className="card"><div className="empty">
        <div style={{ fontWeight: 600, color: "var(--text)" }}>No trading account linked yet</div>
        <div className="small" style={{ marginTop: 4 }}>Link your Hyperliquid address under Trading accounts. tome only reads it; it cannot trade or move funds.</div>
      </div></div>
    );
  }
  if (!p || p.trips === 0) {
    return <div className="card"><div className="empty"><div style={{ fontWeight: 600, color: "var(--text)" }}>No closed trades yet</div><div className="small" style={{ marginTop: 4 }}>{p ? `Nothing closed in the last ${p.days} days on your linked accounts.` : "Your numbers show here once your account has synced."}</div></div></div>;
  }
  return (
    <div className="card">
      <div className="card-h"><span className="card-t">Your numbers</span><span className="faint small grow">Closed trades, last {p.days} days</span></div>
      <div className="stats">
        <div><b className="num">{p.trips}</b><span>Trades, {p.wins} won</span></div>
        <div><b className="num">{p.winRate === null ? "n/a" : `${Math.round(p.winRate * 100)}%`}</b><span>Win rate</span></div>
        <div><b className={`num ${p.netPnlUsd >= 0 ? "pos" : "neg"}`}>{usd(p.netPnlUsd)}</b><span>Net of {usd(p.feesUsd)} fees</span></div>
        <div>{rating ? <><b className="num">{rating.rating}</b><span>Track record, {rating.trades} trades</span></> : <><b className="faint" style={{ fontSize: 15, fontWeight: 500, lineHeight: "26px" }}>Not rated</b><span>Prove an account to build a record</span></>}</div>
      </div>
      <dl className="kv" style={{ padding: "12px 16px 14px", borderTop: "1px solid var(--line-soft)" }}>
        <dt>Average win and loss</dt><dd>{p.avgWinUsd === null ? "no wins yet" : usd(p.avgWinUsd)} and {p.avgLossUsd === null ? "no losses yet" : usd(p.avgLossUsd)}{p.payoff !== null && <span className="faint"> (payoff {num(p.payoff)})</span>}</dd>
        <dt>Winners held</dt><dd>{hours(p.avgHoldWinnersH) ?? "no wins yet"}</dd>
        <dt>Losers held</dt><dd>{hours(p.avgHoldLosersH) ?? "no losses yet"}{p.dispositionRatio !== null && <span className="faint"> ({num(p.dispositionRatio)} times as long as winners)</span>}</dd>
        <dt>Added to a losing trade</dt><dd>{p.averagedDownShare === null ? "n/a" : `${Math.round(p.averagedDownShare * 100)}% of trades`}</dd>
      </dl>
    </div>
  );
}

function Flags({ flags, linked, onSeen }: { flags: any[]; linked: number; onSeen: () => void }) {
  const unseen = flags.filter((f) => !f.seen_at).map((f) => f.id);
  const [all, setAll] = useState(false);
  const shown = all ? flags : flags.slice(0, 8);
  const seen = async () => { await api("/api/coach/flags/seen", { body: { ids: unseen } }).catch(() => {}); onSeen(); };
  return (
    <div className="card">
      <div className="card-h">
        <span className="card-t">Flags</span>
        <span className="faint small grow">{flags.length === 0 ? "" : `${shown.length} of the latest ${flags.length}`}</span>
        {unseen.length > 0 && <button className="btn small" onClick={seen}>Mark {unseen.length} as read</button>}
      </div>
      {flags.length === 0 ? (
        <div className="empty small">{linked === 0 ? "Flags show here once an account is linked." : "Nothing flagged. tome checks after every sync."}</div>
      ) : shown.map((f) => (
        <div key={f.id} className={`flag-row${f.seen_at ? "" : " unseen"}`}>
          <div className="row" style={{ flexWrap: "wrap", rowGap: 4 }}>
            <span className={`chip ${f.severity === "high" ? "bad" : f.severity === "warn" ? "warn" : ""}`}>{FLAG_LABEL[f.kind] ?? f.kind}</span>
            {f.coin && <span className="small" style={{ fontWeight: 500 }}>{f.coin}</span>}
            <span className="faint small">{f.rule ? "your rule" : "tome's default"}</span>
            <span className="grow" />
            <span className="faint small num">{when(f.at)}</span>
          </div>
          <div className="flag-line">{f.line}</div>
        </div>
      ))}
      {flags.length > 8 && <div className="actions-row"><button className="btn small" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${flags.length}`}</button></div>}
    </div>
  );
}

function Habits({ p, habits }: { p: any; habits: any }) {
  const mine = p?.flagCosts?.kinds ? Object.entries(p.flagCosts.kinds as Record<string, { trips: number; avgRetPct: number; vsBaselinePct: number }>).sort((a, b) => a[1].vsBaselinePct - b[1].vsBaselinePct) : [];
  return (
    <div className="card">
      <div className="card-h"><span className="card-t">What your habits cost you</span></div>
      {mine.length === 0 ? (
        <div className="empty small">Not enough flagged trades yet. A habit is listed once it shows on at least 5 of your closed trades.</div>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table className="tbl">
            <thead><tr><th>Habit</th><th className="r">Trades</th><th className="r">Average return</th><th className="r">Against your average</th></tr></thead>
            <tbody>{mine.map(([k, v]) => (
              <tr key={k}><td>{FLAG_LABEL[k] ?? k}</td><td className="r">{v.trips}</td><td className={`r ${v.avgRetPct >= 0 ? "pos" : "neg"}`}>{v.avgRetPct > 0 ? "+" : ""}{v.avgRetPct}%</td><td className={`r ${v.vsBaselinePct >= 0 ? "pos" : "neg"}`}>{v.vsBaselinePct > 0 ? "+" : ""}{v.vsBaselinePct} pts</td></tr>
            ))}</tbody>
          </table>
        </div>
      )}
      <div className="card-b small muted" style={{ borderTop: "1px solid var(--line-soft)" }}>
        {mine.length > 0 && <>Your average trade returned {p.flagCosts.baselinePct}% on its size. </>}
        {habits?.active
          ? <>Across traders with a proven record, tome's habit model ({habits.version}, {habits.trainedOn} trades) is live.</>
          : <>Across all traders: {habits?.note ?? "Not enough data yet to say what each habit costs traders."}</>}
      </div>
    </div>
  );
}

function RulesCard({ rules, defaults, onSaved, onError }: { rules: Record<string, any>; defaults: Record<string, number> | null; onSaved: () => void; onError: (e: string | null) => void }) {
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [markets, setMarkets] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    setDraft(Object.fromEntries(RULES.map((r) => [r.key, rules[r.key] === undefined ? "" : String(rules[r.key])])));
    setMarkets((rules.allowedMarkets ?? []).join(", "));
  }, [rules]);
  const dirty = RULES.some((r) => (draft[r.key] ?? "") !== (rules[r.key] === undefined ? "" : String(rules[r.key]))) || markets !== (rules.allowedMarkets ?? []).join(", ");
  const save = async () => {
    setBusy(true); onError(null); setSaved(false);
    try {
      const out: Record<string, unknown> = {};
      for (const r of RULES) { const v = (draft[r.key] ?? "").trim(); if (v !== "") { const n = Number(v); if (!Number.isFinite(n)) throw new Error(`${r.label}: "${v}" is not a number`); out[r.key] = n; } }
      const m = markets.split(",").map((s) => s.trim()).filter(Boolean);
      if (m.length) out.allowedMarkets = m;
      await api("/api/coach/rules", { body: { rules: out } });
      setSaved(true);
      onSaved();
    } catch (e) { onError((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="card">
      <div className="card-h"><span className="card-t">Your rules</span><span className="faint small grow">Blank uses tome's default</span></div>
      <div className="rules">
        {RULES.map((r) => {
          const def = defaults?.[r.key];
          return (
            <label key={r.key} className="rule-row">
              <span className="rule-l"><span>{r.label}</span>{r.help && <span className="faint small">{r.help}</span>}</span>
              <span className="rule-in">
                <input className="input num" inputMode="decimal" value={draft[r.key] ?? ""} aria-label={`${r.label}, in ${r.unit}`}
                  placeholder={def !== undefined ? String(def) : "none"} onChange={(e) => { setSaved(false); setDraft((x) => ({ ...x, [r.key]: e.target.value })); }} />
                <span className="faint small unit">{r.unit}</span>
              </span>
            </label>
          );
        })}
        <label className="rule-row">
          <span className="rule-l"><span>Only these markets</span><span className="faint small">Comma separated, for example BTC, ETH. Blank allows any.</span></span>
          <span className="rule-in wide"><input className="input" value={markets} aria-label="Only these markets" placeholder="any" onChange={(e) => { setSaved(false); setMarkets(e.target.value); }} /></span>
        </label>
      </div>
      <div className="actions-row">
        <button className="btn primary" disabled={!dirty || busy} onClick={save}>{busy ? "Saving" : "Save rules"}</button>
        {saved && !dirty && <span className="small pos">Saved</span>}
        <span className="hint faint small grow">{defaults ? "Grey numbers are tome's defaults; they apply until you set your own." : "Defaults could not be loaded."} You can also tell tome your rules in chat.</span>
      </div>
    </div>
  );
}

function Accounts({ rows, onChange, onError }: { rows: any[]; onChange: () => void; onError: (e: string | null) => void }) {
  const [addr, setAddr] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const ok = /^0x[0-9a-fA-F]{40}$/.test(addr.trim());
  const link = async () => {
    setBusy("link"); onError(null);
    try { await api("/api/coach/addresses", { body: { address: addr.trim(), network: "mainnet" } }); setAddr(""); onChange(); setTimeout(onChange, 6000); }
    catch (e) { onError((e as Error).message); } finally { setBusy(null); }
  };
  const unlink = async (id: string) => { setBusy(id); try { await api(`/api/coach/addresses/${id}/unlink`, { body: {} }); onChange(); } catch (e) { onError((e as Error).message); } finally { setBusy(null); } };
  // proving: the wallet signs a one-time text with that address (personal_sign); nothing moves
  const prove = async (address: string) => {
    setBusy(address); onError(null);
    try {
      const w = eth();
      if (!w) throw new Error("No browser wallet found. Open this page with the tome extension (or another wallet) holding this address.");
      const accounts: string[] = await w.request({ method: "eth_requestAccounts" });
      if (!accounts.map((a) => a.toLowerCase()).includes(address.toLowerCase())) throw new Error(`Your wallet is on ${accounts[0] ? short(accounts[0]) : "another account"}. Switch it to ${short(address)} and try again.`);
      const start = await api("/api/coach/addresses/prove/start", { body: { address } });
      const signature = await w.request({ method: "personal_sign", params: [start.message, address] });
      await api("/api/coach/addresses/prove/finish", { body: { address, signature } });
      onChange();
    } catch (e) { onError((e as Error).message); } finally { setBusy(null); }
  };
  return (
    <div className="card">
      <div className="card-h"><span className="card-t">Trading accounts</span><span className="faint small grow">Read only</span></div>
      {rows.length === 0 ? <div className="empty small">None linked. Paste your Hyperliquid address below.</div> : rows.map((a) => (
        <div key={a.id} className="acct-row">
          <div className="grow" style={{ minWidth: 0 }}>
            <div className="row" style={{ flexWrap: "wrap", rowGap: 4 }}>
              <span className="num" style={{ fontWeight: 500 }} title={a.address}>{short(a.address)}</span>
              <span className="faint small">Hyperliquid {a.network}</span>
              {a.proven ? <span className="chip good">Proven yours</span> : <span className="chip">Not proven</span>}
            </div>
            <div className="faint small">{a.last_error ? <span className="err">Last sync failed: {a.last_error}</span> : a.synced_at ? `Synced ${when(a.synced_at)}` : "First sync running"}</div>
          </div>
          {!a.proven && <button className="btn small" disabled={busy !== null} onClick={() => prove(a.address)}>{busy === a.address ? "Check wallet" : "Prove"}</button>}
          <button className="btn small" disabled={busy !== null} onClick={() => unlink(a.id)}>Unlink</button>
        </div>
      ))}
      <form className="actions-row" onSubmit={(e) => { e.preventDefault(); if (ok) void link(); }}>
        <input className="input grow" style={{ minWidth: 0 }} value={addr} onChange={(e) => setAddr(e.target.value)} placeholder="0x address" aria-label="Hyperliquid address" />
        <button className="btn" disabled={!ok || busy !== null}>{busy === "link" ? "Linking" : "Link"}</button>
        <span className="hint faint small" style={{ flexBasis: "100%" }}>Any address gets coaching. Only accounts you prove (one signature, nothing moves) build your track record.</span>
      </form>
    </div>
  );
}

// the switch moved to the Data page: one consent, with the terms it was given under (docs/DATA.md D1)
function Teach({ on }: { on: boolean }) {
  return (
    <div className="card">
      <div className="setting" style={{ alignItems: "center" }}>
        <div className="grow">
          <div style={{ fontWeight: 600, display: "flex", alignItems: "center", gap: 8 }}>Teach tome with my trading {on ? <span className="chip good">On</span> : <span className="chip">Off</span>}</div>
          <div className="muted small">Off: your trades only shape your own coaching. On: trades on accounts you proved also help tome's shared models, counted by your track record, and each closed trade gets a public receipt that holds a fingerprint only. You turn it on or off on the Data page, where the terms are.</div>
        </div>
        <a className="btn small" href="/data" style={{ textDecoration: "none" }}>Open Data</a>
      </div>
    </div>
  );
}

function YourData({ data, onDeleted, onError }: { data: any; onDeleted: () => void; onError: (e: string | null) => void }) {
  const rows: [string, string][] = [
    ["roundTrips", "Trades rebuilt from your fills"], ["flags", "Flags"], ["scoredTrades", "Trades scored against the market"], ["ideaLinks", "Trades linked to ideas"],
    ["fingerprints", "Trade fingerprints"], ["fingerprintsOnChain", "Fingerprints timestamped on devnet"], ["pageEvents", "Page events from the extension"], ["watchSessions", "Watch sessions"], ["researchRuns", "Research runs"],
  ];
  const del = async () => { onError(null); try { await api("/api/coach/delete", { body: {} }); onDeleted(); } catch (e) { onError((e as Error).message); } };
  return (
    <div className="card">
      <div className="card-h"><span className="card-t">What tome keeps</span></div>
      {data ? (
        <dl className="kv" style={{ padding: "12px 16px" }}>
          {rows.map(([k, label]) => <div key={k} style={{ display: "contents" }}><dt>{label}</dt><dd>{data[k]}</dd></div>)}
        </dl>
      ) : <div className="empty small">Counts could not be loaded.</div>}
      <div className="actions-row">
        <HoldButton onHold={del}>Hold to delete everything</HoldButton>
        <span className="hint faint small grow">Removes your rules, linked accounts, trades, flags and events from tome. Fills on Hyperliquid are public and stay there.</span>
      </div>
    </div>
  );
}
