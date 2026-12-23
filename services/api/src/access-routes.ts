// Access tokens and the connect-this-browser flow (docs/KEYS.md N3).
// A token is "tome_" + 32 random bytes (base64url). Only its sha256 is stored, so a token is shown once
// and can be revoked but never read back. Two kinds: 'browser' (made when a signed-in web user approves
// an extension's connect request) and 'key' (made on the Keys page and pasted into the extension).
// TTLs and limits are config: auth.connect_ttl_secs, auth.max_access_keys, auth.token_touch_secs,
// limits.connect_per_min.
import http from "node:http";
import crypto from "node:crypto";
import { z } from "zod";
import { q, one, config } from "@tome/db";
import { allow } from "./ops.ts";

export const TOKEN_PREFIX = "tome_";
export const sha256Hex = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
export const newToken = () => TOKEN_PREFIX + crypto.randomBytes(32).toString("base64url");

/** The user behind an access token, or null when it is unknown or revoked. Notes the use now and then. */
export async function verifyAccessToken(token: string): Promise<{ userId: string; tokenId: string } | null> {
  if (!token.startsWith(TOKEN_PREFIX)) return null;
  const t = await one<{ id: string; user_id: string; stale: boolean }>(
    `select id, user_id, (last_used_at is null or last_used_at < now() - make_interval(secs => $2)) as stale
     from access_tokens where token_hash = $1 and revoked_at is null`,
    [sha256Hex(token), Number(await config("auth.token_touch_secs"))],
  );
  if (!t) return null;
  if (t.stale) await q("update access_tokens set last_used_at = now() where id = $1", [t.id]);
  return { userId: t.user_id, tokenId: t.id };
}

// no I, L, O, 0 or 1: the code is read off one screen and compared with another
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
function newCode(): string {
  let s = "";
  for (let i = 0; i < 6; i++) s += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return s;
}

/** "Chrome on macOS" from a user agent; just enough for the user to tell their browsers apart. */
export function browserLabel(ua: string | undefined): string {
  const u = ua ?? "";
  const browser = /Edg\//.test(u) ? "Edge" : /OPR\//.test(u) ? "Opera" : /Firefox\//.test(u) ? "Firefox" : /Chrome\//.test(u) ? "Chrome" : /Safari\//.test(u) ? "Safari" : "Browser";
  const os = /Android/.test(u) ? "Android" : /iPhone|iPad/.test(u) ? "iOS" : /Mac OS X|Macintosh/.test(u) ? "macOS" : /Windows/.test(u) ? "Windows" : /CrOS/.test(u) ? "ChromeOS" : /Linux/.test(u) ? "Linux" : null;
  return os ? `${browser} on ${os}` : browser;
}

/** A name to show for a user: the username, else a short id (the server stores no email). */
export async function displayName(userId: string): Promise<string> {
  const u = await one<{ username: string | null; display_name: string | null }>("select username, display_name from users where id = $1", [userId]);
  return u?.display_name ?? u?.username ?? `user ${userId.slice(0, 8)}`;
}

const ttlSecs = async () => Number(await config("auth.connect_ttl_secs"));
const Challenge = z.string().regex(/^[0-9a-f]{64}$/);

export class AccessError extends Error {
  constructor(public code: number, message: string) { super(message); }
}

/** Step 1, from the extension: register the hash of its secret, get the short code to show. */
export async function connectStart(challenge: string): Promise<{ code: string }> {
  await q("delete from browser_connects where created_at < now() - interval '1 day'");
  const row = await one<{ code: string }>(
    `insert into browser_connects (challenge, code) values ($1, $2)
     on conflict (challenge) do update set challenge = excluded.challenge returning code`,
    [challenge, newCode()],
  );
  return { code: row!.code };
}

type ConnectRow = { code: string; approved_at: Date | null; claimed_at: Date | null; fresh: boolean };
const connectRow = async (challenge: string) => one<ConnectRow>(
  "select code, approved_at, claimed_at, created_at > now() - make_interval(secs => $2) as fresh from browser_connects where challenge = $1",
  [challenge, await ttlSecs()],
);

