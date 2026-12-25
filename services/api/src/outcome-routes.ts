// Hyperliquid prediction markets (HIP-4 outcome markets), read only: find markets and read one with its books.
// Network "mainnet" (default) or "testnet"; reading moves nothing. Trading goes through the normal trade request routes with market "outcome:<id>:<yes|no>"
// (venue plugin hl-outcomes in services/executor).
//   GET /api/outcomes/search?q=<words>&limit=<n>&network=<testnet|mainnet>  -> { markets: OutcomeCard[] }
//   GET /api/outcomes/<id>?network=<testnet|mainnet>                        -> OutcomeDetail (both sides, prices, books, settlement)
//   GET /api/outcomes/<id>/history?range=<1D|1W|1M|ALL>&side=<yes|no>&network=<..> -> { range, points: [[tMs, price of that side]] } (yes when not given)
import http from "node:http";
import { z } from "zod";
import { findOutcomes, outcomeDetail, outcomeHistory, OUTCOME_RANGES } from "@tome/executor";

type Json = (res: http.ServerResponse, code: number, body: unknown) => void;

export function outcomeRoutes(json: Json, _body?: (req: http.IncomingMessage) => Promise<any>) {
  type H = (req: http.IncomingMessage, res: http.ServerResponse, c: { userId: string }, m: RegExpMatchArray) => Promise<void>;
  // a bad query or an unknown market is the caller's to fix: 400 with the reason
  const guard = (h: H): H => async (req, res, c, m) => {
    try { await h(req, res, c, m); } catch (e) {
      if (e instanceof z.ZodError) throw e;
      json(res, 400, { error: (e as Error).message });
    }
  };
  const net = (u: URL) => z.enum(["testnet", "mainnet"]).default("mainnet").parse(u.searchParams.get("network") || undefined); // mainnet unless asked (Live = mainnet, 2026-12-25)
  const r: [string, RegExp, H][] = [
    ["GET", /^\/api\/outcomes\/search(?:\?.*)?$/, guard(async (req, res) => {
      const u = new URL(req.url ?? "/", "http://x");
      const p = z.object({ q: z.string().max(200).default(""), limit: z.coerce.number().int().min(1).max(100).default(20) })
        .parse({ q: u.searchParams.get("q") ?? undefined, limit: u.searchParams.get("limit") ?? undefined });
      json(res, 200, { markets: await findOutcomes(p.q, { network: net(u), limit: p.limit }) });
    })],
    ["GET", /^\/api\/outcomes\/(\d{1,9})(?:\?.*)?$/, guard(async (req, res, _c, m) => {
      json(res, 200, await outcomeDetail(Number(m[1]), { network: net(new URL(req.url ?? "/", "http://x")) }));
    })],
    ["GET", /^\/api\/outcomes\/(\d{1,9})\/history(?:\?.*)?$/, guard(async (req, res, _c, m) => {
      const u = new URL(req.url ?? "/", "http://x");
      const range = u.searchParams.get("range") ?? "1W";
      if (!OUTCOME_RANGES.includes(range)) return json(res, 400, { error: `range must be one of ${OUTCOME_RANGES.join(", ")}` });
      json(res, 200, await outcomeHistory(Number(m[1]), { network: net(u), range, side: z.enum(["yes", "no"]).default("yes").parse(u.searchParams.get("side") || undefined) }));
    })],
  ];
  return r;
}
