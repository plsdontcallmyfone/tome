"use client";
// Shared bits of the Agents pages: status chip, money formatting, and the create / edit form.
import { useState } from "react";
import { api } from "@/lib/api";

// the server checks the agent with a schema; its messages read like "brief: String must contain at least 10 character(s)"
const FIELD: Record<string, string> = { name: "The name", brief: "The brief", markets: "Markets", budgetUsd: "The budget", maxLeverage: "Max leverage" };
function friendly(m: string): string {
  const x = m.match(/^(\w+)(?:\.\w+)*: (.+)$/);
  if (!x) return m;
  const field = FIELD[x[1]!] ?? x[1]!;
  const min = x[2]!.match(/at least (\d+) character/); if (min) return `${field} needs at least ${min[1]} characters.`;
  const max = x[2]!.match(/at most (\d+) character/); if (max) return `${field} can be at most ${max[1]} characters.`;
  return `${field}: ${x[2]!.replace(/^String /, "")}`;
}

export function AgentStatus({ status, mode }: { status: string; mode: string }) {
  if (status === "running") return <span className="chip good">Running, {mode}</span>;
  if (status === "halted") return <span className="chip bad">Halted</span>;
  return <span className="chip">Stopped</span>;
}

export const signedUsd = (n: number) => `${n > 0 ? "+" : n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const pnlClass = (n: number) => (n > 0 ? "pos" : n < 0 ? "neg" : "");

const numOrUndef = (s: string) => (s.trim() === "" ? undefined : Number(s));

/** Create a new agent, or edit a stopped one (pass `agent`). Empty risk fields take tome's defaults, shown as placeholders. */
export function AgentForm({ agent, defaults, onSaved, onCancel }: { agent?: any; defaults: any; onSaved: (id: string) => void; onCancel?: () => void }) {
  const [name, setName] = useState(agent?.name ?? "");
  const [brief, setBrief] = useState(agent?.brief ?? "");
  const [markets, setMarkets] = useState((agent?.markets ?? []).join(", "));
  const [venue, setVenue] = useState<"hyperliquid" | "solana">(agent?.venue ?? "hyperliquid");
  const [mode, setMode] = useState<"alerts" | "live">(agent?.mode === "live" ? "live" : "alerts");
  const [budget, setBudget] = useState(agent ? String(agent.budgetUsd) : "");
  const [lev, setLev] = useState(agent ? String(agent.maxLeverage) : "3");
  const [perTrade, setPerTrade] = useState(agent ? String(agent.risk.perTradePct) : "");
  const [daily, setDaily] = useState(agent ? String(agent.risk.dailyLossPct) : "");
  const [dd, setDd] = useState(agent ? String(agent.risk.maxDrawdownPct) : "");
  const [mins, setMins] = useState(agent ? String(Math.round(agent.tickSecs / 60)) : "");
  const [pool, setPool] = useState<boolean>(agent?.useIdeaPool ?? true);
  const [royalty, setRoyalty] = useState(agent ? String(agent.royaltyBps / 100) : "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (brief.trim().length < 10) { setErr("Say a little more in the brief: what it trades, when it should act and how careful to be."); return; }
    setBusy(true); setErr(null);
    try {
      const m = numOrUndef(mins), r = numOrUndef(royalty);
      const body = {
        name: name.trim(), brief: brief.trim(), markets: markets.split(",").map((x: string) => x.trim()).filter(Boolean), venue, mode,
        budgetUsd: Number(budget), maxLeverage: venue === "solana" ? 1 : Number(lev),
        risk: { perTradePct: numOrUndef(perTrade), dailyLossPct: numOrUndef(daily), maxDrawdownPct: numOrUndef(dd) },
        tickSecs: m === undefined ? undefined : Math.round(m * 60), useIdeaPool: pool, royaltyBps: r === undefined ? undefined : Math.round(r * 100),
      };
      const out = await api<{ id: string }>(agent ? `/api/agents/${agent.id}` : "/api/agents", { body });
      onSaved(out.id);
    } catch (e2) { setErr(friendly((e2 as Error).message)); } finally { setBusy(false); }
  };
  const d = defaults;
  return (
    <form className="card" onSubmit={save}>
      <div className="card-h"><span className="card-t">{agent ? "Edit agent" : "New agent"}</span><span className="faint small grow">It trades only your money, inside these limits.</span></div>
      <div className="card-b form-grid">
        <label className="field"><span>Name</span><input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required /></label>
        <label className="field"><span>Markets</span><input className="input" value={markets} onChange={(e) => setMarkets(e.target.value)} placeholder={venue === "solana" ? "token addresses, comma separated" : "ETH, SOL, NVDA"} required /></label>
        <label className="field"><span>Budget, USD</span><input className="input" inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value)} required /></label>
        <label className="field wide"><span>Brief: what it should do, in your own words <em className="hint">a sentence or two: what it trades, when it acts, how careful to be</em></span>
          <textarea className="input" value={brief} onChange={(e) => setBrief(e.target.value)} minLength={10} maxLength={2000} required placeholder="For example: trade ETH and SOL with the trend on the 4 hour chart, only when funding is not against me. Small sizes. Skip days with FOMC or CPI." />
        </label>
        <div className="field"><span>Venue</span>
          <div className="seg" role="group" aria-label="Venue">
            <button type="button" aria-pressed={venue === "hyperliquid"} onClick={() => setVenue("hyperliquid")}>Hyperliquid</button>
            <button type="button" aria-pressed={venue === "solana"} onClick={() => setVenue("solana")}>Solana</button>
          </div>
        </div>
        <div className="field"><span>Money</span>
          <div className="seg" role="group" aria-label="Mode">
            <button type="button" aria-pressed={mode === "alerts"} onClick={() => setMode("alerts")}>Alerts only</button>
            <button type="button" aria-pressed={mode === "live"} onClick={() => setMode("live")}>Live</button>
          </div>
          <span className="hint">{mode === "alerts" ? "Tells you what it would trade. Never trades." : "Real money from your own wallet. Asks you before every trade."}</span>
        </div>
        <label className="field"><span>Max leverage</span><input className="input" inputMode="decimal" value={venue === "solana" ? "1" : lev} disabled={venue === "solana"} onChange={(e) => setLev(e.target.value)} /></label>
        <label className="field"><span>Risk per trade, % of budget</span><input className="input" inputMode="decimal" value={perTrade} onChange={(e) => setPerTrade(e.target.value)} placeholder={`${d.risk.perTradePct} (default)`} /></label>
        <label className="field"><span>Daily loss that halts it, %</span><input className="input" inputMode="decimal" value={daily} onChange={(e) => setDaily(e.target.value)} placeholder={`${d.risk.dailyLossPct} (default)`} /></label>
        <label className="field"><span>Drawdown that halts it, %</span><input className="input" inputMode="decimal" value={dd} onChange={(e) => setDd(e.target.value)} placeholder={`${d.risk.maxDrawdownPct} (default)`} /></label>
        <label className="field"><span>Thinks every, minutes</span><input className="input" inputMode="decimal" value={mins} onChange={(e) => setMins(e.target.value)} placeholder={`${Math.round(d.defaultTickSecs / 60)} (default, at least ${Math.round(d.minTickSecs / 60)})`} /></label>
        <label className="field"><span>Share of profit paid to ideas it used, %</span><input className="input" inputMode="decimal" value={royalty} onChange={(e) => setRoyalty(e.target.value)} placeholder={`${d.defaultRoyaltyBps / 100} (default, at most ${d.maxRoyaltyBps / 100})`} /></label>
        <div className="field"><span>Use ideas from tome users</span>
          <div className="row"><button type="button" className="switch" role="switch" aria-checked={pool} aria-label="Use ideas from tome users" onClick={() => setPool(!pool)} /><span className="hint">{pool ? "It can read public ideas and cite them." : "It decides from the market and your brief only."}</span></div>
        </div>
      </div>
      <div className="actions-row">
        <button className="btn primary" disabled={busy}>{busy ? "Saving" : agent ? "Save" : "Create agent"}</button>
        {onCancel && <button type="button" className="btn" onClick={onCancel}>Cancel</button>}
        {err && <span className="err">{err}</span>}
      </div>
    </form>
  );
}