/**
 * What the web page shows: the code and where the request stands. A challenge the server has never seen
 * reads as expired with no code, so the page has one plain message for both.
 */
export async function connectInfo(challenge: string): Promise<{ code: string | null; status: "pending" | "approved" | "expired" }> {
  const r = await connectRow(challenge);
  if (!r) return { code: null, status: "expired" };
  const status = r.claimed_at ? "approved" : !r.fresh ? "expired" : r.approved_at ? "approved" : "pending";
  return { code: r.code, status };
}

/** Step 3, from the signed-in web user: let that browser in. Only while pending and inside the TTL. */
export async function connectApprove(challenge: string, userId: string): Promise<void> {
  const done = await one(
    `update browser_connects set user_id = $2, approved_at = now()
     where challenge = $1 and approved_at is null and created_at > now() - make_interval(secs => $3) returning challenge`,
    [challenge, userId, await ttlSecs()],
  );
  if (done) return;
  const r = await connectRow(challenge);
  if (!r) throw new AccessError(404, "This connect request is not known. Press Connect in the extension again.");
  if (r.approved_at) throw new AccessError(409, "This connect request was already approved.");
  throw new AccessError(410, "This connect request expired. Press Connect in the extension again.");
}

/** Step 4, from the extension: present the secret. Returns the token once, null while waiting. */
export async function connectClaim(verifier: string, userAgent: string | undefined): Promise<{ token: string; who: string } | null> {
  const challenge = sha256Hex(verifier);
  const token = newToken();
  // one statement: the claim mark and the token row happen together, and only for the first caller
  const made = await one<{ user_id: string }>(
    `with c as (
       update browser_connects set claimed_at = now()
       where challenge = $1 and approved_at is not null and claimed_at is null and created_at > now() - make_interval(secs => $4)
       returning user_id
     )
     insert into access_tokens (user_id, kind, label, token_hash) select user_id, 'browser', $2, $3 from c returning user_id`,
    [challenge, browserLabel(userAgent), sha256Hex(token), await ttlSecs()],
  );
  if (made) return { token, who: await displayName(made.user_id) };
  const r = await connectRow(challenge);
  if (!r) throw new AccessError(410, "This connect request is not known. Press Connect again.");
  if (r.claimed_at) throw new AccessError(410, "This connect request was already used. Press Connect again.");
  if (!r.fresh) throw new AccessError(410, "This connect request expired. Press Connect again.");
  return null;
}

/** Make an access key. The token is returned here and never again. */
export async function createAccessKey(userId: string, label: string): Promise<{ id: string; token: string }> {
  const max = Number(await config("auth.max_access_keys"));
  const token = newToken();
  const row = await one<{ id: string }>(
    `insert into access_tokens (user_id, kind, label, token_hash)
     select $1, 'key', $2, $3
     where (select count(*) from access_tokens where user_id = $1 and kind = 'key' and revoked_at is null) < $4
     returning id`,
    [userId, label, sha256Hex(token), max],
  );
  if (!row) throw new AccessError(400, `You already have ${max} access keys. Revoke one to make another.`);
  return { id: row.id, token };
}

export const listAccess = (userId: string) => q<{ id: string; kind: "browser" | "key"; label: string; created_at: Date; last_used_at: Date | null }>(
  "select id, kind, label, created_at, last_used_at from access_tokens where user_id = $1 and revoked_at is null order by created_at desc",
  [userId],
);

export async function revokeAccess(userId: string, id: string): Promise<boolean> {
  return Boolean(await one("update access_tokens set revoked_at = now() where id = $1 and user_id = $2 and revoked_at is null returning id", [id, userId]));
}

// ---- routes

type Json = (res: http.ServerResponse, code: number, body: unknown) => void;
type Body = (req: http.IncomingMessage) => Promise<any>;
type H = (req: http.IncomingMessage, res: http.ServerResponse, c: { userId: string; tokenId?: string }, m: RegExpMatchArray) => Promise<void>;

/**
 * The caller's address for the per-IP limit. Behind the reverse proxy it is the hop the proxy added. The proxy is
 * trusted when it connects from this machine, or from an address starting with one of the comma-separated
 * prefixes in TOME_TRUSTED_PROXY (under docker compose the host's proxy arrives from the bridge gateway, e.g.
 * "172."; only safe while the API port is bound to localhost, as deploy/compose.yml does).
 */
