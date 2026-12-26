// The companion incentives program (docs/INCENTIVES.md, migration 0037).
//   public:    GET /api/incentives          the program as it stands: pool (null until the admin sets one), weights,
//                                           this week's window, how many people are counted, capture settings
//   signed in: GET /api/incentives/me       the caller's counted receipts this week, by kind, and their share so far
//              POST /api/contributions      one batch of companion activity (pointer samples, page research)
//
// A batch is accepted only while the caller's "Teach tome" consent is in force (else 409), only for a site in the
// list of sites the caller allowed the extension to see (sent by the extension; else 403), never with anything
// that looks like a key (400, the signer registry's refusal), and within the limits.contrib_* config rows. Each
// stored batch gets an `activity` receipt with no URL, pair or coordinate in it. There is no payout code here.
import http from "node:http";
import { z } from "zod";
import { q, one, config } from "@tome/db";
import { hasConsent, issueReceipt, canonicalJson, sha256Hex } from "@tome/receipts";
import { NO_KEYS, hasKeyMaterial } from "@tome/executor";
import { allow } from "./ops.ts";
import { clientIp } from "./access-routes.ts";

type Json = (res: http.ServerResponse, code: number, body: unknown) => void;
type Body = (req: http.IncomingMessage, max?: number) => Promise<any>;
type H = (req: http.IncomingMessage, res: http.ServerResponse, c: { userId: string }, m: RegExpMatchArray) => Promise<void>;

/** The receipt kinds a share is counted from, each weighted by incentives.weights.<kind>. */
export const COUNTED_KINDS = ["idea", "trade", "decision", "feedback", "activity"] as const;
/** What the element under the pointer was, as the extension classifies it in the page. */
export const OVER_KINDS = ["price", "chart", "order_form", "button", "link", "text", "other"] as const;

export const CONSENT_NEEDED = "Turn on Teach tome on the Data page first. Nothing is collected before that.";
export const NOT_ALLOWED = "That site is not one you allowed tome to see.";
export const PROGRAM_PAUSED = "Collection is paused for everyone right now.";

const num = async (key: string): Promise<number> => Number(await config(key));
async function maybe<T>(key: string): Promise<T | null> {
  try { return await config<T>(key); } catch { return null; }
}

/** This week's window: the newest start (incentives.week_starts, ISO weekday + hour, UTC) at or before now. */
export function weekWindow(starts: { weekday?: number; hour_utc?: number } | null, now = new Date()): { start: Date; end: Date } {
  const wd = Math.min(7, Math.max(1, Math.round(Number(starts?.weekday ?? 1))));
  const hr = Math.min(23, Math.max(0, Math.round(Number(starts?.hour_utc ?? 0))));
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hr));
  const iso = d.getUTCDay() === 0 ? 7 : d.getUTCDay();
  d.setUTCDate(d.getUTCDate() - ((iso - wd + 7) % 7));
  if (d > now) d.setUTCDate(d.getUTCDate() - 7);
  return { start: d, end: new Date(d.getTime() + 7 * 86_400_000) };
}

export async function weights(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const k of COUNTED_KINDS) {
    const v = await maybe<number>(`incentives.weights.${k}`);
    out[k] = Number.isFinite(Number(v)) && v !== null ? Math.max(0, Number(v)) : 0;
  }
  return out;
}

/** Receipts counted in a window, per user and kind. A receipt whose consent was withdrawn is not counted. */
export async function counted(start: Date, end: Date) {
  return q<{ user_id: string; kind: string; n: number }>(
    `select r.user_id, r.kind, count(*)::int as n from data_receipts r
      where r.created_at >= $1 and r.created_at < $2
        and not exists (select 1 from receipt_events e where e.receipt_id = r.id and e.reason = 'consent_withdrawn')
      group by r.user_id, r.kind`, [start, end]);
}

export async function programState(now = new Date()) {
  const [amount, currency, starts, w, enabled, sampleMs, flushSecs, maxPoints, maxPairs] = await Promise.all([
    maybe<number>("incentives.pool_amount"), maybe<string>("incentives.pool_currency"), maybe<{ weekday: number; hour_utc: number }>("incentives.week_starts"),
    weights(), maybe<boolean>("incentives.capture_enabled"), num("incentives.capture_sample_ms"), num("incentives.capture_flush_secs"),
    num("limits.contrib_max_points"), num("limits.contrib_max_pairs"),
  ]);
  const win = weekWindow(starts, now);
  const rows = await counted(win.start, win.end);
  const people = new Set(rows.filter((r) => (w[r.kind] ?? 0) > 0).map((r) => r.user_id));
  const pool = amount !== null && Number.isFinite(Number(amount)) && Number(amount) > 0 ? { amount: Number(amount), currency: currency ? String(currency) : null } : null;
  return {
    pool,
    weights: w,
    week: { start: win.start.toISOString(), end: win.end.toISOString(), contributors: people.size },
    capture: { enabled: enabled === true, sampleMs, flushSecs, maxPoints, maxPairs },
  };
}

export async function myStanding(userId: string, now = new Date()) {
  const starts = await maybe<{ weekday: number; hour_utc: number }>("incentives.week_starts");
  const win = weekWindow(starts, now);
  const w = await weights();
  const rows = await counted(win.start, win.end);
  const counts: Record<string, number> = Object.fromEntries(COUNTED_KINDS.map((k) => [k, 0]));
  let mine = 0, total = 0;
  for (const r of rows) {
    const p = r.n * (w[r.kind] ?? 0);
    total += p;
    if (r.user_id === userId) { mine += p; counts[r.kind] = (counts[r.kind] ?? 0) + r.n; }
  }
  return {
    consent: await hasConsent(userId),
    week: { start: win.start.toISOString(), end: win.end.toISOString() },
    counts,
    points: mine,
    totalPoints: total,
    // null while nobody has anything counted this week
    share: total > 0 ? mine / total : null,
  };
}

