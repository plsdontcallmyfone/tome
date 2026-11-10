// Connect-this-browser sign-in and access keys against tome_test, through the route handlers the way
// server.ts calls them, and through authenticate() for what a token then lets in.
import { test, expect, beforeAll, afterAll } from "vitest";
import crypto from "node:crypto";
import { q, one, config, setConfig } from "@tome/db";
import { accessRoutes, accessPublic, browserLabel } from "../src/access-routes.ts";
import { authenticate } from "../src/auth.ts";

const json = (res: any, code: number, body: unknown) => { res.code = code; res.body = body; };
const body = async (req: any) => req.payload ?? {};
const routes = accessRoutes(json, body);
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
const stamp = Date.now().toString(36);
let alice = "", bob = "", ip = 0;

/** A signed-in call. `tokenId` marks the caller as having come in with an access token. */
async function call(userId: string, method: string, path: string, payload?: unknown, tokenId?: string): Promise<{ code: number; body: any }> {
  const url = new URL(path, "http://x");
  for (const [m, re, h] of routes) {
    const match = url.pathname.match(re);
    if (m !== method || !match) continue;
    const res: any = {};
    await h({ url: path, payload, headers: {} } as any, res, { userId, tokenId }, match);
    return res;
  }
  throw new Error(`no route ${method} ${path}`);
}
/** A call from the extension before it has a token. Each test call comes from its own address unless told. */
async function pub(path: string, payload: unknown, from = `10.9.${Math.floor(++ip / 250)}.${ip % 250}`): Promise<{ code: number; body: any; headers: Record<string, string> }> {
  const res: any = { headers: {}, setHeader(k: string, v: string) { this.headers[k] = v; } };
  const handled = await accessPublic({ method: "POST", url: path, payload, headers: { "user-agent": UA }, socket: { remoteAddress: from } } as any, res, path, json, body);
  if (!handled) throw new Error(`not handled: ${path}`);
  return res;
}
const bearer = (token: string, extra: Record<string, string> = {}) => authenticate({ headers: { authorization: `Bearer ${token}`, ...extra } } as any);
function secret() {
  const verifier = crypto.randomBytes(32).toString("base64url");
  return { verifier, challenge: crypto.createHash("sha256").update(verifier).digest("hex") };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let ttl: unknown, maxKeys: unknown;
beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.endsWith("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
  const mk = async (n: string) => (await one<{ id: string }>("insert into users (username) values ($1) returning id", [n]))!.id;
  alice = await mk(`acc_a_${stamp}`);
  bob = await mk(`acc_b_${stamp}`);
  ttl = await config("auth.connect_ttl_secs");
  maxKeys = await config("auth.max_access_keys");
});
afterAll(async () => {
  await setConfig("auth.connect_ttl_secs", ttl, null);
  await setConfig("auth.max_access_keys", maxKeys, null);
});

test("connect: start, the page sees the same code, approve, claim once, the token signs in", async () => {
  const s = secret();
  const start = await pub("/api/auth/connect/start", { challenge: s.challenge });
  expect(start.code).toBe(200);
  expect(start.body.code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/);
  // asking again for the same challenge gives the same code, not a new request
  expect((await pub("/api/auth/connect/start", { challenge: s.challenge })).body.code).toBe(start.body.code);

  const info = await call(alice, "GET", `/api/auth/connect/info?c=${s.challenge}`);
  expect(info.body).toEqual({ code: start.body.code, status: "pending" });
  const waiting = await pub("/api/auth/connect/claim", { verifier: s.verifier });
  expect(waiting.code).toBe(202);
  expect(waiting.body).toEqual({ pending: true });

  expect((await call(alice, "POST", "/api/auth/connect/approve", { challenge: s.challenge })).body).toEqual({ ok: true });
  expect((await call(alice, "GET", `/api/auth/connect/info?c=${s.challenge}`)).body.status).toBe("approved");
  // a second approve, by anyone, changes nothing
  expect((await call(bob, "POST", "/api/auth/connect/approve", { challenge: s.challenge })).code).toBe(409);

  const claim = await pub("/api/auth/connect/claim", { verifier: s.verifier });
  expect(claim.code).toBe(200);
  expect(claim.body.token).toMatch(/^tome_[A-Za-z0-9_-]{43}$/);
  expect(claim.body.who).toBe(`acc_a_${stamp}`);
  const caller = await bearer(claim.body.token);
  expect(caller?.userId).toBe(alice);
  expect(caller?.tokenId).toBeTruthy();

  // stored hashed, labelled from the user agent, and noted as used
  const row = await one<any>("select kind, label, token_hash, last_used_at from access_tokens where id = $1", [caller!.tokenId]);
  expect(row.kind).toBe("browser");
  expect(row.label).toBe("Chrome on macOS");
  expect(row.token_hash).toBe(crypto.createHash("sha256").update(claim.body.token).digest("hex"));
  expect(row.last_used_at).not.toBeNull();

  // single use: the same secret cannot fetch a second token
  const again = await pub("/api/auth/connect/claim", { verifier: s.verifier });
  expect(again.code).toBe(410);
  expect(again.body.token).toBeUndefined();
  expect((await q("select 1 from access_tokens where user_id = $1 and kind = 'browser'", [alice])).length).toBe(1);
});

