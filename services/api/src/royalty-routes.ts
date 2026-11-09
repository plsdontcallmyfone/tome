// Royalty routes (docs/BACKEND.md B6): what you earned and owe, claiming Solana royalties, paying Hyperliquid bills.
// The work is in @tome/settle. A signed claim goes back through POST /api/sol/submit like any vault transaction.
import http from "node:http";
import { z } from "zod";
import { royaltySummary, claimTx, billPayStart, billPayFinish } from "@tome/settle";

type Json = (res: http.ServerResponse, code: number, body: unknown) => void;

export function royaltyRoutes(json: Json, body: (req: http.IncomingMessage) => Promise<any>) {
  type H = (req: http.IncomingMessage, res: http.ServerResponse, c: { userId: string }, m: RegExpMatchArray) => Promise<void>;
  // a refusal (already claimed, window still open, wrong bill) is the caller's to fix: 400 with the reason
  const refuse = (h: H): H => async (req, res, c, m) => {
    try { await h(req, res, c, m); } catch (e) {
      if (e instanceof z.ZodError) throw e;
      json(res, 400, { error: (e as Error).message });
    }
  };
  const r: [string, RegExp, H][] = [
    ["GET", /^\/api\/royalties$/, async (_q, res, c) => { json(res, 200, await royaltySummary(c.userId)); }],
    ["POST", /^\/api\/royalties\/claim$/, refuse(async (req, res, c) => {
      const b = z.object({ epochId: z.number().int().nonnegative(), index: z.number().int().nonnegative() }).parse(await body(req));
      json(res, 200, await claimTx(c.userId, b.epochId, b.index));
    })],
    ["POST", /^\/api\/royalties\/bills\/(\d+)\/pay$/, refuse(async (_q, res, c, m) => {
      json(res, 200, await billPayStart(c.userId, Number(m[1])));
    })],
    ["POST", /^\/api\/royalties\/bills\/(\d+)\/finish$/, refuse(async (req, res, c, m) => {
      json(res, 200, await billPayFinish(c.userId, Number(m[1]), await body(req)));
    })],
  ];
  return r;
}
