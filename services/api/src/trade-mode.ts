// GET /api/trade-mode: what the web app and the extension show about the user's money. Every trade is live (owner
// 2026-12-26), so this is the real balance on the user's own addresses, added up into one figure:
//   { venues: { hyperliquid, solana, evm }, balances: LiveBalance[], totalUsd, at }
// `venues` says per venue whether a live trade can be asked for right now and, if not, why (a key to turn on in
// Keys, or a market not open yet). The balances come from @tome/executor balances.ts (read only, nothing is
// sent); the total exists only when every read and price did, so the header never shows a partial sum.
import type http from "node:http";
import { liveBalances, readyVenues, totalOf, type LiveBalance, type ModeVenue, type VenueReady } from "@tome/executor";

export type { LiveBalance } from "@tome/executor";
export interface TradeModeView { venues: Record<ModeVenue, VenueReady>; balances: LiveBalance[]; totalUsd: number | null; at: string }

export async function tradeMode(userId: string, fresh = false): Promise<TradeModeView> {
  const [venues, balances] = await Promise.all([readyVenues(userId), liveBalances(userId, { fresh })]);
  return { venues, balances, totalUsd: totalOf(balances), at: new Date().toISOString() };
}

type Json = (res: http.ServerResponse, code: number, body: unknown) => void;
type Handler = (req: http.IncomingMessage, res: http.ServerResponse, c: { userId: string }, m: RegExpMatchArray) => Promise<void>;

export function tradeModeRoutes(json: Json): [string, RegExp, Handler][] {
  return [
    ["GET", /^\/api\/trade-mode$/, async (req, res, c) => {
      const fresh = new URL(req.url ?? "/", "http://x").searchParams.get("fresh") === "1";
      json(res, 200, await tradeMode(c.userId, fresh));
    }],
  ];
}