test("connect: a wrong secret gets nothing, and the real request is untouched", async () => {
  const s = secret();
  await pub("/api/auth/connect/start", { challenge: s.challenge });
  await call(alice, "POST", "/api/auth/connect/approve", { challenge: s.challenge });
  const wrong = await pub("/api/auth/connect/claim", { verifier: secret().verifier });
  expect(wrong.code).toBe(410);
  expect(wrong.body.token).toBeUndefined();
  // the challenge itself (what the web page URL carries) is not the secret
  expect((await pub("/api/auth/connect/claim", { verifier: s.challenge })).code).toBe(410);
  expect((await pub("/api/auth/connect/claim", { verifier: s.verifier })).code).toBe(200);
  // malformed input is refused before any lookup
  await expect(pub("/api/auth/connect/start", { challenge: "abc" })).rejects.toThrow();
  // a challenge the server never saw reads as expired, with no code
  expect((await call(alice, "GET", "/api/auth/connect/info?c=nope")).body).toEqual({ code: null, status: "expired" });
  expect((await call(alice, "GET", `/api/auth/connect/info?c=${secret().challenge}`)).body).toEqual({ code: null, status: "expired" });
  expect((await call(alice, "POST", "/api/auth/connect/approve", { challenge: secret().challenge })).code).toBe(404);
});

test("connect: the token belongs to whoever approved, whoever started it", async () => {
  const s = secret();
  await pub("/api/auth/connect/start", { challenge: s.challenge });
  await call(bob, "POST", "/api/auth/connect/approve", { challenge: s.challenge });
  const claim = await pub("/api/auth/connect/claim", { verifier: s.verifier });
  expect(claim.body.who).toBe(`acc_b_${stamp}`);
  expect((await bearer(claim.body.token))?.userId).toBe(bob);
});

test("connect: a request past the TTL cannot be approved or claimed", async () => {
  const pending = secret(), approved = secret();
  await pub("/api/auth/connect/start", { challenge: pending.challenge });
  await pub("/api/auth/connect/start", { challenge: approved.challenge });
  await call(alice, "POST", "/api/auth/connect/approve", { challenge: approved.challenge });
  await setConfig("auth.connect_ttl_secs", 1, null);
  try {
    await sleep(1300);
    expect((await call(alice, "GET", `/api/auth/connect/info?c=${pending.challenge}`)).body.status).toBe("expired");
    expect((await call(alice, "POST", "/api/auth/connect/approve", { challenge: pending.challenge })).code).toBe(410);
    expect((await pub("/api/auth/connect/claim", { verifier: pending.verifier })).code).toBe(410);
    // approved in time but never collected: also gone
    const late = await pub("/api/auth/connect/claim", { verifier: approved.verifier });
    expect(late.code).toBe(410);
    expect(late.body.token).toBeUndefined();
  } finally {
    await setConfig("auth.connect_ttl_secs", ttl, null);
  }
});

test("connect: start and claim share a per-IP limit", async () => {
  const perMin = Number(await config("limits.connect_per_min"));
  const from = "10.99.0.1";
  for (let i = 0; i < perMin; i++) expect((await pub("/api/auth/connect/claim", { verifier: "x".repeat(32) }, from)).code).toBe(410);
  const over = await pub("/api/auth/connect/start", { challenge: secret().challenge }, from);
  expect(over.code).toBe(429);
  expect(over.headers["retry-after"]).toBe("10");
  expect((await pub("/api/auth/connect/start", { challenge: secret().challenge }, "10.99.0.2")).code).toBe(200);
});

