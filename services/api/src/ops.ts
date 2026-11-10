// Operations: request limits, a per-user ledger of model usage with a daily spend cap, admins, and the
// admin routes (config with an audit trail, usage, health). Limits and the cap are config values.
import http from "node:http";
import { z } from "zod";
import { q, one, config, setConfig } from "@tome/db";

// ---- request limits: one token bucket per user and class, refilled per minute

const buckets = new Map<string, { tokens: number; at: number }>();
/**
 * True when the call may go ahead. `perMin` comes from config (limits.chat_per_min, limits.api_per_min;
 * limits.connect_per_min for the sign-in calls made before there is a user and limits.verify_per_min for
 * the public receipt check, both keyed by IP).
 */
export function allow(userId: string, kind: "chat" | "api" | "connect" | "verify" | "keys", perMin: number, now = Date.now()): boolean {
  const k = `${kind}:${userId}`;
  const b = buckets.get(k) ?? { tokens: perMin, at: now };
  b.tokens = Math.min(perMin, b.tokens + ((now - b.at) / 60_000) * perMin);
  b.at = now;
  buckets.set(k, b);
  if (b.tokens < 1) return false;
  b.tokens -= 1;
  return true;
}

let limitsAt = 0;
let limits = { chat: 12, api: 240 };
/** The two per-minute limits, re-read from config every 30 s. */
export async function requestLimits() {
  if (Date.now() - limitsAt > 30_000) {
    limits = { chat: Number(await config("limits.chat_per_min")), api: Number(await config("limits.api_per_min")) };
    limitsAt = Date.now();
  }
  return limits;
}

// ---- model prices: the provider's own list (OpenRouter), never a number typed in here

type Price = { input: number; output: number; cacheRead: number | null };
let prices: Map<string, Price> | null = null;
let pricesAt = 0;
async function priceOf(model: string): Promise<Price | null> {
  if (!prices || Date.now() - pricesAt > 6 * 3600_000) {
    try {
      const r = await fetch("https://openrouter.ai/api/v1/models", { signal: AbortSignal.timeout(10_000) });
      const j = (await r.json()) as { data: { id: string; pricing: Record<string, string> }[] };
      prices = new Map(j.data.map((m) => [m.id, { input: Number(m.pricing.prompt), output: Number(m.pricing.completion), cacheRead: m.pricing.input_cache_read ? Number(m.pricing.input_cache_read) : null }]));
      pricesAt = Date.now();
    } catch {
      prices ??= new Map();
    }
  }
  // direct Anthropic ids (claude-opus-5-5) map to the listed id (anthropic/claude-opus-5.5)
  return prices.get(model) ?? prices.get("anthropic/" + model.replace(/-(\d+)-(\d+)$/, "-$1.$2")) ?? null;
}

export interface Usage { input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }

/** Add one model call to the user's ledger. Cost stays null when the provider lists no price for the model. */
export async function recordUsage(userId: string, model: string, purpose: string, u: Usage): Promise<void> {
  const cached = u.cache_read_input_tokens ?? 0;
  const input = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
  const output = u.output_tokens ?? 0;
  const p = await priceOf(model);
  const cost = p ? input * p.input + cached * (p.cacheRead ?? p.input) + output * p.output : null;
  await q(
    `insert into llm_usage (user_id, day, model, purpose, calls, input_tokens, cached_tokens, output_tokens, cost_usd)
     values ($1, (now() at time zone 'utc')::date, $2, $3, 1, $4, $5, $6, $7)
     on conflict (user_id, day, model, purpose) do update set calls = llm_usage.calls + 1,
       input_tokens = llm_usage.input_tokens + excluded.input_tokens, cached_tokens = llm_usage.cached_tokens + excluded.cached_tokens,
       output_tokens = llm_usage.output_tokens + excluded.output_tokens,
       cost_usd = case when excluded.cost_usd is null then llm_usage.cost_usd else coalesce(llm_usage.cost_usd, 0) + excluded.cost_usd end`,
    [userId, model, purpose, input, cached, output, cost],
  );
}

