// The incentives program through a real API process (its own port, tome_test, every loop off): the public
// program state, companion batches (consent required, only allowed sites, no secrets, limits), the activity
// receipt they get, and the caller's weekly share.
// Run: TOME_DATABASE_URL=postgres:///tome_test TOME_SETTLE=0 TOME_AGENTS=0 npx vitest run test/incentives.it.test.ts
import { test, expect, beforeAll, afterAll } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.TOME_RECEIPT_SECRET_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tome-incentives-")), "receipt-secret");

import { q, one, config, setConfig } from "@tome/db";
import { weekWindow } from "../src/incentives-routes.ts";

const PORT = 12238;
const BASE = `http://127.0.0.1:${PORT}`;
const stamp = Date.now().toString(36);
const NAME = `inc_${stamp}`.slice(0, 24), OTHER = `inq_${stamp}`.slice(0, 24);
let api: ChildProcess;
let userId = "", otherId = "", ip = 0;
const saved: Record<string, unknown> = {};

async function call(who: string | null, method: string, route: string, body?: unknown, raw?: string) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-forwarded-for": `10.9.${Math.floor(++ip / 250)}.${ip % 250}` };
  if (who) headers["x-tome-user"] = who;
  const r = await fetch(BASE + route, { method, headers, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
  const text = await r.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json, text };
}
const SITE = "https://app.hyperliquid.xyz";
const batch = (over: Record<string, unknown> = {}) => ({
  origin: SITE, allowedSites: [SITE, "https://dexscreener.com"], path: "/trade/BTC", title: "BTC perp", pairs: ["BTC/USDC", "$SOL"], dwellMs: 12_000,
  pointer: [{ t: 0, x: 0.42, y: 0.31, over: "chart" }, { t: 250, x: 0.8, y: 0.6, over: "order_form" }, { t: 500, x: 0.5, y: 0.1, over: "price" }],
  ...over,
});
const accept = async (who: string) => {
  const s = (await call(who, "GET", "/api/consent")).json;
  return call(who, "POST", "/api/consent/accept", { tos_version: s.terms.tos.version, privacy_version: s.terms.privacy.version });
};

beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
  for (const k of ["incentives.pool_amount", "incentives.pool_currency", "limits.contrib_per_min", "limits.contrib_max_points", "limits.contrib_max_body_kb", "incentives.capture_enabled"]) saved[k] = await config(k);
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
  // the per-minute limit is tested on its own below; the other tests send more than the default allows
  await setConfig("limits.contrib_per_min", 1000, null);
  userId = (await call(NAME, "GET", "/api/me")).json.user.id;
  otherId = (await call(OTHER, "GET", "/api/me")).json.user.id;
}, 90_000);
afterAll(async () => {
  for (const [k, v] of Object.entries(saved)) await setConfig(k, v, null).catch(() => {});
  api?.kill();
});

test("the week starts on the configured weekday and hour, UTC", () => {
  const thu = new Date("2026-12-24T15:00:00Z"); // a Thursday
  expect(weekWindow({ weekday: 1, hour_utc: 0 }, thu)).toEqual({ start: new Date("2026-12-21T00:00:00Z"), end: new Date("2026-12-28T00:00:00Z") });
  expect(weekWindow({ weekday: 4, hour_utc: 16 }, thu).start).toEqual(new Date("2026-12-17T16:00:00Z"));
  expect(weekWindow({ weekday: 4, hour_utc: 15 }, thu).start).toEqual(new Date("2026-12-24T15:00:00Z"));
});

