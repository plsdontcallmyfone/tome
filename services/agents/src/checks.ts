// The deterministic checks between the model's decision and the executor. Pure: no I/O. Whatever the
// model says, a trade leaves here only inside the owner's markets, leverage, budget and risk, with a stop.
// Citations that cannot stand (not shown this tick, the owner's own idea, zero weight) are dropped, and
// the trade goes on without them.
import type { AgentCite, AgentDecision, AgentRisk, Venue } from "@tome/core";

export interface Check { check: string; ok: boolean; note: string }

export interface CheckCtx {
  markets: string[];                 // the owner's allowed markets
  venue: Venue;
  budgetUsd: number;
  budgetUsedUsd: number;             // margin at work in open positions
  maxLeverage: number;
  risk: AgentRisk;
  held: string[];                    // markets with an open position
  retrieved: { id: string; yours: boolean }[];   // ideas shown to the model this tick
  minNotionalUsd: number;            // the venue's smallest order
}

export interface Planned {
  kind: "open" | "close";
  market: string;
  side?: "long" | "short";
  marginUsd?: number;
  leverage?: number;
  stopPct?: number;
  targetPct?: number;
}

export interface Checked { ok: boolean; checks: Check[]; planned: Planned | null; cites: AgentCite[] }

const money = (n: number) => `$${n.toFixed(2)}`;
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Citations that may stand: shown this tick, not the owner's own, positive weight; weights scaled to sum at most 1. */
export function checkCites(cites: AgentCite[], retrieved: CheckCtx["retrieved"]): { cites: AgentCite[]; checks: Check[] } {
  const checks: Check[] = [];
  const byId = new Map(retrieved.map((r) => [r.id, r]));
  const kept = new Map<string, number>();
  for (const c of cites) {
    const r = byId.get(c.ideaId);
    if (!r) { checks.push({ check: "citation", ok: false, note: `Dropped a citation of ${c.ideaId}: that idea was not shown to the agent this time.` }); continue; }
    if (r.yours) { checks.push({ check: "citation", ok: false, note: "Dropped a citation of your own idea: an agent cannot pay its owner a royalty." }); continue; }
    if (!(c.w > 0)) { checks.push({ check: "citation", ok: false, note: `Dropped a citation of ${c.ideaId}: it carried no weight.` }); continue; }
    kept.set(c.ideaId, (kept.get(c.ideaId) ?? 0) + c.w);
  }
  let out = [...kept].map(([ideaId, w]) => ({ ideaId, w }));
  const sum = out.reduce((a, c) => a + c.w, 0);
  if (sum > 1) {
    out = out.map((c) => ({ ideaId: c.ideaId, w: +(c.w / sum).toFixed(4) }));
    checks.push({ check: "citation", ok: true, note: `Citation weights added up to ${sum.toFixed(2)}; scaled down to 1.` });
  }
  return { cites: out, checks };
}

export function checkDecision(d: AgentDecision, x: CheckCtx): Checked {
  const checks: Check[] = [];
  const fail = (check: string, note: string): Checked => { checks.push({ check, ok: false, note }); return { ok: false, checks, planned: null, cites: [] }; };
  const pass = (check: string, note: string) => { checks.push({ check, ok: true, note }); };
  if (d.action === "none") return { ok: true, checks, planned: null, cites: [] };

  const market = x.markets.find((m) => d.market !== undefined && same(m, d.market));
  if (!market) return fail("market", `${d.market ?? "No market"} is not one of this agent's markets (${x.markets.join(", ")}).`);
  pass("market", `${market} is one of this agent's markets.`);

  if (d.action === "close") {
    if (!x.held.some((h) => same(h, market))) return fail("holding", `There is no open ${market} position to close.`);
    return { ok: true, checks, planned: { kind: "close", market }, cites: [] };
  }

  // open
  if (x.held.some((h) => same(h, market))) return fail("holding", `Already holding ${market}; one position per market.`);
  const side = x.venue === "solana" ? "long" : d.side;
  if (x.venue === "solana" && d.side === "short") return fail("side", "Solana is spot only: no shorts.");
  if (!side) return fail("side", "The decision did not say long or short.");
  if (d.stopPct === undefined) return fail("stop", "The decision had no stop, and every agent trade needs one.");
  const leverage = x.venue === "solana" ? 1 : d.leverage ?? 1;
  if (leverage > x.maxLeverage) return fail("leverage", `${leverage}x is above this agent's limit of ${x.maxLeverage}x.`);
  pass("leverage", `${leverage}x is within the limit of ${x.maxLeverage}x.`);
  if (!(d.sizePctOfBudget !== undefined && d.sizePctOfBudget > 0)) return fail("size", "The decision had no size.");

  let margin = (x.budgetUsd * d.sizePctOfBudget) / 100;
  const maxRiskUsd = (x.budgetUsd * x.risk.perTradePct) / 100;
  const riskUsd = (margin * d.stopPct) / 100;
  if (riskUsd > maxRiskUsd + 1e-9) {
    const cut = maxRiskUsd / (d.stopPct / 100);
    checks.push({ check: "risk", ok: true, note: `Asked for ${money(margin)} with a ${d.stopPct}% stop, which risks ${money(riskUsd)}. Cut to ${money(cut)} so the loss at the stop stays at ${money(maxRiskUsd)} (${x.risk.perTradePct}% of the budget).` });
    margin = cut;
  } else pass("risk", `Loss at the stop is ${money(riskUsd)}, within ${money(maxRiskUsd)} (${x.risk.perTradePct}% of the budget).`);
  const room = x.budgetUsd - x.budgetUsedUsd;
  if (margin > room + 1e-9) {
    checks.push({ check: "budget", ok: true, note: `Only ${money(Math.max(0, room))} of the ${money(x.budgetUsd)} budget is free; size cut to that.` });
    margin = Math.max(0, room);
  }
  margin = Math.floor(margin * 100) / 100;
  if (margin * leverage < x.minNotionalUsd) return fail("size", `After the limits the order would be ${money(margin * leverage)}, under the smallest order the venue takes (${money(x.minNotionalUsd)}).`);

  const c = checkCites(d.cites ?? [], x.retrieved);
  checks.push(...c.checks);
  return { ok: true, checks, planned: { kind: "open", market, side, marginUsd: margin, leverage, stopPct: d.stopPct, targetPct: d.targetPct }, cites: c.cites };
}

/** Why the agent must halt now, or null. Daily loss and drawdown are percent of the budget. */
export function haltReason(x: { budgetUsd: number; risk: AgentRisk; dayPnlUsd: number; equityUsd: number; peakEquityUsd: number }): string | null {
  const dayLimit = (x.budgetUsd * x.risk.dailyLossPct) / 100;
  if (x.dayPnlUsd <= -dayLimit) return `down ${money(Math.abs(x.dayPnlUsd))} today, at its daily loss limit of ${money(dayLimit)} (${x.risk.dailyLossPct}% of the budget)`;
  if (x.peakEquityUsd > 0) {
    const dd = ((x.peakEquityUsd - x.equityUsd) / x.peakEquityUsd) * 100;
    if (dd >= x.risk.maxDrawdownPct) return `${dd.toFixed(1)}% below its best level (${money(x.peakEquityUsd)}), at its drawdown limit of ${x.risk.maxDrawdownPct}%`;
  }
  return null;
}
