// Consent, receipts and the public verify call through a real API process (its own port, tome_test, every
// loop off): what a signed-out caller can read, what the older switches now refuse, and that nothing
// private leaves through the public answers.
// Run: TOME_DATABASE_URL=postgres:///tome_test npx vitest run test/receipts.it.test.ts
import { test, expect, beforeAll, afterAll } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// the API process and this file must derive the same ids, from a throwaway secret (never the real one)
process.env.TOME_RECEIPT_SECRET_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tome-receipts-")), "receipt-secret");

import { q, one, config, setConfig } from "@tome/db";
import { issueReceipt, updateReceipt, anchorPending, solanaAnchor, anonId, sha256Hex, metadataRoot, verifySolanaProof } from "@tome/receipts";

const PORT = 12234;
const BASE = `http://127.0.0.1:${PORT}`;
const stamp = Date.now().toString(36);
const NAME = `rcp_${stamp}`.slice(0, 24), OTHER = `rcq_${stamp}`.slice(0, 24);
let api: ChildProcess;
let userId = "", otherId = "", ip = 0;

async function call(who: string | null, method: string, route: string, body?: unknown, from?: string): Promise<{ status: number; json: any; text: string; headers: Headers }> {
  const headers: Record<string, string> = { "content-type": "application/json", "x-forwarded-for": from ?? `10.7.${Math.floor(++ip / 250)}.${ip % 250}` };
  if (who) headers["x-tome-user"] = who;
  const r = await fetch(BASE + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* the terms route answers with plain text */ }
  return { status: r.status, json, text, headers: r.headers };
}
const hash = (s: string) => sha256Hex(`${s}-${stamp}`);

beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.endsWith("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
  api = spawn("npx", ["tsx", "src/server.ts"], {
    cwd: path.join(import.meta.dirname, ".."),
    env: { ...process.env, TOME_API_PORT: String(PORT), TOME_DEV_AUTH: "1", TOME_ENGINE: "0", TOME_IDEAS: "0", TOME_COACH: "0", TOME_AGENTS: "0", TOME_SETTLE: "0", TOME_TELEGRAM: "0", TOME_RECEIPTS: "0" },
    stdio: "ignore",
  });
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`${BASE}/api/health`)).ok) break; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
    if (i === 119) throw new Error("the API did not start");
  }
  userId = (await call(NAME, "GET", "/api/me")).json.user.id;
  otherId = (await call(OTHER, "GET", "/api/me")).json.user.id;
}, 90_000);
afterAll(async () => { api?.kill(); });

test("consent state before anything: the draft terms in force, no consent", async () => {
  expect((await call(null, "GET", "/api/consent")).status).toBe(401);
  const r = await call(NAME, "GET", "/api/consent");
  expect(r.status).toBe(200);
  expect(r.json.consent).toBeNull();
  expect(r.json.current).toBe(false);
  for (const k of ["tos", "privacy"]) {
    expect(r.json.terms[k]).toMatchObject({ version: "draft-1", draft: true });
    expect(r.json.terms[k].hash).toBe(`sha256:${sha256Hex(r.json.terms[k].body)}`);
  }
});