test("the public state shows no pool until the admin sets one, then the amount the config holds", async () => {
  await setConfig("incentives.pool_amount", null, null);
  await setConfig("incentives.pool_currency", null, null);
  const r = await call(null, "GET", "/api/incentives");
  expect(r.status).toBe(200);
  expect(r.json.pool).toBeNull();
  expect(Object.keys(r.json.weights).sort()).toEqual(["activity", "decision", "feedback", "idea", "trade"]);
  expect(r.json.weights.activity).toBe(Number(await config("incentives.weights.activity")));
  expect(new Date(r.json.week.end).getTime() - new Date(r.json.week.start).getTime()).toBe(7 * 86_400_000);
  expect(r.json.capture).toMatchObject({ enabled: true, sampleMs: Number(await config("incentives.capture_sample_ms")), flushSecs: Number(await config("incentives.capture_flush_secs")) });
  await setConfig("incentives.pool_amount", 2500, null);
  await setConfig("incentives.pool_currency", "USDC", null);
  expect((await call(null, "GET", "/api/incentives")).json.pool).toEqual({ amount: 2500, currency: "USDC" });
  await setConfig("incentives.pool_amount", null, null);
});

test("no batch before consent: 409, and nothing is stored", async () => {
  expect((await call(null, "POST", "/api/contributions", batch())).status).toBe(401);
  const r = await call(NAME, "POST", "/api/contributions", batch());
  expect(r.status).toBe(409);
  expect(r.json.error).toMatch(/Teach tome/);
  expect((await one<any>("select count(*)::int as n from contributions where user_id = $1", [userId])).n).toBe(0);
});

test("with consent, a batch from an allowed site is stored and gets an activity receipt with nothing private in it", async () => {
  expect((await accept(NAME)).status).toBe(200);
  const r = await call(NAME, "POST", "/api/contributions", batch());
  expect(r.status).toBe(200);
  expect(r.json.receipt).toMatch(/^sha256:[0-9a-f]{64}$/);
  const row = await one<any>("select * from contributions where id = $1", [r.json.id]);
  expect(row).toMatchObject({ user_id: userId, origin: SITE, path: "/trade/BTC", title: "BTC perp", dwell_ms: 12000, n_points: 3 });
  expect(row.pairs).toEqual(["BTC/USDC", "$SOL"]);
  const rec = await one<any>("select kind, metadata from data_receipts where id = $1", [row.receipt_id]);
  expect(rec.kind).toBe("activity");
  expect(rec.metadata.provider_payload).toEqual({ kind: "activity", schema: "tome-activity-v1", source: "extension", pointer: true, research: true });
  const text = JSON.stringify(rec.metadata);
  for (const s of ["hyperliquid", "/trade", "BTC", "SOL", "0.42", "chart", userId, NAME]) expect(text).not.toContain(s);
});

test("a site the user did not allow is refused, and so is an origin that does not match its own list", async () => {
  const a = await call(NAME, "POST", "/api/contributions", batch({ origin: "https://evil.example" }));
  expect(a.status).toBe(403);
  expect(a.json.error).toMatch(/not one you allowed/);
  expect((await call(NAME, "POST", "/api/contributions", batch({ allowedSites: [] }))).status).toBe(403);
  expect((await call(NAME, "POST", "/api/contributions", batch({ origin: `${SITE}/trade` }))).status).toBe(403);
  expect((await call(NAME, "POST", "/api/contributions", batch({ origin: "chrome://extensions", allowedSites: ["chrome://extensions"] }))).status).toBe(403);
});

test("anything that looks like a key is refused with the vault sentence, and never echoed", async () => {
  const hex = "ab".repeat(32);
  for (const b of [batch({ title: hex }), batch({ privateKey: "x" }), batch({ pairs: [hex] }), { ...batch(), secret: "hunter2" }]) {
    const r = await call(NAME, "POST", "/api/contributions", b);
    expect(r.status).toBe(400);
    expect(r.json.error).toBe("tome never accepts private keys. Keep the key in your device vault.");
    expect(r.text).not.toContain(hex);
  }
});

test("fields outside the shape, a query string in the path, keystrokes and bad samples are refused", async () => {
  for (const b of [
    batch({ path: "/trade?ref=me@example.com" }), batch({ path: "/x#frag" }), batch({ keys: "abc" }), batch({ text: "full page" }),
    batch({ pointer: [{ t: 0, x: 1.5, y: 0, over: "chart" }] }), batch({ pointer: [{ t: 0, x: 0.1, y: 0.1, over: "password" }] }),
    batch({ pointer: [{ t: 0, x: 0.1, y: 0.1, over: "chart", value: "typed" }] }), batch({ pairs: ["not a pair"] }), batch({ pointer: [], dwellMs: 0 }),
  ]) expect((await call(NAME, "POST", "/api/contributions", b)).status).toBe(400);
  expect((await call(NAME, "POST", "/api/contributions", undefined, "{not json")).status).toBe(400);
});

