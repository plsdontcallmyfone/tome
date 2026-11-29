// Solana mainnet through Jupiter (lane 2b): token search, the safety checks, a quote and the caps, for the chat and
// the ticket. Read only: nothing here places, prepares or signs anything; a trade is a trade request like any other
// (propose_trade, POST /api/trades), and the executor's jupiter plugin does the rest (services/executor/src/venues/jupiter.ts).
// server.ts spreads jupiterRoutes(json) in; chat tools call the same functions (re-exported below).
import type http from "node:http";
import { z } from "zod";
import { config } from "@tome/db";
import { jupQuote, mainnetCaps, searchTokens, tokenSafety, type JupQuote } from "@tome/executor";

export { jupQuote, searchTokens, tokenSafety };

type Json = (res: http.ServerResponse, code: number, body: unknown) => void;
type Handler = (req: http.IncomingMessage, res: http.ServerResponse, c: { userId: string }, m: RegExpMatchArray) => Promise<void>;

const MINT = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, "a Solana token address");

/** A quote as the API returns it: everything but Jupiter's raw instructions. */
export function quoteView(qd: JupQuote) {
  const { build: _b, ...rest } = qd;
  return { ...rest, network: "mainnet", source: "Jupiter Swap API v2 (route) and Price v3 (spot)" };
}

export function jupiterRoutes(json: Json): [string, RegExp, Handler][] {
  // a refused request (bad mint, no price, no route) is the caller's to fix: 400 with the reason
  const guard = (h: Handler): Handler => async (req, res, c, m) => {
    try { await h(req, res, c, m); } catch (e) {
      json(res, 400, { error: e instanceof z.ZodError ? e.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") : (e as Error).message });
    }
  };
  const params = (req: http.IncomingMessage) => new URL(req.url ?? "/", "http://x").searchParams;
  return [
    // ?q= a symbol or name (verified tokens only) or up to 100 comma-separated mints
    ["GET", /^\/api\/jupiter\/tokens$/, guard(async (req, res) => {
      const q = z.string().trim().min(1).max(4500).parse(params(req).get("q") ?? "");
      json(res, 200, { tokens: await searchTokens(q) });
    })],
    // ?mint= every safety check a buy must pass, with its value and whether it passed
    ["GET", /^\/api\/jupiter\/safety$/, guard(async (req, res) => {
      json(res, 200, await tokenSafety(MINT.parse(params(req).get("mint"))));
    })],
    // ?mint=&usd=&pay=SOL|USDC (a buy) or ?mint=&side=sell&tokens= ; a quote only, built for no wallet
    ["GET", /^\/api\/jupiter\/quote$/, guard(async (req, res) => {
      const p = params(req);
      const b = z.object({
        mint: MINT, side: z.enum(["buy", "sell"]).default("buy"), usd: z.coerce.number().positive().max(1_000_000).optional(),
        tokens: z.coerce.number().positive().optional(), pay: z.enum(["SOL", "USDC"]).default("SOL"),
      }).parse({ mint: p.get("mint"), side: p.get("side") ?? undefined, usd: p.get("usd") ?? undefined, tokens: p.get("tokens") ?? undefined, pay: p.get("pay")?.toUpperCase() ?? undefined });
      json(res, 200, quoteView(await jupQuote(b)));
    })],
    // the mainnet switch and caps, and what the caller has used today (UTC)
    ["GET", /^\/api\/jupiter\/caps$/, guard(async (_req, res, c) => {
      const enabled = (await config<boolean>("sol.mainnet_enabled").catch(() => false)) === true;
      json(res, 200, { enabled, ...(await mainnetCaps(c.userId)) });
    })],
  ];
}
