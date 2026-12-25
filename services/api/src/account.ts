// What tome knows about the user's money, read fresh: the practice USDC balance, open positions (practice
// and live) at live marks, trades waiting for an answer, the trading keys that are switched on, and whether
// a live trade is possible at all. The chat gets it twice: a short text block per turn (after the cached
// prompt prefix, so caching still works) and the my_account tool, which returns the same data and an
// `account` card. Every figure comes from the database or a venue mark; nothing here is estimated.
import { one, q } from "@tome/db";
import { cashOf, defaultModes, listTrades, markFor, pnlUsd } from "@tome/executor";

export interface AccountPosition {
  id: string;
  mode: "practice" | "live";
  venue: string;
  network: string | null;
  market: string;
  side: string;
  /** the money put in: margin for a perp, the spend for spot and prediction shares; null when unknown */
  sizeUsd: number | null;
  /** size times the mark (or the entry when no mark could be read) */
  valueUsd: number | null;
  entryPx: number;
  markPx: number | null;
  /** unrealised P&L at the mark; null when no mark could be read */
  pnlUsd: number | null;
}

export interface AccountSnapshot {
  name: string | null;
  practice: { cashUsd: number; inPositionsUsd: number | null; equityUsd: number | null; open: number; unpriced: number };
  positions: AccountPosition[];
  waiting: { id: string; summary: string; mode: string; kind: string; status: string; expiresAt: string; awaitingSignature: boolean }[];
  keys: { network: string; kind: string; label: string; address: string }[];
  /** live trading needs at least one registered key that is switched on */
  live: { possible: boolean; networks: string[] };
  /** the money a new trade uses when the user does not say, per venue at its default network (live by default, owner 2026-12-25) */
  defaults: { venue: string; name: string; mode: "practice" | "live"; reason: string | null }[];
  at: string;
}

const MARK_TIMEOUT_MS = 3000;
const num = (v: unknown) => (v === null || v === undefined ? null : Number.isFinite(Number(v)) ? Number(v) : null);

/** A venue mark, or null when it cannot be read in time. */
async function markOrNull(p: { venue: string; market: string; size: string | number; network?: string | null }): Promise<number | null> {
  try {
    const v = await Promise.race([markFor(p), new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), MARK_TIMEOUT_MS))]);
    return Number.isFinite(v) ? v : null;
  } catch { return null; }
}

export async function accountSnapshot(userId: string): Promise<AccountSnapshot> {
  const [user, cashUsd, rows, waiting, keys, modes] = await Promise.all([
    one<{ display_name: string | null; username: string | null }>("select display_name, username from users where id = $1", [userId]),
    cashOf(userId),
    q<any>(
      `select p.id, p.mode, p.venue, coalesce(p.network, a.network) as network, p.market, p.side, p.size, p.entry_px, p.cost_usd, p.margin_usd
         from positions p join accounts a on a.id = p.account_id
        where a.user_id = $1 and p.closed_at is null order by p.opened_at desc, p.id`,
      [userId],
    ),
    listTrades(userId, { status: "waiting", limit: 10 }),
    q<any>("select kind, label, network, address from trade_keys where user_id = $1 and removed_at is null and enabled order by created_at", [userId]),
    defaultModes(userId),
  ]);
  const positions: AccountPosition[] = await Promise.all(rows.map(async (p): Promise<AccountPosition> => {
    const size = Number(p.size), entry = Number(p.entry_px);
    const mark = await markOrNull(p);
    return {
      id: p.id, mode: p.mode, venue: p.venue, network: p.network ?? null, market: p.market, side: p.side,
      sizeUsd: num(p.cost_usd) ?? num(p.margin_usd), valueUsd: size * (mark ?? entry), entryPx: entry, markPx: mark,
      pnlUsd: mark === null ? null : pnlUsd(p.side, entry, mark, size),
    };
  }));
  // the practice figures exactly as GET /api/practice/balance has them: positions opened before the ledger
  // (cost_usd null) were never paid for and are left out
  const paid = rows.filter((r) => r.mode === "practice" && r.cost_usd !== null);
  let held = 0, unpriced = 0;
  for (const r of paid) {
    const p = positions.find((x) => x.id === r.id)!;
    if (p.pnlUsd === null) unpriced++;
    else held += Math.max(0, Number(r.cost_usd) + p.pnlUsd);
  }
  const inPositionsUsd = unpriced ? null : held;
  const networks = [...new Set(keys.map((k) => String(k.network)))];
  return {
    name: user?.display_name ?? null,
    practice: { cashUsd, inPositionsUsd, equityUsd: inPositionsUsd === null ? null : cashUsd + inPositionsUsd, open: paid.length, unpriced },
    positions,
    waiting: waiting.map((t) => ({ id: t.id, summary: t.summary, mode: String((t.order as any)?.mode ?? ""), kind: t.kind, status: t.status, expiresAt: new Date(t.expiresAt).toISOString(), awaitingSignature: t.awaitingSignature })),
    keys: keys.map((k) => ({ network: k.network, kind: k.kind, label: k.label, address: k.address })),
    live: { possible: keys.length > 0, networks },
    defaults: Object.values(modes.venues).map((c) => ({ venue: c.venue, name: c.name, mode: c.mode, reason: c.reason })),
    at: new Date().toISOString(),
  };
}