test("limits from config: samples per batch, body size and batches per minute", async () => {
  await setConfig("limits.contrib_max_points", 2, null);
  expect((await call(NAME, "POST", "/api/contributions", batch())).status).toBe(400);
  await setConfig("limits.contrib_max_points", saved["limits.contrib_max_points"], null);
  await setConfig("limits.contrib_max_body_kb", 8, null);
  const big = batch({ title: "x".repeat(100), pointer: Array.from({ length: 600 }, (_, i) => ({ t: i, x: 0.123456789, y: 0.987654321, over: "other" })) });
  const size = JSON.stringify(big).length;
  expect(size).toBeGreaterThan(Number(await config("limits.contrib_max_body_kb")) * 1024);
  expect((await call(NAME, "POST", "/api/contributions", big)).status).toBe(413);
  await setConfig("limits.contrib_max_body_kb", saved["limits.contrib_max_body_kb"], null);
  // a fresh user, so the earlier calls do not count against the bucket
  await setConfig("limits.contrib_per_min", 3, null);
  expect((await accept(OTHER)).status).toBe(200);
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await call(OTHER, "POST", "/api/contributions", batch())).status);
  expect(codes.slice(0, 3)).toEqual([200, 200, 200]);
  expect(codes.slice(3)).toEqual([429, 429]);
  await setConfig("limits.contrib_per_min", 1000, null);
});

test("the program's kill switch stops batches for everyone", async () => {
  await setConfig("incentives.capture_enabled", false, null);
  const r = await call(NAME, "POST", "/api/contributions", batch());
  expect(r.status).toBe(409);
  expect((await call(null, "GET", "/api/incentives")).json.capture.enabled).toBe(false);
  await setConfig("incentives.capture_enabled", true, null);
});

test("my standing: counted receipts this week by kind, and a share of everyone's weighted receipts", async () => {
  expect((await call(null, "GET", "/api/incentives/me")).status).toBe(401);
  const me = (await call(NAME, "GET", "/api/incentives/me")).json;
  expect(me.consent).toBe(true);
  expect(me.counts.activity).toBe(1);
  const w = Number(await config("incentives.weights.activity"));
  expect(me.points).toBe(w);
  // the share is computed from every counted receipt this week, the same way, straight from the database
  const rows = await q<any>(`select r.user_id, r.kind, count(*)::int as n from data_receipts r where r.created_at >= $1 and r.created_at < $2
    and not exists (select 1 from receipt_events e where e.receipt_id = r.id and e.reason = 'consent_withdrawn') group by 1, 2`, [me.week.start, me.week.end]);
  let total = 0;
  for (const r of rows) total += r.n * Number(await config(`incentives.weights.${r.kind}`).catch(() => 0));
  expect(me.totalPoints).toBeCloseTo(total, 6);
  expect(me.share).toBeCloseTo(w / total, 6);
  const other = (await call(OTHER, "GET", "/api/incentives/me")).json;
  expect(other.counts.activity).toBe(3);
  expect((await call(null, "GET", "/api/incentives")).json.week.contributors).toBeGreaterThanOrEqual(2);
});

test("withdrawing stops batches at once and takes this week's receipts out of the share", async () => {
  expect((await call(NAME, "POST", "/api/consent/withdraw")).status).toBe(200);
  expect((await call(NAME, "POST", "/api/contributions", batch())).status).toBe(409);
  const me = (await call(NAME, "GET", "/api/incentives/me")).json;
  expect(me.consent).toBe(false);
  expect(me.counts.activity).toBe(0);
  expect(me.points).toBe(0);
  void otherId;
});
