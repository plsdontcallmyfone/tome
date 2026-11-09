// Sign in with a wallet: the extension signs a short text with its Solana key (ed25519), the server checks
// the signature, the one-time nonce and the expiry, and returns tome's own session token (HS256, 30 days).
// The proven address goes in users.sol_login (unique), never in the self-reported sol_address.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import { q, one } from "@tome/db";

const NONCE_TTL_MS = 10 * 60_000;

/** The session secret: TOME_AUTH_SECRET, else ~/.config/tome/auth.env (created on first use, mode 600). */
function secret(): Uint8Array {
  if (process.env.TOME_AUTH_SECRET) return new TextEncoder().encode(process.env.TOME_AUTH_SECRET);
  const f = process.env.TOME_AUTH_ENV ?? path.join(os.homedir(), ".config/tome/auth.env");
  if (fs.existsSync(f)) {
    const m = fs.readFileSync(f, "utf8").match(/^TOME_AUTH_SECRET=(\S+)/m);
    if (m) return new TextEncoder().encode(m[1]!);
  }
  const s = crypto.randomBytes(32).toString("hex");
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, `TOME_AUTH_SECRET=${s}\n`, { mode: 0o600 });
  return new TextEncoder().encode(s);
}
let key: Uint8Array | null = null;
const sessionKey = () => (key ??= secret());

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function base58Decode(s: string): Uint8Array {
  let n = 0n;
  for (const ch of s) {
    const i = B58.indexOf(ch);
    if (i < 0) throw new Error("not base58");
    n = n * 58n + BigInt(i);
  }
  const bytes: number[] = [];
  while (n > 0n) { bytes.unshift(Number(n & 0xffn)); n >>= 8n; }
  for (const ch of s) { if (ch !== "1") break; bytes.unshift(0); }
  return Uint8Array.from(bytes);
}

/** The exact text the wallet signs. The server rebuilds it from the parts, so nothing else can be slipped in. */
export function loginMessage(p: { address: string; nonce: string; issuedAt: string; expiresAt: string }): string {
  return [
    "tome wants you to sign in with your account:",
    p.address,
    "",
    "Sign in to tome. This does not move funds or approve anything.",
    "",
    `Nonce: ${p.nonce}`,
    `Issued At: ${p.issuedAt}`,
    `Expiration Time: ${p.expiresAt}`,
  ].join("\n");
}

export async function newNonce(): Promise<{ nonce: string; issuedAt: string; expiresAt: string }> {
  const nonce = crypto.randomBytes(16).toString("hex");
  const now = Date.now();
  await q("insert into auth_nonces (nonce) values ($1)", [nonce]);
  await q("delete from auth_nonces where created_at < now() - interval '1 day'");
  return { nonce, issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + NONCE_TTL_MS).toISOString() };
}

export function verifyEd25519(address: string, message: string, signatureB58: string): boolean {
  const pub = base58Decode(address);
  const sig = base58Decode(signatureB58);
  if (pub.length !== 32 || sig.length !== 64) return false;
  const spki = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(pub)]);
  const k = crypto.createPublicKey({ key: spki, format: "der", type: "spki" });
  return crypto.verify(null, Buffer.from(message, "utf8"), k, Buffer.from(sig));
}

export async function walletLogin(b: { address: string; nonce: string; issuedAt: string; expiresAt: string; signature: string }) {
  const n = await one<{ created_at: Date; used_at: Date | null }>("select created_at, used_at from auth_nonces where nonce = $1", [b.nonce]);
  if (!n || n.used_at) throw new Error("this sign-in request was already used or never issued; try again");
  if (Date.now() - new Date(n.created_at).getTime() > NONCE_TTL_MS || Date.parse(b.expiresAt) < Date.now()) throw new Error("this sign-in request expired; try again");
  if (Math.abs(Date.parse(b.issuedAt) - new Date(n.created_at).getTime()) > 60_000) throw new Error("sign-in time does not match");
  if (!verifyEd25519(b.address, loginMessage(b), b.signature)) throw new Error("signature does not match this address");
  // burn the nonce first; a replay of the same signature fails above
  const burned = await one("update auth_nonces set used_at = now() where nonce = $1 and used_at is null returning nonce", [b.nonce]);
  if (!burned) throw new Error("this sign-in request was already used");
  const u = await one<{ id: string }>(
    `insert into users (sol_login, sol_address) values ($1, $1)
     on conflict (sol_login) do update set sol_login = excluded.sol_login returning id`,
    [b.address],
  );
  const token = await new SignJWT({ addr: b.address }).setProtectedHeader({ alg: "HS256" }).setSubject(u!.id)
    .setAudience("tome").setIssuer("tome-api").setIssuedAt().setExpirationTime("30d").sign(sessionKey());
  return { token, userId: u!.id };
}

/** The user id in a tome session token, or null if it is not one of ours (or expired). */
export async function verifySession(token: string): Promise<string | null> {
  try {
    const { payload } = await jwtVerify(token, sessionKey(), { audience: "tome", issuer: "tome-api", algorithms: ["HS256"] });
    return typeof payload.sub === "string" ? payload.sub : null;
  } catch {
    return null;
  }
}
