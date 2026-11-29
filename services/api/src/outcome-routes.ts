// Hyperliquid prediction markets (HIP-4 outcome markets), read only: find markets and read one with its books.
// Testnet only. Trading goes through the normal trade request routes with market "outcome:<id>:<yes|no>"
// (venue plugin hl-outcomes in services/executor).
//   GET /api/outcomes/search?q=<words>&limit=<n>  -> { markets: OutcomeCard[] }
//   GET /api/outcomes/<id>                        -> OutcomeDetail (both sides, prices, books, settlement)
import http from "node:http";
import { z } from "zod";
import { findOutcomes, outcomeDetail } from "@tome/executor";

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
  const r: [string, RegExp, H][] = [
    ["GET", /^\/api\/outcomes\/search(?:\?.*)?$/, guard(async (req, res) => {
      const u = new URL(req.url ?? "/", "http://x");
      const p = z.object({ q: z.string().max(200).default(""), limit: z.coerce.number().int().min(1).max(100).default(20) })
        .parse({ q: u.searchParams.get("q") ?? undefined, limit: u.searchParams.get("limit") ?? undefined });
      json(res, 200, { markets: await findOutcomes(p.q, { network: "testnet", limit: p.limit }) });
    })],
    ["GET", /^\/api\/outcomes\/(\d{1,9})(?:\?.*)?$/, guard(async (_req, res, _c, m) => {
      json(res, 200, await outcomeDetail(Number(m[1])));
    })],
  ];
  return r;
}
