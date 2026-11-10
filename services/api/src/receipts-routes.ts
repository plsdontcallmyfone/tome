// Consent and data receipts (docs/DATA.md D1). The work is in @tome/receipts.
//   signed in: GET /api/consent, POST /api/consent/accept, POST /api/consent/withdraw, GET /api/receipts
//   public:    POST /api/verify (hashes in, public receipts out), GET /api/terms/<kind>/<version> (the text a hash names)
// The public answers hold only what a receipt itself holds: never a user id, a name, an address or content.
import http from "node:http";
import { z } from "zod";
import { config } from "@tome/db";
import { consentState, acceptConsent, withdrawConsent, hasConsent, ConsentError, verifyHashes, listReceipts, termsVersion } from "@tome/receipts";
import { allow } from "./ops.ts";
import { clientIp } from "./access-routes.ts";

type Json = (res: http.ServerResponse, code: number, body: unknown) => void;
type Body = (req: http.IncomingMessage) => Promise<any>;
type H = (req: http.IncomingMessage, res: http.ServerResponse, c: { userId: string }, m: RegExpMatchArray) => Promise<void>;

/** What the two older switches answer when asked to turn on without a consent in force. */
export const NEEDS_CONSENT = "Accept the data terms on the Data page first.";
/** The older switches (POST /api/me/training, /api/coach/teach) may always turn off; on needs a consent in force. */
export async function mayOptIn(userId: string): Promise<boolean> {
  return hasConsent(userId);
}

/** The calls that need no sign-in. Returns true when it answered. Limited per IP (limits.verify_per_min). */
export async function receiptsPublic(req: http.IncomingMessage, res: http.ServerResponse, pathname: string, json: Json, body: Body): Promise<boolean> {
  const verify = req.method === "POST" && pathname === "/api/verify";
  const terms = req.method === "GET" ? pathname.match(/^\/api\/terms\/(tos|privacy)\/([A-Za-z0-9._-]{1,40})$/) : null;
  if (!verify && !terms) return false;
  if (!allow(clientIp(req), "verify", Number(await config("limits.verify_per_min")))) {
    res.setHeader("retry-after", "10");
    json(res, 429, { error: "Too many checks at once. Wait a few seconds." });
    return true;
  }
  if (terms) {
    const t = await termsVersion(terms[1]!, terms[2]!);
    if (!t) { json(res, 404, { error: "not found" }); return true; }
    // served byte for byte: sha256 of this body is the hash receipts carry
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    res.end(t.body);
    return true;
  }
  const max = Number(await config("receipts.verify_max_hashes"));
  const parsed = z.object({ hashes: z.array(z.string().max(100)).min(1) }).safeParse(await body(req));
  if (!parsed.success) { json(res, 400, { error: "Send { hashes: [...] } with at least one hash." }); return true; }
  if (parsed.data.hashes.length > max) { json(res, 400, { error: `At most ${max} hashes in one check.` }); return true; }
  json(res, 200, { results: await verifyHashes(parsed.data.hashes) });
  return true;
}

export function receiptRoutes(json: Json, body: Body): [string, RegExp, H][] {
  const guard = (h: H): H => async (req, res, c, m) => {
    try { await h(req, res, c, m); } catch (e) {
      if (!(e instanceof ConsentError)) throw e;
      json(res, e.code, { error: e.message });
    }
  };
  return [
    ["GET", /^\/api\/consent$/, async (_q, res, c) => { json(res, 200, await consentState(c.userId)); }],
    ["POST", /^\/api\/consent\/accept$/, guard(async (req, res, c) => {
      const b = z.object({ tos_version: z.string().min(1).max(40), privacy_version: z.string().min(1).max(40) }).parse(await body(req));
      await acceptConsent(c.userId, b.tos_version, b.privacy_version);
      json(res, 200, await consentState(c.userId));
    })],
    ["POST", /^\/api\/consent\/withdraw$/, guard(async (_q, res, c) => {
      const w = await withdrawConsent(c.userId);
      json(res, 200, { ...(await consentState(c.userId)), receiptsMarked: w.receipts });
    })],
    ["GET", /^\/api\/receipts$/, async (req, res, c) => {
      const url = new URL(req.url ?? "/", "http://x");
      const limit = Number(url.searchParams.get("limit"));
      json(res, 200, await listReceipts(c.userId, { before: url.searchParams.get("before"), limit: Number.isInteger(limit) && limit > 0 ? limit : undefined }));
    }],
  ];
}
