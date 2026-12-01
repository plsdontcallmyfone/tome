// Who is calling. A tome access token first (a connected browser or an access key, access-routes.ts),
// then a Privy access token (Google sign-in on the web) verified against Privy's JWKS.
// Local dev without a Privy app: TOME_DEV_AUTH=1 and an `x-tome-user` header naming the user; the
// server binds to 127.0.0.1 so this is never reachable from outside the machine.
import fs from "node:fs";
import os from "node:os";
import type { IncomingMessage } from "node:http";
import { createRemoteJWKSet } from "jose";
import { verifyAccessToken } from "@privy-io/node";
import { one } from "@tome/db";
import { verifyAccessToken as verifyTomeToken, TOKEN_PREFIX } from "./access-routes.ts";
import { adminNames } from "./ops.ts";

function privyEnv(): { appId?: string } {
  const f = process.env.TOME_PRIVY_ENV ?? `${os.homedir()}/.config/tome/privy.env`;
  const out: Record<string, string> = {};
  if (fs.existsSync(f)) for (const l of fs.readFileSync(f, "utf8").split("\n")) {
    const m = l.match(/^\s*([A-Z_]+)\s*=\s*["']?([^"'\s]+)/);
    if (m) out[m[1]!] = m[2]!;
  }
  return { appId: process.env.PRIVY_APP_ID ?? out.PRIVY_APP_ID };
}

export const PRIVY_APP_ID = privyEnv().appId;
const jwks = PRIVY_APP_ID ? createRemoteJWKSet(new URL(`https://api.privy.io/v1/apps/${PRIVY_APP_ID}/jwks.json`), { timeoutDuration: 5000 }) : null;

/** tokenId is set when the caller came in with a tome access token rather than a web sign-in. */
export interface Caller { userId: string; privyDid: string | null; tokenId?: string }

export async function authenticate(req: IncomingMessage): Promise<Caller | null> {
  const h = req.headers.authorization;
  // a tome access token is opaque and looked up; an unknown or revoked one is refused outright
  if (h?.startsWith(`Bearer ${TOKEN_PREFIX}`)) {
    const t = await verifyTomeToken(h.slice(7));
    return t ? { userId: t.userId, privyDid: null, tokenId: t.tokenId } : null;
  }
  if (h?.startsWith("Bearer ") && jwks && PRIVY_APP_ID) {
    try {
      const claims: any = await verifyAccessToken({ access_token: h.slice(7), app_id: PRIVY_APP_ID, verification_key: jwks } as any);
      const did = String(claims.user_id);
      const u = await one<{ id: string }>(
        "insert into users (privy_did) values ($1) on conflict (privy_did) do update set privy_did = excluded.privy_did returning id",
        [did],
      );
      if (adminNames().includes(did)) await one("update users set is_admin = true where id = $1 and not is_admin returning id", [u!.id]);
      return { userId: u!.id, privyDid: did };
    } catch {
      return null;
    }
  }
  const dev = req.headers["x-tome-user"];
  if (process.env.TOME_DEV_AUTH === "1" && typeof dev === "string" && /^[a-z0-9_]{2,24}$/.test(dev)) {
    const u = await one<{ id: string }>(
      "insert into users (username) values ($1) on conflict (username) do update set username = excluded.username returning id",
      [dev],
    );
    return { userId: u!.id, privyDid: null };
  }
  return null;
}
