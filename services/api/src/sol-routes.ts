// Solana routes: status, a pool quote, and the owner's own transactions for a vault opened before
// docs/VAULT.md V2 (the server builds them unsigned; the owner's wallet signs). Opening a vault is gone:
// it sealed a trading key on the server. See sol.ts.
import http from "node:http";
import { z } from "zod";
import { TxInput, solBuildTx, solQuote, solStatus, solSubmit } from "./sol.ts";

type Json = (res: http.ServerResponse, code: number, body: unknown) => void;

export function solRoutes(json: Json, body: (req: http.IncomingMessage) => Promise<any>) {
  type H = (req: http.IncomingMessage, res: http.ServerResponse, c: { userId: string }, m: RegExpMatchArray) => Promise<void>;
  // a refused request (limits, nothing to withdraw, not connected) is the caller's to fix: 400 with the reason
  const guard = (h: H): H => async (req, res, c, m) => {
    try { await h(req, res, c, m); } catch (e) {
      if (e instanceof z.ZodError) throw e;
      json(res, 400, { error: (e as Error).message });
    }
  };
  const r: [string, RegExp, H][] = [
    ["GET", /^\/api\/sol\/status$/, guard(async (_q, res, c) => { json(res, 200, await solStatus(c.userId)); })],
    // body: { kind: deposit | withdraw | withdraw-token | limits | pause | revoke | add-mint, ... }
    ["POST", /^\/api\/sol\/tx$/, guard(async (req, res, c) => { json(res, 200, await solBuildTx(c.userId, TxInput.parse(await body(req)))); })],
    ["POST", /^\/api\/sol\/submit$/, guard(async (req, res) => {
      const b = z.object({ signedTx: z.string().min(100).max(4000) }).parse(await body(req));
      json(res, 200, await solSubmit(b.signedTx));
    })],
    ["GET", /^\/api\/sol\/quote$/, guard(async (req, res) => {
      const u = new URL(req.url ?? "/", "http://x");
      const p = z.object({ mint: z.string().min(32).max(44), side: z.enum(["buy", "sell"]), amount: z.string().regex(/^[1-9]\d{0,18}$/) })
        .parse({ mint: u.searchParams.get("mint"), side: u.searchParams.get("side"), amount: u.searchParams.get("amount") });
      json(res, 200, await solQuote(p.mint, p.side, BigInt(p.amount)));
    })],
  ];
  return r;
}