test("the terms text is public and hashes to the hash receipts carry", async () => {
  const s = (await call(NAME, "GET", "/api/consent")).json;
  for (const k of ["tos", "privacy"] as const) {
    const r = await call(null, "GET", `/api/terms/${k}/draft-1`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toMatch(/text\/plain/);
    expect(`sha256:${sha256Hex(r.text)}`).toBe(s.terms[k].hash);
  }
  expect((await call(null, "GET", "/api/terms/tos/draft-9")).status).toBe(404);
});

test("the older switches refuse to turn on without a consent, and can always turn off", async () => {
  const on1 = await call(NAME, "POST", "/api/me/training", { optIn: true });
  expect(on1.status).toBe(409);
  expect(on1.json.error).toMatch(/Data page/);
  const on2 = await call(NAME, "POST", "/api/coach/teach", { on: true });
  expect(on2.status).toBe(409);
  expect(on2.json.error).toMatch(/Data page/);
  expect(await one("select training_opt_in, teach_opt_in from users where id = $1", [userId])).toEqual({ training_opt_in: false, teach_opt_in: false });
  expect((await call(NAME, "POST", "/api/me/training", { optIn: false })).status).toBe(200);
  expect((await call(NAME, "POST", "/api/coach/teach", { on: false })).status).toBe(200);
});

test("accept needs the versions in force; it turns both switches on, and they can then be flipped", async () => {
  expect((await call(NAME, "POST", "/api/consent/accept", { tos_version: "draft-0", privacy_version: "draft-1" })).status).toBe(409);
  expect((await call(NAME, "POST", "/api/consent/accept", {})).status).toBe(400);
  const r = await call(NAME, "POST", "/api/consent/accept", { tos_version: "draft-1", privacy_version: "draft-1" });
  expect(r.status).toBe(200);
  expect(r.json.current).toBe(true);
  expect(r.json.consent).toMatchObject({ active: true, tos_version: "draft-1", privacy_version: "draft-1", withdrawn_at: null });
  expect(await one("select training_opt_in, teach_opt_in from users where id = $1", [userId])).toEqual({ training_opt_in: true, teach_opt_in: true });
  expect((await call(NAME, "GET", "/api/me")).json.user.training_opt_in).toBe(true);
  // with a consent in force the older switches work both ways
  expect((await call(NAME, "POST", "/api/me/training", { optIn: false })).status).toBe(200);
  expect((await call(NAME, "POST", "/api/me/training", { optIn: true })).status).toBe(200);
  expect((await call(NAME, "POST", "/api/coach/teach", { on: true })).json).toEqual({ teach: true });
  // a new chat copies the switch, as before
  const c = await one<{ train: boolean }>("insert into chats (user_id, train) select id, training_opt_in from users where id = $1 returning train", [userId]);
  expect(c!.train).toBe(true);
});

test("my receipts: only the caller's, with real counts", async () => {
  expect((await call(null, "GET", "/api/receipts")).status).toBe(401);
  expect((await call(NAME, "GET", "/api/receipts")).json).toMatchObject({ receipts: [], total: 0, counts: {}, next: null });
  await issueReceipt({ kind: "idea", recordId: `i1-${stamp}`, contentSha256: hash("i1"), sizeBytes: 300, userId, payload: { source: "saved" } });
  await issueReceipt({ kind: "idea", recordId: `i2-${stamp}`, contentSha256: hash("i2"), sizeBytes: 310, userId, payload: { source: "chat" } });
  await issueReceipt({ kind: "trade", recordId: `t1-${stamp}`, contentSha256: hash("t1"), sizeBytes: 32, userId, payload: { venue: "hyperliquid", network: "mainnet" } });
  // the other user never consented: nothing can be issued for them
  expect(await issueReceipt({ kind: "idea", recordId: `o1-${stamp}`, contentSha256: hash("o1"), sizeBytes: 1, userId: otherId })).toBeNull();
  const r = (await call(NAME, "GET", "/api/receipts")).json;
  expect(r.total).toBe(3);
  expect(r.counts).toEqual({ idea: 2, trade: 1 });
  expect(r.waiting).toBe(3);
  expect(r.receipts.map((x: any) => x.kind).sort()).toEqual(["idea", "idea", "trade"]);
  expect(r.receipts[0].anchors).toEqual([]);
  expect(r.receipts[0].last_event.reason).toBe("registered");
  const page = (await call(NAME, "GET", "/api/receipts?limit=2")).json;
  expect(page.receipts).toHaveLength(2);
  expect(page.next).not.toBeNull();
  expect((await call(NAME, "GET", `/api/receipts?limit=2&before=${encodeURIComponent(page.next)}`)).json.receipts).toHaveLength(1);
  expect((await call(OTHER, "GET", "/api/receipts")).json.total).toBe(0);
});

test("verify needs no sign-in and returns nothing private", async () => {
  const ids = (await q<{ id: string }>("select id from data_receipts where user_id = $1", [userId])).map((r) => r.id);
  await anchorPending([solanaAnchor(async () => ({ tx: `fakesig${crypto.randomBytes(6).toString("hex")}`, slot: 1 }))], () => {}, ids);
  const r = await call(null, "POST", "/api/verify", { hashes: [hash("i1"), `sha256:${hash("t1")}`, hash("nothing-here"), "zzz"] });
  expect(r.status).toBe(200);
  const res = r.json.results;
  expect(res.map((x: any) => x.found)).toEqual([true, true, false, false]);
  const rec = res[0].receipts[0];
  expect(rec).toMatchObject({ kind: "idea", anon_id: anonId(userId), content_sha256: hash("i1"), withdrawn: false });
  expect(rec.consent).toMatchObject({ tos_version: "draft-1", privacy_policy_version: "draft-1" });
  expect(rec.events.map((e: any) => [e.seq, e.reason])).toEqual([[0, "registered"]]);
  expect(rec.events[0].occurred_at).toBeTruthy();
  expect(rec.anchors).toHaveLength(1);
  expect(rec.anchors[0]).toMatchObject({ anchor: "solana", seq: 0 });
  expect(rec.anchors[0].explorer_url).toBe(`https://explorer.solana.com/tx/${rec.anchors[0].ref}?cluster=devnet`);
  // a verifier can redo the maths: the receipt's root from its own text, and the path to the memo's root
  expect(metadataRoot(rec.metadata)).toBe(rec.metadata_root);
  expect(verifySolanaProof(rec.metadata_root, rec.anchors[0].proof)).toBe(true);
  expect(res[1].receipts[0].kind).toBe("trade");
  // nothing that identifies the user or the record, and no content
  const text = r.text;
  for (const secret of [userId, NAME, `i1-${stamp}`, `t1-${stamp}`, ...ids]) expect(text).not.toContain(secret);
  expect(text).not.toMatch(/user_id|username|source_record_id|"id"/);
  expect(Object.keys(rec).sort()).toEqual(["anchors", "anon_id", "consent", "content_sha256", "created_at", "events", "kind", "metadata", "metadata_root", "withdrawn"]);
  expect(Object.keys(rec.metadata).sort()).toEqual(["app", "contributor", "file", "provider_payload", "schema_version", "timestamps"]);
  expect(Object.keys(rec.metadata.contributor).sort()).toEqual(["anon_id", "consent"]);
});

test("verify takes at most the configured number of hashes and is limited per address", async () => {
  const max = Number(await config("receipts.verify_max_hashes"));
  expect(max).toBe(500);
  const many = Array.from({ length: max + 1 }, (_, i) => sha256Hex(`many-${i}`));
  const over = await call(null, "POST", "/api/verify", { hashes: many });
  expect(over.status).toBe(400);
  expect(over.json.error).toMatch(/At most 500/);
  expect((await call(null, "POST", "/api/verify", { hashes: many.slice(0, max) })).status).toBe(200);
  expect((await call(null, "POST", "/api/verify", { hashes: [] })).status).toBe(400);
  expect((await call(null, "POST", "/api/verify", { nope: 1 })).status).toBe(400);
  const perMin = await config("limits.verify_per_min");
  await setConfig("limits.verify_per_min", 2, null);
  try {
    const from = "10.99.0.1";
    const codes = [];
    for (let i = 0; i < 4; i++) codes.push((await call(null, "POST", "/api/verify", { hashes: [hash("i1")] }, from)).status);
    expect(codes.slice(0, 2)).toEqual([200, 200]);
    expect(codes).toContain(429);
    expect((await call(null, "POST", "/api/verify", { hashes: [hash("i1")] }, "10.99.0.2")).status).toBe(200); // another address is not held back
  } finally { await setConfig("limits.verify_per_min", perMin, null); }
});

test("withdraw marks every receipt, turns the switches off and blocks new receipts and the switches", async () => {
  const w = await call(NAME, "POST", "/api/consent/withdraw", {});
  expect(w.status).toBe(200);
  expect(w.json.receiptsMarked).toBe(3);
  expect(w.json.consent.active).toBe(false);
  expect(w.json.consent.withdrawn_at).toBeTruthy();
  expect(await one("select training_opt_in, teach_opt_in from users where id = $1", [userId])).toEqual({ training_opt_in: false, teach_opt_in: false });
  expect((await one<{ n: number }>("select count(*)::int as n from chats where user_id = $1 and train", [userId]))!.n).toBe(0);
  const rows = (await call(NAME, "GET", "/api/receipts")).json.receipts;
  expect(rows).toHaveLength(3);
  for (const r of rows) {
    expect(r.withdrawn).toBe(true);
    expect(r.seq).toBe(1);
    expect(r.last_event.reason).toBe("consent_withdrawn");
    expect(r.anchors[0].current).toBe(false); // the withdrawn event is not anchored yet
  }
  const v = (await call(null, "POST", "/api/verify", { hashes: [hash("i2")] })).json.results[0].receipts[0];
  expect(v.withdrawn).toBe(true);
  expect(v.events.map((e: any) => e.reason)).toEqual(["registered", "consent_withdrawn"]);
  expect(await issueReceipt({ kind: "idea", recordId: `i3-${stamp}`, contentSha256: hash("i3"), sizeBytes: 1, userId })).toBeNull();
  expect((await call(NAME, "POST", "/api/me/training", { optIn: true })).status).toBe(409);
  expect((await call(NAME, "POST", "/api/coach/teach", { on: true })).status).toBe(409);
  expect((await call(NAME, "POST", "/api/consent/withdraw", {})).status).toBe(409);
  // accepting again works and starts a new consent; the old receipts stay marked
  const again = await call(NAME, "POST", "/api/consent/accept", { tos_version: "draft-1", privacy_version: "draft-1" });
  expect(again.json.consent).toMatchObject({ active: true, withdrawn_at: null });
  expect((await one<{ n: number }>("select count(*)::int as n from consents where user_id = $1", [userId]))!.n).toBe(2);
  expect((await call(NAME, "GET", "/api/receipts")).json.receipts.every((r: any) => r.withdrawn)).toBe(true);
  const fresh = await issueReceipt({ kind: "idea", recordId: `i4-${stamp}`, contentSha256: hash("i4"), sizeBytes: 1, userId });
  expect(fresh!.created).toBe(true);
  expect(await updateReceipt(fresh!.id, "payment_credited")).not.toBeNull();
});
