// The practice USDC balance (migration 0033): one number per user, across every venue. A practice open takes its
// cost (the margin for a perp, the spend for spot and prediction shares) plus the venue's fee; a practice close
// gives back cost + P&L less the fee, never below zero. Every change is a practice_ledger row, and a fee is
// always its own row.
//
// The balance is keyed by user, never by account: practice accounts are one bookkeeping row per venue.
// Debits are one conditional update (`where balance_usd >= amount`), so two fills racing for the same dollars
// cannot both pass, and each runs in the same transaction as the order and position rows it pays for.
// Live trading never touches any of this.
import { config, db, one, type DbClient } from "@tome/db";

export type Tx = DbClient;
export type LedgerKind = "seed" | "open" | "close" | "fee" | "settle" | "reset" | "adjust" | "liquidation";

/** A practice open the balance cannot pay for. The message is what the user reads. */
export class PracticeCashError extends Error {
  haveUsd: number;
  needUsd: number;
  constructor(haveUsd: number, needUsd: number) {
    super(`Not enough practice USDC: you have $${haveUsd.toFixed(2)}${needUsd > 0 ? ` and this needs $${needUsd.toFixed(2)}` : ""}.`);
    this.haveUsd = haveUsd;
    this.needUsd = needUsd;
  }
}

/** Money to a millionth of a dollar, so float noise never reaches the ledger. */
export const usd6 = (n: number) => Math.round(n * 1e6) / 1e6;