test("access keys: create shows the token once, list never does, revoke refuses the token", async () => {
  const made = await call(alice, "POST", "/api/access", { label: "  laptop  " });
  expect(made.code).toBe(200);
  expect(made.body.token).toMatch(/^tome_[A-Za-z0-9_-]{43}$/);
  expect((await bearer(made.body.token))?.userId).toBe(alice);

  const list = await call(alice, "GET", "/api/access");
  expect(list.body.maxKeys).toBe(Number(maxKeys));
  const mine = list.body.tokens.find((t: any) => t.id === made.body.id);
  expect(mine).toMatchObject({ kind: "key", label: "laptop" });
  expect(Object.keys(mine).sort()).toEqual(["created_at", "id", "kind", "label", "last_used_at"]);
  const hash = crypto.createHash("sha256").update(made.body.token).digest("hex");
  const text = JSON.stringify(list.body);
  expect(text).not.toContain(made.body.token);
  expect(text).not.toContain(made.body.token.slice(5));
  expect(text).not.toContain(hash);
  // connected browsers are in the same list
  expect(list.body.tokens.some((t: any) => t.kind === "browser")).toBe(true);

  // someone else's id is not yours to revoke, and they do not see it
  expect((await call(bob, "POST", `/api/access/${made.body.id}/revoke`)).code).toBe(404);
  expect((await call(bob, "GET", "/api/access")).body.tokens.some((t: any) => t.id === made.body.id)).toBe(false);
  expect((await bearer(made.body.token))?.userId).toBe(alice);

  expect((await call(alice, "POST", `/api/access/${made.body.id}/revoke`)).body).toEqual({ ok: true });
  expect(await bearer(made.body.token)).toBeNull();
  expect((await call(alice, "POST", `/api/access/${made.body.id}/revoke`)).code).toBe(404);
  expect((await call(alice, "GET", "/api/access")).body.tokens.some((t: any) => t.id === made.body.id)).toBe(false);
});

test("a revoked or made-up token is refused even when dev auth would let the header in", async () => {
  const prev = process.env.TOME_DEV_AUTH;
  process.env.TOME_DEV_AUTH = "1";
  try {
    const made = await call(bob, "POST", "/api/access", { label: "short lived" });
    await call(bob, "POST", `/api/access/${made.body.id}/revoke`);
    expect(await bearer(made.body.token, { "x-tome-user": `acc_b_${stamp}` })).toBeNull();
    expect(await bearer("tome_" + crypto.randomBytes(32).toString("base64url"))).toBeNull();
    expect(await bearer("tome_")).toBeNull();
  } finally {
    if (prev === undefined) delete process.env.TOME_DEV_AUTH; else process.env.TOME_DEV_AUTH = prev;
  }
});

test("access keys: the per-user maximum is enforced, and revoking frees a slot", async () => {
  const user = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`acc_m_${stamp}`]))!.id;
  await setConfig("auth.max_access_keys", 2, null);
  try {
    const a = await call(user, "POST", "/api/access", { label: "one" });
    expect((await call(user, "POST", "/api/access", { label: "two" })).code).toBe(200);
    const third = await call(user, "POST", "/api/access", { label: "three" });
    expect(third.code).toBe(400);
    expect(third.body.error).toMatch(/already have 2 access keys/);
    expect(third.body.token).toBeUndefined();
    await call(user, "POST", `/api/access/${a.body.id}/revoke`);
    expect((await call(user, "POST", "/api/access", { label: "three" })).code).toBe(200);
  } finally {
    await setConfig("auth.max_access_keys", maxKeys, null);
  }
  await expect(call(user, "POST", "/api/access", { label: "" })).rejects.toThrow();
  await expect(call(user, "POST", "/api/access", { label: "x".repeat(61) })).rejects.toThrow();
});

test("a token cannot mint more access: approve and create need the web sign-in", async () => {
  const made = await call(alice, "POST", "/api/access", { label: "no minting" });
  const caller = (await bearer(made.body.token))!;
  expect((await call(alice, "POST", "/api/access", { label: "child" }, caller.tokenId)).code).toBe(403);
  const s = secret();
  await pub("/api/auth/connect/start", { challenge: s.challenge });
  expect((await call(alice, "POST", "/api/auth/connect/approve", { challenge: s.challenge }, caller.tokenId)).code).toBe(403);
  expect((await pub("/api/auth/connect/claim", { verifier: s.verifier })).code).toBe(202);
  // it can still see the list and revoke
  expect((await call(alice, "GET", "/api/access", undefined, caller.tokenId)).code).toBe(200);
  expect((await call(alice, "POST", `/api/access/${made.body.id}/revoke`, undefined, caller.tokenId)).code).toBe(200);
});

test("browser labels from user agents", () => {
  expect(browserLabel(UA)).toBe("Chrome on macOS");
  expect(browserLabel("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0")).toBe("Edge on Windows");
  expect(browserLabel("Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0")).toBe("Firefox on Linux");
  expect(browserLabel(undefined)).toBe("Browser");
});
