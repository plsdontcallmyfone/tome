// A linked X account (migration 0038), for the public leaderboard.
//   GET  /api/me/x            {configured, linked, username, public}
//   POST /api/me/x/link       read the caller's Privy user with the app secret and store the X account linked there
//   POST /api/me/x/public     {public}: show the handle on the leaderboard or not (default off)
//   POST /api/me/x/unlink     forget it here (the web app also unlinks it at Privy)
//
// The handle is never taken from the client: the web app links X through Privy (linkTwitter), then asks this
// server to look. The server fetches GET https://auth.privy.io/api/v1/users/<did> with basic auth app id : app
// secret and the privy-app-id header, and stores the `twitter_oauth` account's subject and username. A caller
// that came in with a tome access token (the extension) has no Privy user and is told to use the web app.
// PRIVY_APP_SECRET comes from the environment or ~/.config/tome/privy.env and is never logged or returned.
import fs from "node:fs";
import os from "node:os";
import http from "node:http";
import { z } from "zod";
import { q, one, config } from "@tome/db";
import { allow } from "./ops.ts";
import { PRIVY_APP_ID, type Caller } from "./auth.ts";

type Json = (res: http.ServerResponse, code: number, body: unknown) => void;
type Body = (req: http.IncomingMessage, max?: number) => Promise<any>;
type H = (req: http.IncomingMessage, res: http.ServerResponse, c: Caller, m: RegExpMatchArray) => Promise<void>;

export const PRIVY_API = process.env.TOME_PRIVY_API ?? "https://auth.privy.io";
export const NOT_SET_UP = "Connecting X is not set up on this server yet.";
export const USE_WEB = "Connect X from the web app, signed in with your tome account.";
export const NO_X = "No X account is linked to your sign-in yet. Connect X first.";
export const X_TAKEN = "That X account is already connected to another tome account.";
export const PRIVY_DOWN = "Could not reach the sign-in service. Try again in a moment.";

function appSecret(): string | undefined {
  if (process.env.PRIVY_APP_SECRET) return process.env.PRIVY_APP_SECRET;
  const f = process.env.TOME_PRIVY_ENV ?? `${os.homedir()}/.config/tome/privy.env`;
  if (!fs.existsSync(f)) return undefined;
  for (const l of fs.readFileSync(f, "utf8").split("\n")) {
    const m = l.match(/^\s*PRIVY_APP_SECRET\s*=\s*["']?([^"'\s]+)/);
    if (m) return m[1];
  }
  return undefined;
}

export class XError extends Error { constructor(public code: number, message: string) { super(message); } }

/** The X account Privy has linked to this Privy user, or null. Throws XError when Privy cannot be asked. */
export async function privyTwitter(did: string): Promise<{ subject: string; username: string } | null> {
  const id = process.env.PRIVY_APP_ID ?? PRIVY_APP_ID, secret = appSecret();
  if (!id || !secret) throw new XError(503, NOT_SET_UP);
  let r: Response;
  try {
    r = await fetch(`${PRIVY_API}/api/v1/users/${encodeURIComponent(did)}`, {
      headers: { authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`, "privy-app-id": id },
      signal: AbortSignal.timeout(8000),
    });
  } catch { throw new XError(502, PRIVY_DOWN); }
  if (!r.ok) throw new XError(502, PRIVY_DOWN);
  const u: any = await r.json().catch(() => null);
  const acc = (Array.isArray(u?.linked_accounts) ? u.linked_accounts : []).find((a: any) => a?.type === "twitter_oauth");
  if (!acc || typeof acc.subject !== "string" || typeof acc.username !== "string") return null;
  const username = acc.username.replace(/^@/, "");
  if (!/^[A-Za-z0-9_]{1,15}$/.test(username) || !/^[0-9A-Za-z_-]{1,64}$/.test(acc.subject)) return null;
  return { subject: acc.subject, username };
}

/** Read the caller's X account from Privy and store it. */
export async function linkX(c: Caller): Promise<{ username: string; public: boolean }> {
  if (!c.privyDid || c.tokenId) throw new XError(400, USE_WEB);
  const x = await privyTwitter(c.privyDid);
  if (!x) throw new XError(404, NO_X);
  try {
    const row = await one<{ x_username: string; x_public: boolean }>(
      `update users set x_subject = $2, x_username = $3,
              x_linked_at = case when x_subject is distinct from $2 then now() else x_linked_at end,
              x_public = case when x_subject is distinct from $2 then false else x_public end
        where id = $1 returning x_username, x_public`, [c.userId, x.subject, x.username]);
    return { username: row!.x_username, public: row!.x_public };
  } catch (e: any) {
    if (e?.code === "23505") throw new XError(409, X_TAKEN);
    throw e;
  }
}

export async function xState(userId: string) {
  const u = await one<{ x_username: string | null; x_public: boolean }>("select x_username, x_public from users where id = $1", [userId]);
  return { configured: Boolean((process.env.PRIVY_APP_ID ?? PRIVY_APP_ID) && appSecret()), linked: Boolean(u?.x_username), username: u?.x_username ?? null, public: Boolean(u?.x_username && u?.x_public) };
}

export function xRoutes(json: Json, body: Body): [string, RegExp, H][] {
  const limited = async (c: Caller, res: http.ServerResponse) => {
    if (allow(c.userId, "xlink", Number(await config("limits.x_link_per_min")))) return false;
    res.setHeader("retry-after", "10");
    json(res, 429, { error: "Too many tries at once. Wait a few seconds." });
    return true;
  };
  return [
    ["GET", /^\/api\/me\/x$/, async (_q, res, c) => { json(res, 200, await xState(c.userId)); }],
    ["POST", /^\/api\/me\/x\/link$/, async (_q, res, c) => {
      if (await limited(c, res)) return;
      try { await linkX(c); json(res, 200, await xState(c.userId)); }
      catch (e) { if (e instanceof XError) return json(res, e.code, { error: e.message }); throw e; }
    }],
    ["POST", /^\/api\/me\/x\/public$/, async (req, res, c) => {
      if (await limited(c, res)) return;
      const p = z.object({ public: z.boolean() }).safeParse(await body(req));
      if (!p.success) return json(res, 400, { error: "Send public: true or false." });
      const row = await one("update users set x_public = $2 where id = $1 and x_username is not null returning id", [c.userId, p.data.public]);
      if (!row && p.data.public) return json(res, 409, { error: NO_X });
      json(res, 200, await xState(c.userId));
    }],
    ["POST", /^\/api\/me\/x\/unlink$/, async (_q, res, c) => {
      if (await limited(c, res)) return;
      await q("update users set x_subject = null, x_username = null, x_public = false, x_linked_at = null where id = $1", [c.userId]);
      json(res, 200, await xState(c.userId));
    }],
  ];
}
