// EVM routes (lane 2c; mainnets since 2026-12-25): the tokens tome trades on Arbitrum, Base and Ethereum, and a
// Uniswap v3 quote. Read only: nothing here prepares, signs or sends a transaction (a trade is a trade request, see
// services/executor/src/venues/uniswap.ts). Spread into the route table like the other *-routes.ts files:
//   ...evmRoutes(json)
import http from "node:http";
import { z } from "zod";
import { evmQuote, evmTokens } from "@tome/executor";

type Json = (res: http.ServerResponse, code: number, body: unknown) => void;
type H = (req: http.IncomingMessage, res: http.ServerResponse, c: { userId: string }, m: RegExpMatchArray) => Promise<void>;

// mainnets first; the two testnets stay readable for older positions
const Network = z.enum(["arbitrum", "base", "ethereum", "sepolia", "base-sepolia"]);
const Address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);

export function evmRoutes(json: Json): [string, RegExp, H][] {
  // a refusal (unknown network, no pool, not a token) is the caller's to fix: 400 with the reason
  const guard = (h: H): H => async (req, res, c, m) => {
    try { await h(req, res, c, m); } catch (e) {
      if (e instanceof z.ZodError) { json(res, 400, { error: "Give network (arbitrum, base or ethereum), token (an address) and side; usd for a buy, amount for a sale." }); return; }
      json(res, 400, { error: (e as Error).message });
    }
  };
  return [
    // -> [{ network, networkName, chainId, tokens: [{ address, symbol, decimals, note }] }]
    ["GET", /^\/api\/evm\/tokens$/, guard(async (req, res) => {
      const u = new URL(req.url ?? "/", "http://x");
      const n = u.searchParams.get("network");
      json(res, 200, { networks: await evmTokens(n === null ? undefined : Network.parse(n)) });
    })],
    // ?network=arbitrum&token=0x..&side=buy&usd=10  or  &side=sell&amount=12.5 (network left out = evm.default_network)
    ["GET", /^\/api\/evm\/quote$/, guard(async (req, res) => {
      const u = new URL(req.url ?? "/", "http://x");
      const p = z.object({
        network: Network.optional(), token: Address, side: z.enum(["buy", "sell"]),
        usd: z.coerce.number().positive().max(1_000_000).optional(), amount: z.coerce.number().positive().max(1e15).optional(),
      }).parse({
        network: u.searchParams.get("network") ?? undefined, token: u.searchParams.get("token"), side: u.searchParams.get("side"),
        usd: u.searchParams.get("usd") ?? undefined, amount: u.searchParams.get("amount") ?? undefined,
      });
      json(res, 200, await evmQuote(p));
    })],
  ];
}
