// The public rewards leaderboard (migration 0038).
//   GET /api/incentives/leaderboard?week=current|all   no sign-in, per IP (limits.leaderboard_per_min)
//
// Points are the incentives program's own: counted receipts, each weighted by incentives.weights.<kind>, in this
// week's window (incentives.week_starts) or over all time. A receipt whose consent was withdrawn is not counted.
// Payout is the real sum of incentive_payouts for that window. Nothing writes that table yet (no payout code
// exists), so every payout reads 0 because it is 0, not because it is written in.
//
// Each row is rank, username, points, payout, and the X handle only when the person linked X AND switched
// "Show my X on the leaderboard" on. Never a user id, email or wallet address. When the caller is signed in,
// their own row says `you: true`, and `me` carries it even when it falls below incentives.leaderboard_max_rows.
import http from "node:http";
import { q, config } from "@tome/db";
import { allow } from "./ops.ts";
import { clientIp } from "./access-routes.ts";
import { authenticate } from "./auth.ts";
import { counted, weekWindow, weights } from "./incentives-routes.ts";
import { ensureUsername } from "./usernames.ts";

type Json = (res: http.ServerResponse, code: number, body: unknown) => void;

export interface LeaderRow { rank: number; username: string; x: string | null; points: number; payoutUsd: number; you?: true }
export interface Leaderboard {
  scope: "current" | "all";
  week: { start: string; end: string } | null;
  rows: LeaderRow[];
  people: number;
  totalPoints: number;
  paidUsd: number;
  me: LeaderRow | null;
}

export async function leaderboard(scope: "current" | "all", callerId: string | null, now = new Date()): Promise<Leaderboard> {
  const starts = await config<{ weekday: number; hour_utc: number } | null>("incentives.week_starts").catch(() => null);
  const win = weekWindow(starts, now);
  const start = scope === "current" ? win.start : new Date(0);
  const end = scope === "current" ? win.end : new Date(now.getTime() + 1000);
  const [w, rows, maxRows] = await Promise.all([weights(), counted(start, end), config<number>("incentives.leaderboard_max_rows")]);

  const points = new Map<string, number>();
  for (const r of rows) {
    const p = r.n * (w[r.kind] ?? 0);
    if (p > 0) points.set(r.user_id, (points.get(r.user_id) ?? 0) + p);
  }
  const ids = [...points.keys()];
  if (ids.length === 0) return { scope, week: scope === "current" ? { start: win.start.toISOString(), end: win.end.toISOString() } : null, rows: [], people: 0, totalPoints: 0, paidUsd: 0, me: null };

  const users = await q<{ id: string; username: string | null; x_username: string | null; x_public: boolean }>(
    "select id, username, x_username, x_public from users where id = any($1::uuid[])", [ids]);
  const paid = await q<{ user_id: string; usd: string }>(
    `select user_id, coalesce(sum(amount_usd), 0)::text as usd from incentive_payouts
      where user_id = any($1::uuid[]) and week_start >= $2 and week_start < $3 group by user_id`, [ids, start, end]);
  const paidBy = new Map(paid.map((p) => [p.user_id, Number(p.usd)]));
  const byId = new Map(users.map((u) => [u.id, u]));
  for (const u of users) if (!u.username) u.username = await ensureUsername(u.id);

  const list = ids
    .map((id) => ({ id, u: byId.get(id), points: points.get(id)! }))
    .filter((r) => r.u?.username)
    .sort((a, b) => b.points - a.points || a.u!.username!.localeCompare(b.u!.username!));

  let rank = 0, prev = Number.NaN;
  const ranked = list.map((r, i) => {
    if (r.points !== prev) { rank = i + 1; prev = r.points; }
    const row: LeaderRow = {
      rank, username: r.u!.username!, x: r.u!.x_public && r.u!.x_username ? r.u!.x_username : null,
      points: r.points, payoutUsd: paidBy.get(r.id) ?? 0,
    };
    if (callerId && r.id === callerId) row.you = true;
    return row;
  });
  const cap = Math.max(1, Number(maxRows) || 1);
  return {
    scope,
    week: scope === "current" ? { start: win.start.toISOString(), end: win.end.toISOString() } : null,
    rows: ranked.slice(0, cap),
    people: ranked.length,
    totalPoints: ranked.reduce((s, r) => s + r.points, 0),
    paidUsd: ranked.reduce((s, r) => s + r.payoutUsd, 0),
    me: ranked.find((r) => r.you) ?? null,
  };
}

/** Returns true when it answered. */
export async function leaderboardPublic(req: http.IncomingMessage, res: http.ServerResponse, url: URL, json: Json): Promise<boolean> {
  if (req.method !== "GET" || url.pathname !== "/api/incentives/leaderboard") return false;
  if (!allow(clientIp(req), "leaderboard", Number(await config("limits.leaderboard_per_min")))) {
    res.setHeader("retry-after", "10");
    json(res, 429, { error: "Too many requests. Wait a few seconds." });
    return true;
  }
  const scope = url.searchParams.get("week") === "all" ? "all" : "current";
  // signing in is optional here: it only marks the caller's own row
  const caller = req.headers.authorization || req.headers["x-tome-user"] ? await authenticate(req).catch(() => null) : null;
  json(res, 200, await leaderboard(scope, caller?.userId ?? null));
  return true;
}
