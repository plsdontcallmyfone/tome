// What readers need from outside: http, the clock, admin-editable config, per-strategy cursors and the
// spend ledger. Real ones use Postgres; tests pass their own.
import fs from "node:fs";
import os from "node:os";
import { q, one, config } from "@tome/db";
import { cached } from "./cache.ts";

export interface Deps {
  fetch: typeof fetch;
  now(): number;
  /** config value under signals.<key> (seeded in migration 0008, admin-editable) */
  cfg<T = number>(key: string): Promise<T>;
  cursor: {
    get(scope: string, key: string): Promise<Record<string, any> | null>;
    set(scope: string, key: string, cursor: Record<string, any>): Promise<void>;
  };
  spend: {
    today(source: string): Promise<number>;
    add(source: string, usd: number): Promise<void>;
  };
  /** secrets are read at call time and never logged */
  secret(name: "apify" | "helius_mainnet" | "helius_devnet"): Promise<string | null>;
}

function envFile(path: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!fs.existsSync(path)) return out;
  for (const l of fs.readFileSync(path, "utf8").split("\n")) {
    const m = l.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*["']?([^"'\s]+)/);
    if (m) out[m[1]!] = m[2]!;
  }
  return out;
}

export const realDeps: Deps = {
  fetch: (...a) => fetch(...a),
  now: () => Date.now(),
  cfg: <T>(key: string) => cached(`cfg:${key}`, 60_000, () => config<T>(`signals.${key}`)),
  cursor: {
    async get(scope, key) {
      return (await one<{ cursor: Record<string, any> }>("select cursor from signal_state where scope = $1 and key = $2", [scope, key]))?.cursor ?? null;
    },
    async set(scope, key, cursor) {
      await q("insert into signal_state (scope, key, cursor) values ($1,$2,$3) on conflict (scope, key) do update set cursor = $3, updated_at = now()", [scope, key, JSON.stringify(cursor)]);
    },
  },
  spend: {
    async today(source) {
      return Number((await one<{ usd: string }>("select usd from signal_spend where day = (now() at time zone 'utc')::date and source = $1", [source]))?.usd ?? 0);
    },
    async add(source, usd) {
      await q("insert into signal_spend (day, source, usd, calls) values ((now() at time zone 'utc')::date, $1, $2, 1) on conflict (day, source) do update set usd = signal_spend.usd + $2, calls = signal_spend.calls + 1", [source, usd]);
    },
  },
  async secret(name) {
    if (name === "apify") {
      if (process.env.APIFY_TOKEN) return process.env.APIFY_TOKEN;
      const f = process.env.TOME_APIFY_TOKEN_FILE ?? `${os.homedir()}/.config/apify-token`;
      return fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim() || null : null;
    }
    const env = envFile(process.env.TOME_HELIUS_ENV ?? `${os.homedir()}/.config/instance/helius.env`);
    return (name === "helius_mainnet" ? process.env.HELIUS_MAINNET_RPC ?? env.HELIUS_MAINNET_RPC : process.env.HELIUS_DEVNET_RPC ?? env.HELIUS_DEVNET_RPC) ?? null;
  },
};

export interface ReadCtx {
  /** who is asking (the strategy id): its own cursor decides what counts as new. Absent for one-off reads. */
  scope?: string;
  signalId: string;
  deps: Deps;
  /** how long a read may wait on a slow source before answering "not ready" (the engine must not stall) */
  maxWaitMs: number;
}

/**
 * How many of `ids` this scope has not seen before. The first check only records what is there and
 * returns 0, so a strategy never fires on old items. Without a scope it returns null (the caller then
 * reports a window count and no state changes).
 */
export async function countNew(ctx: ReadCtx, ids: string[]): Promise<number | null> {
  return (await freshIds(ctx, ids))?.length ?? null;
}

/** countNew, but the ids themselves: which of `ids` this scope sees for the first time. */
export async function freshIds(ctx: ReadCtx, ids: string[]): Promise<string[] | null> {
  if (!ctx.scope) return null;
  const cur = await ctx.deps.cursor.get(ctx.scope, ctx.signalId);
  const seen = new Set<string>(cur?.seen ?? []);
  const fresh = cur ? ids.filter((i) => !seen.has(i)) : [];
  if (!cur || fresh.length > 0) {
    const keep = [...new Set([...ids, ...(cur?.seen ?? [])])].slice(0, 500);
    await ctx.deps.cursor.set(ctx.scope, ctx.signalId, { seen: keep, at: ctx.deps.now() });
  }
  return fresh;
}
