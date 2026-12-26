// What tome knows about the user's money, read fresh. Every trade is live (owner 2026-12-26): the balance is
// what sits on the user's own addresses (Hyperliquid, Solana, the EVM chains), read from the venues, plus open
// positions at live marks, trades waiting for an answer, the trading keys that are switched on, and per venue
// whether a live trade can be asked for. The chat gets it twice: a short text block per turn (after the cached
// prompt prefix, so caching still works) and the my_account tool, which returns the same data and an `account`
// card. Every figure comes from the database or a venue; nothing here is estimated.
import { one, q } from "@tome/db";
import { listTrades, liveBalances, markFor, pnlUsd, readyVenues, spendableOf, totalOf, type LiveBalance, type Spendable } from "@tome/executor";

export interface AccountPosition {
  id: string;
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
  /** every wallet added up; null when any wallet could not be read or priced, or there is none */
  cashUsd: number | null;
  balances: LiveBalance[];
  /** what a new trade can spend per venue and network (Hyperliquid withdrawable, Solana USDC, EVM USDC) */
  spendable: Spendable[];
  positions: AccountPosition[];
  waiting: { id: string; summary: string; kind: string; status: string; expiresAt: string; awaitingSignature: boolean }[];
  keys: { network: string; kind: string; label: string; address: string }[];
  /** live trading needs at least one registered key that is switched on */
  live: { possible: boolean; networks: string[] };
  /** per venue at its default network: can a live trade be asked for right now, and if not, why */
  ready: { venue: string; name: string; ready: boolean; reason: string | null }[];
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

export async function accountSnapshot(userId: string, o: { fresh?: boolean } = {}): Promise<AccountSnapshot> {
  const [user, balances, rows, waiting, keys, venues] = await Promise.all([
    one<{ display_name: string | null; username: string | null }>("select display_name, username from users where id = $1", [userId]),
    liveBalances(userId, { fresh: o.fresh }).catch(() => [] as LiveBalance[]),
    q<any>(
      `select p.id, p.venue, coalesce(p.network, a.network) as network, p.market, p.side, p.size, p.entry_px, p.cost_usd, p.margin_usd
         from positions p join accounts a on a.id = p.account_id
        where a.user_id = $1 and p.closed_at is null and p.mode = 'live' order by p.opened_at desc, p.id`,
      [userId],
    ),
    listTrades(userId, { status: "waiting", limit: 10 }),
    q<any>("select kind, label, network, address from trade_keys where user_id = $1 and removed_at is null and enabled order by created_at", [userId]),
    readyVenues(userId),
  ]);
  const positions: AccountPosition[] = await Promise.all(rows.map(async (p): Promise<AccountPosition> => {
    const size = Number(p.size), entry = Number(p.entry_px);
    const mark = await markOrNull(p);
    return {
      id: p.id, venue: p.venue, network: p.network ?? null, market: p.market, side: p.side,
      sizeUsd: num(p.cost_usd) ?? num(p.margin_usd), valueUsd: size * (mark ?? entry), entryPx: entry, markPx: mark,
      pnlUsd: mark === null ? null : pnlUsd(p.side, entry, mark, size),
    };
  }));
  const networks = [...new Set(keys.map((k) => String(k.network)))];
  return {
    name: user?.display_name ?? null,
    cashUsd: totalOf(balances),
    balances,
    spendable: spendableOf(balances),
    positions,
    waiting: waiting.map((t) => ({ id: t.id, summary: t.summary, kind: t.kind, status: t.status, expiresAt: new Date(t.expiresAt).toISOString(), awaitingSignature: t.awaitingSignature })),
    keys: keys.map((k) => ({ network: k.network, kind: k.kind, label: k.label, address: k.address })),
    live: { possible: keys.length > 0, networks },
    ready: Object.values(venues).map((c) => ({ venue: c.venue, name: c.name, ready: c.ready, reason: c.reason })),
    at: new Date().toISOString(),
  };
}

const money = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const signed = (n: number) => `${n < 0 ? "-" : "+"}${money(Math.abs(n))}`;
const MAX_LINES = 8;

/** The snapshot as a few short lines for the system prompt. Compact: it is sent on every step of a turn. */
export function accountSummaryText(s: AccountSnapshot): string {
  const lines = ["The user's account at the start of this turn (call my_account for fresh numbers). Every trade is live, real money:"];
  if (s.name) lines.push(`- Name: ${s.name}`);
  if (s.balances.length === 0) lines.push("- Balance: no wallet switched on, so there is no balance to read yet");
  else {
    lines.push(`- Balance: ${s.cashUsd !== null ? money(s.cashUsd) : "not all wallets could be read right now"}`);
    const spend = s.spendable.map((x) => `${x.name} ${x.usd !== null ? money(x.usd) : "unknown"}`);
    if (spend.length) lines.push(`- Can spend on a new trade: ${spend.join(", ")}`);
  }
  if (s.positions.length === 0) lines.push("- Open positions: none");
  else {
    lines.push(`- Open positions (${s.positions.length}):`);
    for (const x of s.positions.slice(0, MAX_LINES)) {
      const parts = [`${x.market} ${x.side}`];
      if (x.sizeUsd !== null) parts.push(`size ${money(x.sizeUsd)}`);
      parts.push(x.pnlUsd !== null ? `P&L ${signed(x.pnlUsd)}` : "no price now");
      lines.push(`  - ${parts.join(", ")}`);
    }
    if (s.positions.length > MAX_LINES) lines.push(`  - and ${s.positions.length - MAX_LINES} more`);
  }
  if (s.waiting.length === 0) lines.push("- Waiting for the user's answer: nothing");
  else {
    lines.push(`- Waiting for the user's answer (${s.waiting.length}):`);
    for (const w of s.waiting.slice(0, MAX_LINES)) lines.push(`  - ${w.summary}${w.awaitingSignature ? " (needs a signature)" : ""}`);
  }
  lines.push(s.live.possible
    ? `- Trading keys switched on: ${s.keys.map((k) => `${k.network} (${k.label})`).join(", ")}.`
    : "- Trading keys switched on: none, so no trade can be asked for until the user turns one on in Keys.");
  const notReady = (s.ready ?? []).filter((r) => !r.ready);
  if (notReady.length) lines.push(`- Not ready for a trade: ${notReady.map((r) => `${r.name} (${r.reason})`).join("; ")}`);
  return lines.join("\n");
}

/** The per-turn block for the chat prompt; null when it could not be read (the turn goes on without it). */
export async function accountSummary(userId: string): Promise<string | null> {
  try { return accountSummaryText(await accountSnapshot(userId)); } catch (e) {
    console.error(`[account] summary for ${userId}: ${(e as Error).message}`);
    return null;
  }
}
