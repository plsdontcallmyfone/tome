// Trade requests (docs/KEYS.md N5): tome asks, the user answers here. Approve goes straight to the
// executor (requestTrade resolved everything already); there is no chat turn and no model call on it.
import http from "node:http";
import type { Notify } from "@tome/engine";
import { approveTrade, rejectTrade, getTrade, listTrades, expireTrades } from "@tome/executor";

type Json = (res: http.ServerResponse, code: number, body: unknown) => void;
const STATUSES = new Set(["pending", "approved", "rejected", "expired", "executed", "failed"]);

export function tradeRoutes(json: Json, _body: (req: http.IncomingMessage) => Promise<any>, notify: Notify) {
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
    ["POST", /^\/api\/trades\/([0-9a-f-]{36})\/reject$/, async (_q, res, c, m) => {
      try { json(res, 200, await rejectTrade(m[1]!, c.userId, { notify })); }
      catch (e) { json(res, /no such/.test((e as Error).message) ? 404 : 400, { error: (e as Error).message }); }
    }],
  ];
  return r;
}