const ORIGIN = /^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/i;
const originOf = (s: string): string | null => {
  try { const u = new URL(s); return (u.protocol === "http:" || u.protocol === "https:") && ORIGIN.test(u.origin) ? u.origin : null; } catch { return null; }
};

async function batchSchema() {
  const [maxPoints, maxPairs, maxTitle] = await Promise.all([num("limits.contrib_max_points"), num("limits.contrib_max_pairs"), num("limits.contrib_max_title")]);
  return z.object({
    origin: z.string().max(300),
    allowedSites: z.array(z.string().max(300)).max(500),
    path: z.string().max(512).regex(/^\/[^?#\s]*$/),
    title: z.string().max(maxTitle).default(""),
    pairs: z.array(z.string().regex(/^\$?[A-Z0-9]{1,12}([/:-][A-Z0-9]{1,12})?$/)).max(maxPairs).default([]),
    dwellMs: z.number().int().min(0).max(3_600_000).default(0),
    pointer: z.array(z.object({
      t: z.number().int().min(0).max(3_600_000),
      x: z.number().min(0).max(1),
      y: z.number().min(0).max(1),
      over: z.enum(OVER_KINDS),
    }).strict()).max(maxPoints).default([]),
  }).strict();
}

class RouteError extends Error { constructor(public code: number, message: string) { super(message); } }

/** Store one batch and issue its receipt. Throws RouteError with a fixed sentence (never the request back). */
export async function acceptBatch(userId: string, raw: unknown): Promise<{ id: string; receipt: string }> {
  if (hasKeyMaterial(raw)) throw new RouteError(400, NO_KEYS);
  if ((await maybe<boolean>("incentives.capture_enabled")) !== true) throw new RouteError(409, PROGRAM_PAUSED);
  if (!(await hasConsent(userId))) throw new RouteError(409, CONSENT_NEEDED);
  const parsed = (await batchSchema()).safeParse(raw);
  if (!parsed.success) throw new RouteError(400, "That batch is not in the shape tome takes.");
  const b = parsed.data;
  const origin = originOf(b.origin);
  const allowed = new Set(b.allowedSites.map(originOf).filter(Boolean));
  if (!origin || origin !== b.origin || !allowed.has(origin)) throw new RouteError(403, NOT_ALLOWED);
  if (b.pointer.length === 0 && b.dwellMs === 0) throw new RouteError(400, "That batch has nothing in it to count.");
  const record = { origin, path: b.path, title: b.title, pairs: [...new Set(b.pairs)], dwellMs: b.dwellMs, pointer: b.pointer };
  const text = canonicalJson(record);
  // salted with values that never go public, so a public hash cannot be matched against a guessed page
  const hash = sha256Hex(`${userId}:${Date.now()}:${text}`);
  const row = await one<{ id: string }>(
    `insert into contributions (user_id, origin, path, title, pairs, dwell_ms, points, n_points, content_sha256)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
    [userId, origin, record.path, record.title, record.pairs, record.dwellMs, JSON.stringify(record.pointer), record.pointer.length, hash]);
  const issued = await issueReceipt({
    kind: "activity", recordId: row!.id, contentSha256: hash, sizeBytes: Buffer.byteLength(text), userId,
    payload: { source: "extension", pointer: record.pointer.length > 0, research: true },
  });
  if (!issued) {
    // the consent was withdrawn between the check and the receipt: keep nothing
    await q("delete from contributions where id = $1", [row!.id]);
    throw new RouteError(409, CONSENT_NEEDED);
  }
  await q("update contributions set receipt_id = $2 where id = $1", [row!.id, issued.id]);
  return { id: row!.id, receipt: issued.metadataRoot };
}

/** The public program state. Returns true when it answered. Limited per IP (limits.incentives_public_per_min). */
export async function incentivesPublic(req: http.IncomingMessage, res: http.ServerResponse, pathname: string, json: Json): Promise<boolean> {
  if (req.method !== "GET" || pathname !== "/api/incentives") return false;
  if (!allow(clientIp(req), "incentives", await num("limits.incentives_public_per_min"))) {
    res.setHeader("retry-after", "10");
    json(res, 429, { error: "Too many requests. Wait a few seconds." });
    return true;
  }
  json(res, 200, await programState());
  return true;
}

export function incentiveRoutes(json: Json, body: Body): [string, RegExp, H][] {
  return [
    ["GET", /^\/api\/incentives\/me$/, async (_q, res, c) => { json(res, 200, await myStanding(c.userId)); }],
    ["POST", /^\/api\/contributions$/, async (req, res, c) => {
      if (!allow(c.userId, "contrib", await num("limits.contrib_per_min"))) {
        res.setHeader("retry-after", "10");
        return json(res, 429, { error: "Too many batches at once. The companion will send it again." });
      }
      let raw: unknown;
      try { raw = await body(req, (await num("limits.contrib_max_body_kb")) * 1024); }
      catch (e) {
        if (e instanceof SyntaxError) return json(res, 400, { error: "That batch is not in the shape tome takes." });
        throw e; // too large: the server answers 413
      }
      try { json(res, 200, await acceptBatch(c.userId, raw)); }
      catch (e) { if (e instanceof RouteError) return json(res, e.code, { error: e.message }); throw e; }
    }],
  ];
}
