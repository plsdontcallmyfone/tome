// Coach routes (docs/COACH.md): your rules, linked trading accounts, flags, the pre-trade check, watch
// sessions from the extension, the "teach tome" switch and delete-all. The work is in @tome/coach-service.
import http from "node:http";
import { z } from "zod";
import { one } from "@tome/db";
import type { Notify } from "@tome/engine";
import {
  getRules, setRules, linkAddress, unlinkAddress, listAddresses, flagsFor, markSeen, checkOrderFor, myTrading,
  startSession, heartbeat, endSession, recordEvent, setTeachOptIn, deleteCoachData, syncUser,
} from "@tome/coach-service";
import { mayOptIn, NEEDS_CONSENT } from "./receipts-routes.ts";

type Json = (res: http.ServerResponse, code: number, body: unknown) => void;
const Uuid = z.string().uuid();

export function coachRoutes(json: Json, body: (req: http.IncomingMessage) => Promise<any>, notify: Notify) {
  type H = (req: http.IncomingMessage, res: http.ServerResponse, c: { userId: string }, m: RegExpMatchArray) => Promise<void>;
  const r: [string, RegExp, H][] = [
    ["GET", /^\/api\/coach$/, async (_q, res, c) => {
      const u = await one<{ teach_opt_in: boolean }>("select teach_opt_in from users where id = $1", [c.userId]);
      const [rules, addresses, flags, unseen] = await Promise.all([getRules(c.userId), listAddresses(c.userId), flagsFor(c.userId, { limit: 30 }), flagsFor(c.userId, { unseen: true, limit: 200 })]);
      json(res, 200, { rules, addresses, flags, unseen: unseen.length, teach: u?.teach_opt_in ?? false });
    }],
    ["POST", /^\/api\/coach\/rules$/, async (req, res, c) => {
      json(res, 200, { rules: await setRules(c.userId, (await body(req)).rules, "user") });
    }],
    ["POST", /^\/api\/coach\/addresses$/, async (req, res, c) => {
      const b = z.object({ address: z.string().regex(/^0x[0-9a-fA-F]{40}$/), network: z.enum(["mainnet", "testnet"]).optional(), label: z.string().max(40).optional() }).parse(await body(req));
      // linked without proof: coaching only; ratings and shared models need a signed proof (C5)
      const l = await linkAddress(c.userId, b.address, { network: b.network ?? "mainnet", proven: false, label: b.label });
      void syncUser(c.userId, notify).catch((e) => console.error(`[coach] first sync: ${(e as Error).message}`));
      json(res, 200, l);
    }],
    ["POST", /^\/api\/coach\/addresses\/([0-9a-f-]{36})\/unlink$/, async (_q, res, c, m) => {
      await unlinkAddress(c.userId, Uuid.parse(m[1]));
      json(res, 200, { ok: true });
    }],
    ["GET", /^\/api\/coach\/flags$/, async (req, res, c) => {
      const url = new URL(req.url ?? "/", "http://x");
      json(res, 200, await flagsFor(c.userId, { limit: Math.min(Number(url.searchParams.get("limit") ?? 50), 200), unseen: url.searchParams.get("unseen") === "1" }));
    }],
    ["POST", /^\/api\/coach\/flags\/seen$/, async (req, res, c) => {
      await markSeen(c.userId, z.object({ ids: z.array(z.string()).max(500) }).parse(await body(req)).ids);
      json(res, 200, { ok: true });
    }],
    ["GET", /^\/api\/coach\/profile$/, async (_q, res, c) => { json(res, 200, await myTrading(c.userId)); }],
    ["POST", /^\/api\/coach\/check$/, async (req, res, c) => {
      const b = z.object({
        coin: z.string(), side: z.enum(["long", "short"]), notionalUsd: z.number().positive(), leverage: z.number().positive(),
        entryPx: z.number().positive(), stopPx: z.number().positive().optional(), reduceOnly: z.boolean().optional(), linkedId: Uuid.optional(),
      }).parse(await body(req));
      const { linkedId, ...draft } = b;
      json(res, 200, await checkOrderFor(c.userId, draft, linkedId));
    }],
    ["POST", /^\/api\/coach\/session\/start$/, async (req, res, c) => {
      json(res, 200, await startSession(c.userId, z.object({ origin: z.string().max(200).optional() }).parse(await body(req)).origin));
    }],
    ["POST", /^\/api\/coach\/session\/([0-9a-f-]{36})\/(heartbeat|end)$/, async (_q, res, c, m) => {
      if (m[2] === "end") await endSession(c.userId, m[1]!); else await heartbeat(c.userId, m[1]!);
      json(res, 200, { ok: true });
    }],
    ["POST", /^\/api\/coach\/events$/, async (req, res, c) => {
      const b = z.object({ origin: z.string().max(200), kind: z.string().max(40), payload: z.unknown(), confidence: z.enum(["venue", "page"]).optional() }).parse(await body(req));
      json(res, 200, await recordEvent(c.userId, { ...b, payload: b.payload ?? null }));
    }],
    ["POST", /^\/api\/coach\/teach$/, async (req, res, c) => {
      const { on } = z.object({ on: z.boolean() }).parse(await body(req));
      // on needs a consent in force (docs/DATA.md D1); off is always allowed
      if (on && !(await mayOptIn(c.userId))) return json(res, 409, { error: NEEDS_CONSENT });
      await setTeachOptIn(c.userId, on);
      json(res, 200, { teach: on });
    }],
    ["POST", /^\/api\/coach\/sync$/, async (_q, res, c) => { json(res, 200, await syncUser(c.userId, notify)); }],
    ["POST", /^\/api\/coach\/delete$/, async (_q, res, c) => { await deleteCoachData(c.userId); json(res, 200, { ok: true }); }],
  ];
  return r;
}