const money = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const signed = (n: number) => `${n < 0 ? "-" : "+"}${money(Math.abs(n))}`;
const MAX_LINES = 8;

/** The snapshot as a few short lines for the system prompt. Compact: it is sent on every step of a turn. */
export function accountSummaryText(s: AccountSnapshot): string {
  const p = s.practice;
  const lines = ["The user's account at the start of this turn (call my_account for fresh numbers):"];
  if (s.name) lines.push(`- Name: ${s.name}`);
  lines.push(`- Practice USDC: cash ${money(p.cashUsd)}${p.inPositionsUsd !== null ? `, in positions ${money(p.inPositionsUsd)}` : ""}${p.equityUsd !== null ? `, equity ${money(p.equityUsd)}` : p.unpriced ? ` (${p.unpriced} position${p.unpriced === 1 ? "" : "s"} could not be priced)` : ""}`);
  if (s.positions.length === 0) lines.push("- Open positions: none");
  else {
    lines.push(`- Open positions (${s.positions.length}):`);
    for (const x of s.positions.slice(0, MAX_LINES)) {
      const parts = [`${x.market} ${x.side}`, x.mode];
      if (x.sizeUsd !== null) parts.push(`size ${money(x.sizeUsd)}`);
      parts.push(x.pnlUsd !== null ? `P&L ${signed(x.pnlUsd)}` : "no price now");
      lines.push(`  - ${parts.join(", ")}`);
    }
    if (s.positions.length > MAX_LINES) lines.push(`  - and ${s.positions.length - MAX_LINES} more`);
  }
  if (s.waiting.length === 0) lines.push("- Waiting for the user's answer: nothing");
  else {
    lines.push(`- Waiting for the user's answer (${s.waiting.length}):`);
    for (const w of s.waiting.slice(0, MAX_LINES)) lines.push(`  - ${w.summary} (${w.mode}${w.awaitingSignature ? ", needs a signature" : ""})`);
  }
  lines.push(s.live.possible
    ? `- Trading keys switched on: ${s.keys.map((k) => `${k.network} (${k.label})`).join(", ")}. Live is possible on those networks.`
    : "- Trading keys switched on: none, so live trading is not possible; practice works.");
  if (s.defaults?.length) {
    const live = s.defaults.filter((d) => d.mode === "live").map((d) => d.name);
    const practice = s.defaults.filter((d) => d.mode === "practice").map((d) => d.name);
    lines.push(`- A trade with no mode set is ${[live.length ? `live on ${live.join(", ")}` : "", practice.length ? `practice on ${practice.join(", ")} (no wallet switched on there, or live is off)` : ""].filter(Boolean).join("; ")}.`);
  }
  return lines.join("\n");
}

/** The per-turn block for the chat prompt; null when it could not be read (the turn goes on without it). */
export async function accountSummary(userId: string): Promise<string | null> {
  try { return accountSummaryText(await accountSnapshot(userId)); } catch (e) {
    console.error(`[account] summary for ${userId}: ${(e as Error).message}`);
    return null;
  }
}
