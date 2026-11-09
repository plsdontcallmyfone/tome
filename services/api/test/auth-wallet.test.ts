// Wallet sign-in against tome_test: a real ed25519 key signs the server's message; replays and wrong keys fail.
import { test, expect, beforeAll } from "vitest";
import crypto from "node:crypto";
import { one } from "@tome/db";

process.env.TOME_AUTH_SECRET ??= "test-secret-not-used-anywhere-else";
const { newNonce, walletLogin, verifySession, loginMessage, base58Decode } = await import("../src/auth-wallet.ts");

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function b58(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let s = "";
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; s = "1" + s; }
  return s;
}
function keypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(12);
  return { address: b58(raw), sign: (m: string) => b58(crypto.sign(null, Buffer.from(m), privateKey)) };
}

beforeAll(() => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("run with TOME_DATABASE_URL=postgres:///tome_test");
});

test("base58 round trip", () => {
  const k = keypair();
  expect(base58Decode(k.address).length).toBe(32);
});

test("sign in, then the same signature cannot be replayed", async () => {
  const k = keypair();
  const n = await newNonce();
  const signature = k.sign(loginMessage({ address: k.address, ...n }));
  const r = await walletLogin({ address: k.address, ...n, signature });
  expect(await verifySession(r.token)).toBe(r.userId);
  const u = await one<{ sol_login: string }>("select sol_login from users where id = $1", [r.userId]);
  expect(u!.sol_login).toBe(k.address);
  await expect(walletLogin({ address: k.address, ...n, signature })).rejects.toThrow(/already used/);
  // signing in again later lands in the same account
  const n2 = await newNonce();
  const r2 = await walletLogin({ address: k.address, ...n2, signature: k.sign(loginMessage({ address: k.address, ...n2 })) });
  expect(r2.userId).toBe(r.userId);
});

test("a signature from another key, or a changed message, is refused", async () => {
  const a = keypair(), b = keypair();
  const n = await newNonce();
  await expect(walletLogin({ address: a.address, ...n, signature: b.sign(loginMessage({ address: a.address, ...n })) })).rejects.toThrow(/does not match/);
  const n2 = await newNonce();
  const later = new Date(Date.parse(n2.expiresAt) + 3600_000).toISOString();
  await expect(walletLogin({ address: a.address, ...n2, expiresAt: later, signature: a.sign(loginMessage({ address: a.address, ...n2 })) })).rejects.toThrow(/does not match/);
  expect(await verifySession("not.a.token")).toBeNull();
});
