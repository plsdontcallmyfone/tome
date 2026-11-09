// The coach routes added with C2 + C5 (rules confirm, proof of address, events, research, learning). Same
// shape as the API's other route modules: the server spreads `coachExtraRoutes(json, body)` into its table.
import type http from "node:http";
import { z } from "zod";
import { one } from "@tome/db";
import { coachEvents, dataSummary } from "./api.ts";
import { confirmRules, dismissRules, proposeRules, ruleDefaults, seedRulesFromStrategies } from "./rules.ts";
import { proveAddressStart, proveAddressFinish } from "./proof.ts";
import { researchTicker } from "./research.ts";
import { buildProfile, habitCosts, traderRating } from "./learn.ts";

type Json = (res: http.ServerResponse, code: number, body: unknown) => void;
type Body = (req: http.IncomingMessage) => Promise<any>;
type H = (req: http.IncomingMessage, res: http.ServerResponse, c: { userId: string }, m: RegExpMatchArray) => Promise<void>;
const Addr = z.string().regex(/^0x[0-9a-fA-F]{40}$/);

export function coachExtraRoutes(json: Json, body: Body): [string, RegExp, H][] {
  const fail = (res: http.ServerResponse, e: unknown) => json(res, 400, { error: (e as Error).message });
  return [
    ["GET", /^\/api\/coach\/defaults$/, async (_q, res) => { json(res, 200, { defaults: await ruleDefaults() }); }],
    ["POST", /^\/api\/coach\/rules\/propose$/, async (req, res, c) => {
      try { json(res, 200, await proposeRules(c.userId, await body(req))); } catch (e) { fail(res, e); }
    }],
    ["POST", /^\/api\/coach\/rules\/proposals\/([0-9a-f-]{36})\/(confirm|dismiss)$/, async (_q, res, c, m) => {
      try { json(res, 200, m[2] === "confirm" ? await confirmRules(c.userId, m[1]!) : await dismissRules(c.userId, m[1]!)); } catch (e) { fail(res, e); }
    }],
    ["POST", /^\/api\/coach\/rules\/seed$/, async (_q, res, c) => { json(res, 200, await seedRulesFromStrategies(c.userId)); }],
    ["POST", /^\/api\/coach\/addresses\/prove\/start$/, async (req, res, c) => {
      try { json(res, 200, await proveAddressStart(c.userId, z.object({ address: Addr }).parse(await body(req)).address)); } catch (e) { fail(res, e); }
    }],
    ["POST", /^\/api\/coach\/addresses\/prove\/finish$/, async (req, res, c) => {
      try {
        const b = z.object({ address: Addr, signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/) }).parse(await body(req));
        json(res, 200, await proveAddressFinish(c.userId, b.address, b.signature));
      } catch (e) { fail(res, e); }
    }],
    ["GET", /^\/api\/coach\/events$/, async (req, res, c) => {
      const u = new URL(req.url ?? "/", "http://x");
      json(res, 200, await coachEvents(c.userId, { limit: Number(u.searchParams.get("limit") ?? 100), kind: u.searchParams.get("kind") ?? undefined, origin: u.searchParams.get("origin") ?? undefined }));
    }],
    ["GET", /^\/api\/coach\/research$/, async (req, res, c) => {
      const coin = new URL(req.url ?? "/", "http://x").searchParams.get("coin")?.trim();
      if (!coin || coin.length > 40) return json(res, 400, { error: "say which market: ?coin=ETH" });
      const r = await researchTicker(c.userId, coin);
      json(res, r.ok ? 200 : 429, r);
    }],
    // the user's own learning picture: profile with habit costs, trader rating, the shared habit model, and what is stored
    ["GET", /^\/api\/coach\/learning$/, async (_q, res, c) => {
      const saved = await one<{ updated_at: Date }>("select updated_at from trader_profiles where user_id = $1", [c.userId]);
      json(res, 200, { profile: await buildProfile(c.userId), profileSavedAt: saved?.updated_at ?? null, rating: await traderRating(c.userId), habits: await habitCosts(), data: await dataSummary(c.userId) });
    }],
  ];
}
