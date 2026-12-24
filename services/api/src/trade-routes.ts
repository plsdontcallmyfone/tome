// Trade requests (docs/KEYS.md N5, docs/VAULT.md V2): tome asks, the user answers here. There is no chat
// turn and no model call on these routes.
//   approve  practice: fills at once and returns the request.
//            live: returns { status: "sign", sign, summary, trade }: the exact payload a device must sign.
//   submit   the device's signature (Hyperliquid) or signed transaction (Solana). The server checks that
//            the registered key signed exactly what approve prepared, relays it and returns the request.
import http from "node:http";
import type { Notify } from "@tome/engine";
import { approveTrade, rejectTrade, submitTrade, getTrade, listTrades, expireTrades, SubmitError, requestClose, closePosition } from "@tome/executor";
import { one } from "@tome/db";

type Json = (res: http.ServerResponse, code: number, body: unknown) => void;
const STATUSES = new Set(["pending", "approved", "rejected", "expired", "executed", "failed", "waiting"]);

export function tradeRoutes(json: Json, body: (req: http.IncomingMessage) => Promise<any>, notify: Notify) {
  type H = (req: http.IncomingMessage, res: http.ServerResponse, c: { userId: string }, m: RegExpMatchArray) => Promise<void>;
  const r: [string, RegExp, H][] = [
    ["GET", /^\/api\/trades$/, async (req, res, c) => {
      const u = new URL(req.url ?? "/", "http://x");
      const status = u.searchParams.get("status");
      if (status && !STATUSES.has(status)) return json(res, 400, { error: "unknown status" });
      // requests past their time are expired here too, so the list is right even when the engine loop is off
      await expireTrades(notify, c.userId);
      json(res, 200, { trades: await listTrades(c.userId, { status: (status as any) ?? undefined, limit: Number(u.searchParams.get("limit") ?? 30) || 30 }) });
    }],
    ["GET", /^\/api\/trades\/([0-9a-f-]{36})$/, async (_q, res, c, m) => {
      const t = await getTrade(m[1]!, c.userId);
      if (!t) return json(res, 404, { error: "not found" });
      json(res, 200, t);
    }],
    ["POST", /^\/api\/trades\/([0-9a-f-]{36})\/approve$/, async (_q, res, c, m) => {
      try { json(res, 200, await approveTrade(m[1]!, c.userId, { notify })); }
      catch (e) { json(res, /no such/.test((e as Error).message) ? 404 : 400, { error: (e as Error).message }); }
    }],
    ["POST", /^\/api\/trades\/([0-9a-f-]{36})\/submit$/, async (req, res, c, m) => {
      let b: any;
      try { b = await body(req); } catch { return json(res, 400, { error: "The request could not be read." }); }
      try { json(res, 200, await submitTrade(m[1]!, c.userId, b ?? {}, { notify })); }
      catch (e) {
        // a refusal that changed nothing (wrong signer, expired payload, not waiting): the device may try again
        if (e instanceof SubmitError) return json(res, /expired/.test(e.message) ? 410 : /not waiting|already sent/.test(e.message) ? 409 : 400, { error: e.message });
        json(res, /no such/.test((e as Error).message) ? 404 : 400, { error: (e as Error).message });
      }
    }],
    ["POST", /^\/api\/trades\/([0-9a-f-]{36})\/reject$/, async (_q, res, c, m) => {
      try { json(res, 200, await rejectTrade(m[1]!, c.userId, { notify })); }
      catch (e) { json(res, /no such/.test((e as Error).message) ? 404 : 400, { error: (e as Error).message }); }
    }],
    // one of the user's positions, enough for a card to know whether it is still open (the follow-up chips)
    ["GET", /^\/api\/positions\/([0-9a-f-]{36})$/, async (_q, res, c, m) => {
      const p = await one<any>(
        `select p.id, p.mode, p.venue, p.market, p.side, p.closed_at from positions p join accounts a on a.id = p.account_id where p.id = $1 and a.user_id = $2`, [m[1], c.userId]);
      if (!p) return json(res, 404, { error: "not found" });
      json(res, 200, { id: p.id, mode: p.mode, venue: p.venue, market: p.market, side: p.side, open: p.closed_at === null });
    }],
    // the user closes one position themselves: practice closes at once; live becomes a close request the device signs
    ["POST", /^\/api\/positions\/([0-9a-f-]{36})\/close$/, async (_q, res, c, m) => {
      try { json(res, 200, await closeOwnPosition(m[1]!, c.userId, notify)); }
      catch (e) { json(res, /no such|not open/.test((e as Error).message) ? 404 : 400, { error: (e as Error).message }); }
    }],
  ];
  return r;
}

/**
 * Close one of the user's own positions because they asked to. Practice: closed now at the current price.
 * Live: a close request (source chat) comes back; approving it prepares the payload for the device to sign.
 */
export async function closeOwnPosition(positionId: string, userId: string, notify?: Notify): Promise<{ closed?: string; trade?: unknown }> {
  const p = await one<any>(
    `select p.*, coalesce(p.network, a.network) as network from positions p join accounts a on a.id = p.account_id
      where p.id = $1 and a.user_id = $2`, [positionId, userId]);
  if (!p) throw new Error("no such position");
  if (p.closed_at) throw new Error("that position is not open any more");
  if (p.mode !== "live") return { closed: await closePosition(p, "closed by you") };
  const trade = await requestClose({ userId, source: "chat", strategyId: p.strategy_id ?? undefined, positionIds: [p.id], reason: "closed by you", plan: "You asked to close this position.", actionId: `close-${p.id}` }, { notify });
  if (!trade) throw new Error("that position is not open any more");
  return { trade };
}