export async function usageToday(userId: string): Promise<{ spentUsd: number; capUsd: number; over: boolean }> {
  const r = await one<{ s: string | null }>("select sum(cost_usd) as s from llm_usage where user_id = $1 and day = (now() at time zone 'utc')::date", [userId]);
  const capUsd = Number(await config("limits.llm_daily_usd"));
  const spentUsd = Number(r?.s ?? 0);
  return { spentUsd, capUsd, over: spentUsd >= capUsd };
}

// ---- admins

/** TOME_ADMIN names the first admin: a username or a sign-in address. Applied at start. */
export async function applyAdminEnv(): Promise<void> {
  const who = process.env.TOME_ADMIN;
  if (!who) return;
  await q("update users set is_admin = true where username = $1 or sol_login = $1", [who]);
}
export async function isAdmin(userId: string): Promise<boolean> {
  return Boolean((await one<{ is_admin: boolean }>("select is_admin from users where id = $1", [userId]))?.is_admin);
}

type Json = (res: http.ServerResponse, code: number, body: unknown) => void;
type H = (req: http.IncomingMessage, res: http.ServerResponse, c: { userId: string }, m: RegExpMatchArray) => Promise<void>;

export function opsRoutes(json: Json, body: (req: http.IncomingMessage) => Promise<any>, health: () => Record<string, unknown>) {
  const admin = (h: H): H => async (req, res, c, m) => {
    if (!(await isAdmin(c.userId))) return json(res, 403, { error: "admins only" });
    return h(req, res, c, m);
  };
  const r: [string, RegExp, H][] = [
    ["GET", /^\/api\/me\/usage$/, async (_q, res, c) => {
      const rows = await q("select day, model, purpose, calls, input_tokens, cached_tokens, output_tokens, cost_usd from llm_usage where user_id = $1 and day > (now() at time zone 'utc')::date - 30 order by day desc, model", [c.userId]);
      json(res, 200, { today: await usageToday(c.userId), rows });
    }],
    ["GET", /^\/api\/admin\/config$/, admin(async (_q, res) => {
      json(res, 200, { config: await q("select key, value, updated_at, updated_by from config order by key"), audit: await q("select a.key, a.old_value, a.new_value, a.at, u.username from config_audit a left join users u on u.id = a.by_user order by a.at desc limit 100") });
    })],
    ["POST", /^\/api\/admin\/config$/, admin(async (req, res, c) => {
      const b = z.object({ key: z.string().min(1).max(100), value: z.unknown() }).parse(await body(req));
      if (b.value === undefined) return json(res, 400, { error: "value is required" });
      // a value keeps its JSON type, so a fee cannot silently become a string
      const cur = await one<{ value: unknown }>("select value from config where key = $1", [b.key]);
      if (!cur) return json(res, 404, { error: "no such key" });
      const kind = (v: unknown) => (Array.isArray(v) ? "array" : v === null ? "null" : typeof v);
      if (kind(cur.value) !== kind(b.value)) return json(res, 400, { error: `${b.key} is a ${kind(cur.value)}; got a ${kind(b.value)}` });
      await setConfig(b.key, b.value, c.userId);
      limitsAt = 0;
      json(res, 200, { ok: true });
    })],
    ["GET", /^\/api\/admin\/usage$/, admin(async (_q, res) => {
      json(res, 200, {
        byDay: await q("select day, sum(calls)::int as calls, sum(input_tokens)::bigint as input_tokens, sum(output_tokens)::bigint as output_tokens, sum(cost_usd) as cost_usd from llm_usage where day > (now() at time zone 'utc')::date - 30 group by day order by day desc"),
        byUser: await q("select u.id, coalesce(u.username, u.sol_login, u.privy_did) as who, sum(l.calls)::int as calls, sum(l.cost_usd) as cost_usd from llm_usage l join users u on u.id = l.user_id where l.day > (now() at time zone 'utc')::date - 30 group by u.id order by sum(l.cost_usd) desc nulls last limit 100"),
      });
    })],
    ["GET", /^\/api\/admin\/health$/, admin(async (_q, res) => {
      const counts = await one("select (select count(*) from users)::int as users, (select count(*) from strategies where status = 'running')::int as running_strategies, (select count(*) from positions where closed_at is null)::int as open_positions, (select count(*) from ideas)::int as ideas");
      json(res, 200, { ...health(), counts });
    })],
  ];
  return r;
}