export function clientIp(req: http.IncomingMessage): string {
  const peer = (req.socket?.remoteAddress ?? "unknown").replace(/^::ffff:/, "");
  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && trustedProxy(peer)) return fwd.split(",").pop()!.trim() || peer;
  return peer;
}
function trustedProxy(peer: string): boolean {
  if (/^(::1|127\.)/.test(peer)) return true;
  return (process.env.TOME_TRUSTED_PROXY ?? "").split(",").map((s) => s.trim()).some((p) => p && peer.startsWith(p));
}

/**
 * The two calls the extension makes before it has a token. Returns true when it answered.
 * Both count against one per-IP bucket (config limits.connect_per_min).
 */
export async function accessPublic(req: http.IncomingMessage, res: http.ServerResponse, pathname: string, json: Json, body: Body): Promise<boolean> {
  const start = pathname === "/api/auth/connect/start", claim = pathname === "/api/auth/connect/claim";
  if (req.method !== "POST" || (!start && !claim)) return false;
  if (!allow(clientIp(req), "connect", Number(await config("limits.connect_per_min")))) {
    res.setHeader("retry-after", "10");
    json(res, 429, { error: "Too many connect attempts. Wait a few seconds." });
    return true;
  }
  try {
    if (start) {
      const { challenge } = z.object({ challenge: Challenge }).parse(await body(req));
      json(res, 200, await connectStart(challenge));
    } else {
      const { verifier } = z.object({ verifier: z.string().min(16).max(200) }).parse(await body(req));
      const done = await connectClaim(verifier, req.headers["user-agent"]);
      if (done) json(res, 200, done); else json(res, 202, { pending: true });
    }
  } catch (e) {
    if (!(e instanceof AccessError)) throw e;
    json(res, e.code, { error: e.message });
  }
  return true;
}

/** Signed-in routes: approve a connect request, and the Keys page. */
export function accessRoutes(json: Json, body: Body): [string, RegExp, H][] {
  const guard = (h: H): H => async (req, res, c, m) => {
    try { await h(req, res, c, m); } catch (e) {
      if (!(e instanceof AccessError)) throw e;
      json(res, e.code, { error: e.message });
    }
  };
  // a token cannot make more tokens: letting a browser in and making keys needs the web sign-in itself,
  // so a leaked token cannot outlive its own revocation
  const webOnly = (h: H): H => async (req, res, c, m) => {
    if (c.tokenId) return json(res, 403, { error: "Sign in on the tome website to do this; an access key or connected browser cannot." });
    return h(req, res, c, m);
  };
  return [
    ["GET", /^\/api\/auth\/connect\/info$/, guard(async (req, res) => {
      const challenge = Challenge.safeParse(new URL(req.url ?? "/", "http://x").searchParams.get("c"));
      json(res, 200, challenge.success ? await connectInfo(challenge.data) : { code: null, status: "expired" });
    })],
    ["POST", /^\/api\/auth\/connect\/approve$/, guard(webOnly(async (req, res, c) => {
      const { challenge } = z.object({ challenge: Challenge }).parse(await body(req));
      await connectApprove(challenge, c.userId);
      json(res, 200, { ok: true });
    }))],
    ["GET", /^\/api\/access$/, guard(async (_q, res, c) => {
      json(res, 200, { tokens: await listAccess(c.userId), maxKeys: Number(await config("auth.max_access_keys")) });
    })],
    ["POST", /^\/api\/access$/, guard(webOnly(async (req, res, c) => {
      const { label } = z.object({ label: z.string().trim().min(1).max(60) }).parse(await body(req));
      json(res, 200, await createAccessKey(c.userId, label));
    }))],
    ["POST", /^\/api\/access\/([0-9a-f-]{36})\/revoke$/, guard(async (_q, res, c, m) => {
      if (!(await revokeAccess(c.userId, m[1]!))) throw new AccessError(404, "No such key.");
      json(res, 200, { ok: true });
    })],
  ];
}
