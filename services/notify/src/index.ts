// Notifications. The engine, the coach and the limits code all report through one function,
// `notify(userId, event)`. makeNotifier wraps the live push (the /api/events stream) so that every event
// worth keeping is also stored (the in-app list) and sent to Telegram when the user linked it.
// Evaluations (one per strategy tick) and trade_update (a request changed state) are pushed live but never stored.
import { q, one } from "@tome/db";
import { telegramSend } from "./telegram.ts";

export * from "./telegram.ts";

export type Notify = (userId: string, event: Record<string, unknown>) => void;

export const KINDS = ["trade", "alert", "exit", "rejected", "limit", "kill", "coach", "error"] as const;
export type Kind = (typeof KINDS)[number];
export interface Notice { kind: Kind; title: string; body: string }
export interface Stored extends Notice { id: string; data: Record<string, unknown>; created_at: string; read_at: string | null }

const text = (v: unknown) => (typeof v === "string" ? v : v === undefined || v === null ? "" : JSON.stringify(v));

/** What an event means to the user, or null when it is not worth keeping (ticks, unknown events). */
export function describe(e: Record<string, unknown>): Notice | null {
  const detail = text(e.detail);
  const named = typeof e.name === "string" && e.name ? `${e.name}: ` : "";
  switch (e.type) {
    case "action":
      if (e.status === "alert") return { kind: "alert", title: "Alert", body: detail };
      if (e.status === "practice") return { kind: "trade", title: "Practice trade", body: detail };
      if (e.status === "filled") return { kind: "trade", title: "Trade filled", body: detail };
      return { kind: "rejected", title: "Trade not placed", body: detail };
    case "trade_request":
      // tome asks before every trade; the request reaches the bell and Telegram like any other notice
      return { kind: "trade", title: e.kind === "close" ? "Approve this close?" : e.mode === "practice" ? "Approve this practice trade?" : "Approve this trade?", body: `${named}${detail}` };
    case "trade_expired":
      return { kind: "rejected", title: "Trade request expired", body: `${named}${detail}` };
    case "exit":
      return { kind: "exit", title: e.reason === "stop" ? "Stop hit" : e.reason === "target" ? "Target hit" : e.reason === "liquidation" ? "Practice position liquidated" : "Position closed", body: detail };
    case "limit":
      return { kind: "limit", title: e.breach === "practice_cash" ? "Not enough practice USDC" : e.scope === "account" ? "Account limit reached" : "Strategy limit reached", body: `${named}${detail}` };
    case "kill":
      return { kind: "kill", title: "Everything stopped", body: detail };
    case "coach": {
      const f = (e.flag ?? {}) as Record<string, unknown>;
      const line = text(f.line);
      return line ? { kind: "coach", title: f.coin ? `Coach: ${text(f.coin)}` : "Coach", body: line } : null;
    }
    case "error":
      return { kind: "error", title: "Something went wrong", body: detail };
    case "ops_alert":
      // sent to admins only (chat-errors.ts in the API): something on tome's side needs the operator
      return { kind: "error", title: typeof e.title === "string" && e.title ? e.title : "tome needs attention", body: detail };
    default:
      return null;
  }
}

/** Store a notice, push it live and send it to Telegram. */
export async function notifyUser(userId: string, n: Notice, data: Record<string, unknown> = {}, push?: Notify): Promise<Stored> {
  const row = (await one<Stored>(
    "insert into notifications (user_id, kind, title, body, data) values ($1,$2,$3,$4,$5) returning id, kind, title, body, data, created_at, read_at",
    [userId, n.kind, n.title.slice(0, 200), n.body.slice(0, 4000), JSON.stringify(data)],
  ))!;
  push?.(userId, { type: "notification", notification: { id: row.id, kind: row.kind, title: row.title, body: row.body, created_at: row.created_at } });
  await telegramSend(userId, n).catch(() => ({ sent: false }));
  return row;
}

const pending = new Set<Promise<unknown>>();
/** Wait for every notice still being stored or sent (tests, shutdown). */
export async function flushNotifications(): Promise<void> { await Promise.allSettled([...pending]); }

/**
 * The notify function services should be given. `push` is the live fan-out (the events stream). Each
 * event is pushed as before; events that describe() keeps are also stored and delivered.
 */
export function makeNotifier(push: Notify, log: (s: string) => void = (s) => console.error(`[notify] ${s}`)): Notify {
  return (userId, event) => {
    push(userId, event);
    const n = describe(event);
    if (!n) return;
    const p = notifyUser(userId, n, event, push).catch((e) => log((e as Error).message));
    pending.add(p);
    void p.finally(() => pending.delete(p));
  };
}

export async function listNotifications(userId: string, o: { before?: string; limit?: number; unread?: boolean } = {}): Promise<{ rows: Stored[]; unread: number; next: string | null }> {
  const limit = Math.min(Math.max(o.limit ?? 30, 1), 100);
  const rows = await q<Stored>(
    `select id, kind, title, body, data, created_at, read_at from notifications
      where user_id = $1 and ($2::bigint is null or id < $2) and (not $3 or read_at is null) order by id desc limit $4`,
    [userId, o.before ?? null, o.unread ?? false, limit + 1],
  );
  const more = rows.length > limit;
  const page = more ? rows.slice(0, limit) : rows;
  const unread = (await one<{ n: number }>("select count(*)::int as n from notifications where user_id = $1 and read_at is null", [userId]))!.n;
  return { rows: page, unread, next: more ? String(page[page.length - 1]!.id) : null };
}

/** Mark notices read: the given ids, or all of them. Returns how many are still unread. */
export async function markRead(userId: string, ids?: string[]): Promise<number> {
  if (ids) await q("update notifications set read_at = now() where user_id = $1 and read_at is null and id = any($2::bigint[])", [userId, ids]);
  else await q("update notifications set read_at = now() where user_id = $1 and read_at is null", [userId]);
  return (await one<{ n: number }>("select count(*)::int as n from notifications where user_id = $1 and read_at is null", [userId]))!.n;
}

/** Kinds the user does not want on Telegram. The in-app list always keeps everything. */
export async function setMuted(userId: string, kinds: string[]): Promise<string[]> {
  const ok = [...new Set(kinds)].filter((k): k is Kind => (KINDS as readonly string[]).includes(k));
  await q(
    `insert into notify_settings (user_id, muted) values ($1,$2)
     on conflict (user_id) do update set muted = $2, updated_at = now()`,
    [userId, JSON.stringify(ok)],
  );
  return ok;
}
