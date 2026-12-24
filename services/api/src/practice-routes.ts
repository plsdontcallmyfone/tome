// The practice USDC balance (migration 0033, services/executor/src/practice-cash.ts): what the user has in cash,
// what is at work in open practice positions at live marks, and the ledger behind it. server.ts spreads the routes in.
import type http from "node:http";
import { config, q } from "@tome/db";
import { cashOf, closePosition, markFor, pnlUsd, practiceLedger, resetPractice } from "@tome/executor";

type Json = (res: http.ServerResponse, code: number, body: unknown) => void;
type Handler = (req: http.IncomingMessage, res: http.ServerResponse, c: { userId: string }, m: RegExpMatchArray) => Promise<void>;
type Notify = (userId: string, ev: any) => void;

export interface PracticeBalance {
  /** practice USDC not in any position */
  cashUsd: number;
  /** what the open practice positions are worth now (cost + unrealised P&L, each never below zero); null when one cannot be priced */
  inPositionsUsd: number | null;
  /** cash + inPositionsUsd; null when a position cannot be priced */
  equityUsd: number | null;
  /** open practice positions, and how many of them have no price right now */
  open: number;
  unpriced: number;
}

/**
 * The practice balance at live marks. A position opened before the ledger existed (cost_usd null) was never
 * paid for, so it is left out of the money figures.
 */
export async function practiceBalance(userId: string): Promise<PracticeBalance> {
  const cashUsd = await cashOf(userId);
  const open = await q<any>(
    `select p.id, p.venue, coalesce(p.network, a.network) as network, p.market, p.side, p.size, p.entry_px, p.cost_usd
       from positions p join accounts a on a.id = p.account_id
      where a.user_id = $1 and p.mode = 'practice' and p.closed_at is null and p.cost_usd is not null`,
    [userId],
  );
  let held = 0, unpriced = 0;
  await Promise.all(open.map(async (p) => {
    try {
      const mark = await markFor(p);
      held += Math.max(0, Number(p.cost_usd) + pnlUsd(p.side, Number(p.entry_px), mark, Number(p.size)));
    } catch { unpriced++; }
  }));
  const inPositionsUsd = unpriced ? null : held;
  return { cashUsd, inPositionsUsd, equityUsd: inPositionsUsd === null ? null : cashUsd + inPositionsUsd, open: open.length, unpriced };
}

/** Close every open practice position with no cash effect and put the balance back to practice.starting_usd. */
export async function resetPracticeAccount(userId: string, reason = "practice reset"): Promise<{ closed: string[]; balanceUsd: number }> {
  return resetPractice(userId, (p) => closePosition(p, reason), "reset");
}

export function practiceRoutes(json: Json, notify: Notify): [string, RegExp, Handler][] {
  return [
    ["GET", /^\/api\/practice\/balance$/, async (_q, res, c) => { json(res, 200, await practiceBalance(c.userId)); }],
    ["POST", /^\/api\/practice\/reset$/, async (_q, res, c) => {
      if ((await config<boolean>("practice.allow_reset").catch(() => false)) !== true) return json(res, 403, { error: "Resetting the practice balance is switched off." });
      const r = await resetPracticeAccount(c.userId);
      notify(c.userId, { type: "practice_reset", detail: `Practice balance reset to $${r.balanceUsd.toFixed(2)}${r.closed.length ? `; closed ${r.closed.length} practice ${r.closed.length === 1 ? "position" : "positions"}` : ""}.`, closed: r.closed });
      json(res, 200, { ...r, balance: await practiceBalance(c.userId) });
    }],
    ["GET", /^\/api\/practice\/ledger$/, async (req, res, c) => {
      const u = new URL(req.url ?? "/", "http://x");
      const [def, max] = [Number(await config<number>("practice.ledger_limit")), Number(await config<number>("practice.ledger_max"))];
      const asked = Number(u.searchParams.get("limit"));
      const before = u.searchParams.get("before");
      const rows = await practiceLedger(c.userId, Math.min(max, Number.isInteger(asked) && asked > 0 ? asked : def), before && /^\d+$/.test(before) ? Number(before) : null);
      json(res, 200, { rows });
    }],
  ];
}
