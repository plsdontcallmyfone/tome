// Account limits, kill-all and notifications (docs/BACKEND.md B2). The checks themselves live in
// @tome/executor (guard.ts) and the engine; storing and delivering notices lives in @tome/notify.
import http from "node:http";
import { z } from "zod";
import type { Notify } from "@tome/engine";
import { getAccountLimits, setAccountLimits, dayPnl, runningStrategies, killAll } from "@tome/executor";
import { KINDS, listNotifications, markRead, setMuted, telegramStatus, telegramLink, telegramUnlink } from "@tome/notify";

type Json = (res: http.ServerResponse, code: number, body: unknown) => void;

const Money = z.number().positive().max(1e9).nullable();
const LimitsBody = z.object({
  dailyLossUsd: Money.optional(),
  maxExposureUsd: Money.optional(),
  maxRunningStrategies: z.number().int().positive().max(1000).nullable().optional(),
}).strict();

async function limitsView(userId: string) {
  const [view, practice, live, running] = await Promise.all([
    getAccountLimits(userId), dayPnl({ userId, mode: "practice" }), dayPnl({ userId, mode: "live" }), runningStrategies(userId),
  ]);
  return { ...view, today: { practice, live, runningStrategies: running } };
}

export function limitsRoutes(json: Json, body: (req: http.IncomingMessage) => Promise<any>, notify: Notify) {
  type H = (req: http.IncomingMessage, res: http.ServerResponse, c: { userId: string }, m: RegExpMatchArray) => Promise<void>;
  const r: [string, RegExp, H][] = [
    ["GET", /^\/api\/limits$/, async (_q, res, c) => { json(res, 200, await limitsView(c.userId)); }],
    ["POST", /^\/api\/limits$/, async (req, res, c) => {
      // a field left out is unchanged; null clears it back to the default
      const b = LimitsBody.parse(await body(req));
      try { await setAccountLimits(c.userId, b); } catch (e) { return json(res, 400, { error: (e as Error).message }); }
      json(res, 200, await limitsView(c.userId));
    }],
    ["POST", /^\/api\/kill$/, async (_q, res, c) => {
      // strategies, agents and waiting requests stop here and now. Practice positions close at once; a live
      // position needs a signature from a device that holds its key, so each becomes an urgent close request
      // (result.signRequests: approve, sign, submit). needsSignature says how many are still open on the venue.
      const result = await killAll(c.userId, { reason: "stopped by you", notify });
      const n = result.needsSignature;
      const detail = `Stopped ${result.strategiesStopped} ${result.strategiesStopped === 1 ? "strategy" : "strategies"}, closed ${result.closed.length} ${result.closed.length === 1 ? "position" : "positions"}${result.agentsHalted ? `, halted ${result.agentsHalted} ${result.agentsHalted === 1 ? "agent" : "agents"}` : ""}${result.failed.length ? `; ${result.failed.length} could not be closed: ${result.failed.join("; ")}` : ""}.${n ? ` ${n} live ${n === 1 ? "position is" : "positions are"} still open: ${n === 1 ? "it needs" : "they need"} a signature from a device that holds the key. Open tome there and approve the ${n === 1 ? "close" : "closes"}.` : ""}`;
      notify(c.userId, { type: "kill", reason: "stopped by you", detail, ...result });
      // `solana` stays in the answer as null for older clients (it used to carry a vault pause transaction)
      json(res, 200, { ...result, detail, solana: null });
    }],
    ["GET", /^\/api\/notifications$/, async (req, res, c) => {
      const u = new URL(req.url ?? "/", "http://x");
      const before = u.searchParams.get("before");
      json(res, 200, await listNotifications(c.userId, {
        before: before && /^\d+$/.test(before) ? before : undefined,
        limit: Number(u.searchParams.get("limit") ?? 30) || 30,
        unread: u.searchParams.get("unread") === "1",
      }));
    }],
    ["POST", /^\/api\/notifications\/read$/, async (req, res, c) => {
      // no ids = everything
      const b = z.object({ ids: z.array(z.string().regex(/^\d+$/)).max(500).optional() }).parse(await body(req));
      json(res, 200, { unread: await markRead(c.userId, b.ids) });
    }],
    ["GET", /^\/api\/notify\/telegram$/, async (_q, res, c) => { json(res, 200, { ...(await telegramStatus(c.userId)), kinds: KINDS }); }],
    ["POST", /^\/api\/notify\/telegram\/link$/, async (_q, res, c) => {
      try { json(res, 200, await telegramLink(c.userId)); } catch (e) { json(res, 400, { error: (e as Error).message }); }
    }],
    ["POST", /^\/api\/notify\/telegram\/unlink$/, async (_q, res, c) => {
      await telegramUnlink(c.userId);
      json(res, 200, await telegramStatus(c.userId));
    }],
    ["POST", /^\/api\/notify\/settings$/, async (req, res, c) => {
      const b = z.object({ muted: z.array(z.enum(KINDS)).max(KINDS.length) }).parse(await body(req));
      json(res, 200, { muted: await setMuted(c.userId, b.muted) });
    }],
  ];
  return r;
}