/** Run `fn` in one transaction on its own connection. */
export async function inTx<T>(fn: (c: Tx) => Promise<T>): Promise<T> {
  const c = await db().connect();
  try {
    await c.query("begin");
    const out = await fn(c);
    await c.query("commit");
    return out;
  } catch (e) {
    await c.query("rollback").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

export const startingUsd = async () => Number(await config<number>("practice.starting_usd"));

async function ledger(c: Tx | null, userId: string, kind: LedgerKind, amount: number, after: number, refs: { positionId?: string | null; orderId?: string | null; note?: string | null } = {}) {
  const sql = "insert into practice_ledger (user_id, kind, amount_usd, position_id, order_id, balance_after, note) values ($1,$2,$3,$4,$5,$6,$7)";
  const args = [userId, kind, usd6(amount), refs.positionId ?? null, refs.orderId ?? null, usd6(after), refs.note ?? null];
  if (c) await c.query(sql, args); else await db().query(sql, args);
}

/**
 * The user's balance row, made on first use with practice.starting_usd and a 'seed' ledger row. Returns the
 * balance. With `c` it runs inside that transaction.
 */
export async function ensureSeeded(userId: string, c?: Tx): Promise<number> {
  const run = async (t: Tx) => {
    const start = await startingUsd();
    const made = await t.query<{ balance_usd: string }>(
      "insert into practice_cash (user_id, balance_usd) values ($1,$2) on conflict (user_id) do nothing returning balance_usd", [userId, start],
    );
    if (made.rows[0]) {
      await ledger(t, userId, "seed", start, start);
      return start;
    }
    return Number((await t.query<{ balance_usd: string }>("select balance_usd from practice_cash where user_id = $1", [userId])).rows[0]!.balance_usd);
  };
  return c ? run(c) : inTx(run);
}

/** The cash balance now (seeding it on first read). */
export async function cashOf(userId: string): Promise<number> {
  const row = await one<{ balance_usd: string }>("select balance_usd from practice_cash where user_id = $1", [userId]);
  return row ? Number(row.balance_usd) : ensureSeeded(userId);
}

/** Refuse a practice open the balance cannot pay for, before anything is asked or filled (guard.ts). */
export async function checkCash(userId: string, needUsd: number): Promise<void> {
  const have = await cashOf(userId);
  if (have + 1e-9 < needUsd) throw new PracticeCashError(have, needUsd);
}

/**
 * Take `usd` from the balance, atomically: the update only happens while the balance covers it. Throws
 * PracticeCashError otherwise (and the caller's transaction rolls back). Returns the balance after.
 */
export async function debit(c: Tx, userId: string, usd: number, refs: { kind: LedgerKind; positionId?: string | null; orderId?: string | null; note?: string | null }): Promise<number> {
  const amt = usd6(usd);
  if (!(amt >= 0)) throw new Error(`a debit must be a positive amount, not ${usd}`);
  await ensureSeeded(userId, c);
  if (amt === 0) return Number((await c.query<{ b: string }>("select balance_usd as b from practice_cash where user_id = $1", [userId])).rows[0]!.b);
  const r = await c.query<{ b: string }>(
    "update practice_cash set balance_usd = balance_usd - $2, updated_at = now() where user_id = $1 and balance_usd >= $2 returning balance_usd as b", [userId, amt],
  );
  if (!r.rows[0]) {
    const have = Number((await c.query<{ b: string }>("select balance_usd as b from practice_cash where user_id = $1", [userId])).rows[0]?.b ?? 0);
    throw new PracticeCashError(have, amt);
  }
  const after = Number(r.rows[0].b);
  await ledger(c, userId, refs.kind, -amt, after, refs);
  return after;
}

/** Add `usd` (zero or more) to the balance. Returns the balance after. */
export async function credit(c: Tx, userId: string, usd: number, refs: { kind: LedgerKind; positionId?: string | null; orderId?: string | null; note?: string | null }): Promise<number> {
  const amt = usd6(usd);
  if (!(amt >= 0)) throw new Error(`a credit must be zero or more, not ${usd}`);
  await ensureSeeded(userId, c);
  const r = await c.query<{ b: string }>("update practice_cash set balance_usd = balance_usd + $2, updated_at = now() where user_id = $1 returning balance_usd as b", [userId, amt]);
  const after = Number(r.rows[0]!.b);
  await ledger(c, userId, refs.kind, amt, after, refs);
  return after;
}

/**
 * Pay for a practice open inside the fill's transaction: the cost, then the fee as its own row. Refused as a
 * whole (PracticeCashError) when the balance does not cover both.
 */
export async function chargeOpen(c: Tx, x: { userId: string; costUsd: number; feeUsd: number; positionId: string; orderId: string }): Promise<number> {
  const cost = usd6(x.costUsd), fee = usd6(Math.max(0, x.feeUsd));
  await ensureSeeded(x.userId, c);
  // one check for the total first, so a fill never pays its cost and then fails on its fee
  const have = Number((await c.query<{ b: string }>("select balance_usd as b from practice_cash where user_id = $1 for update", [x.userId])).rows[0]!.b);
  if (have + 1e-9 < cost + fee) throw new PracticeCashError(have, cost + fee);
  let after = await debit(c, x.userId, cost, { kind: "open", positionId: x.positionId, orderId: x.orderId });
  if (fee > 0) after = await debit(c, x.userId, fee, { kind: "fee", positionId: x.positionId, orderId: x.orderId, note: "open" });
  return after;
}

/**
 * Close one practice position at `px` with `pnl` (price P&L, fees not included) and pay the user back:
 * cost + pnl less `feeUsd`, never below zero, as a `kind` row ('close', 'settle' or 'liquidation') and a
 * 'fee' row. Returns false when the position was already closed (nothing changes then). A position opened
 * before the ledger existed (cost_usd null) closes with no cash effect: it was never charged.
 */
export async function closePracticePosition(p: { id: string }, px: number, pnl: number, o: { feeUsd?: number; kind?: "close" | "settle" | "liquidation"; note?: string } = {}): Promise<boolean> {
  return inTx(async (c) => {
    const r = await c.query<{ cost_usd: string | null; user_id: string; mode: string }>(
      `update positions p set closed_at = now(), exit_px = $2, pnl_usd = $3 from accounts a
        where p.id = $1 and a.id = p.account_id and p.closed_at is null returning p.cost_usd, p.mode, a.user_id`,
      [p.id, px, pnl],
    );
    const row = r.rows[0];
    if (!row) return false;
    if (row.mode !== "practice" || row.cost_usd === null) return true;
    const gross = Math.max(0, usd6(Number(row.cost_usd) + pnl));
    const fee = Math.min(usd6(Math.max(0, o.feeUsd ?? 0)), gross);
    await credit(c, row.user_id, gross, { kind: o.kind ?? "close", positionId: p.id, note: o.note ?? null });
    if (fee > 0) await debit(c, row.user_id, fee, { kind: "fee", positionId: p.id, note: o.kind ?? "close" });
    return true;
  });
}

/**
 * Close every open practice position of a user with no cash effect (their cost is forgotten first), using
 * `closeOne` for the venue price, then set the balance back to practice.starting_usd with a 'reset' row.
 * Used by POST /api/practice/reset and the one-time fresh start. Returns the close notes and the new balance.
 * A position whose price cannot be read right now is closed at its entry price (no P&L), so a reset always ends flat.
 */
export async function resetPractice(userId: string, closeOne: (p: any) => Promise<string>, note = "reset"): Promise<{ closed: string[]; balanceUsd: number }> {
  const open = await db().query<any>(
    `select p.*, coalesce(p.network, a.network) as network, a.user_id from positions p join accounts a on a.id = p.account_id
      where a.user_id = $1 and p.mode = 'practice' and p.closed_at is null order by p.opened_at`, [userId],
  );
  const closed: string[] = [];
  for (const p of open.rows) {
    await db().query("update positions set cost_usd = null where id = $1", [p.id]);
    try {
      closed.push(await closeOne({ ...p, cost_usd: null }));
    } catch (e) {
      await db().query("update positions set closed_at = now(), exit_px = entry_px, pnl_usd = 0 where id = $1 and closed_at is null", [p.id]);
      closed.push(`closed ${p.market} at its entry price: no price could be read (${(e as Error).message})`);
    }
  }
  const balanceUsd = await inTx(async (c) => {
    const start = await startingUsd();
    await ensureSeeded(userId, c);
    const before = Number((await c.query<{ b: string }>("select balance_usd as b from practice_cash where user_id = $1 for update", [userId])).rows[0]!.b);
    await c.query("update practice_cash set balance_usd = $2, updated_at = now() where user_id = $1", [userId, start]);
    await ledger(c, userId, "reset", start - before, start, { note });
    return start;
  });
  return { closed, balanceUsd };
}

// ------------------------------------------------------------------------------------------------- fees

/** The practice fee of a fill: `notionalUsd` times the venue's rate (config rows in migration 0033). */
export async function practiceFeeUsd(venue: "hl_perp" | "hl_outcome_close" | "sol_devnet" | "evm" | "jupiter", notionalUsd: number): Promise<number> {
  let bps: number;
  if (venue === "jupiter") {
    // tome's platform fee, charged in practice exactly when a live swap would carry it (venues/jupiter.ts platformFee)
    const [b, account] = await Promise.all([config<number>("fees.jup_platform_bps"), config<string | null>("fees.jup_fee_account")]);
    bps = typeof account === "string" && account ? Number(b) || 0 : 0;
  } else {
    const key = { hl_perp: "fees.practice_hl_taker_bps", hl_outcome_close: "fees.practice_hl_outcome_close_bps", sol_devnet: "fees.practice_sol_devnet_bps", evm: "fees.practice_evm_bps" }[venue];
    bps = Number(await config<number>(key)) || 0;
  }
  return usd6((Math.max(0, notionalUsd) * Math.max(0, bps)) / 10_000);
}

/**
 * Hyperliquid's isolated-margin liquidation price (https://hyperliquid.gitbook.io/hyperliquid-docs/trading/liquidations):
 * liq = entry - side * margin_available / size / (1 - l * side), with l the maintenance margin rate (half the
 * initial margin at the market's max leverage, config practice.maintenance_margin_frac) and margin_available
 * the margin less the maintenance margin on the position value.
 */
export function liquidationPrice(side: "long" | "short", entry: number, size: number, marginUsd: number, maintenanceRate: number): number | null {
  if (!(entry > 0 && size > 0 && marginUsd > 0) || !(maintenanceRate >= 0 && maintenanceRate < 1)) return null;
  const s = side === "long" ? 1 : -1;
  const available = marginUsd - maintenanceRate * entry * size;
  const px = entry - (s * available) / size / (1 - maintenanceRate * s);
  return px > 0 ? px : null;
}

/** The maintenance margin rate of a market with this max leverage. */
export async function maintenanceRate(maxLeverage: number): Promise<number> {
  const frac = Number(await config<number>("practice.maintenance_margin_frac"));
  return maxLeverage > 0 ? frac / maxLeverage : frac;
}

/** True when the mark has reached the liquidation price. */
export const liquidationHit = (side: "long" | "short", mark: number, liq: number) => (side === "long" ? mark <= liq : mark >= liq);

/** The ledger, newest first. */
export async function practiceLedger(userId: string, limit: number, beforeId?: number | null) {
  const rows = await db().query<any>(
    `select id, kind, amount_usd, position_id, order_id, balance_after, note, created_at from practice_ledger
      where user_id = $1 and ($2::bigint is null or id < $2) order by id desc limit $3`, [userId, beforeId ?? null, limit],
  );
  return rows.rows.map((r) => ({
    id: Number(r.id), kind: r.kind as LedgerKind, amountUsd: Number(r.amount_usd), positionId: r.position_id, orderId: r.order_id,
    balanceAfterUsd: Number(r.balance_after), note: r.note, at: r.created_at as Date,
  }));
}
