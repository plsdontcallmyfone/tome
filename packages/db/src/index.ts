import pg from "pg";

/** A pooled connection, for work that runs in one transaction. */
export type DbClient = pg.PoolClient;

export const DATABASE_URL = process.env.TOME_DATABASE_URL ?? "postgres:///tome";

let pool: pg.Pool | null = null;
export function db(): pg.Pool {
  if (!pool) {
    pool = new pg.Pool({ connectionString: DATABASE_URL, max: 10 });
    // an idle connection the server drops (restart, full disk) must not crash the process: the pool
    // replaces it on the next query
    pool.on("error", (e) => console.error(`[db] idle connection lost: ${e.message}`));
  }
  return pool;
}

export async function q<T = any>(text: string, params: unknown[] = []): Promise<T[]> {
  const r = await db().query(text, params as any[]);
  return r.rows as T[];
}

export async function one<T = any>(text: string, params: unknown[] = []): Promise<T | null> {
  return (await q<T>(text, params))[0] ?? null;
}

/** Admin-editable configuration (fees, splits, thresholds). Never hardcode these in services. */
export async function config<T = unknown>(key: string): Promise<T> {
  const row = await one<{ value: T }>("select value from config where key = $1", [key]);
  if (!row) throw new Error(`config key "${key}" is not set`);
  return row.value;
}

/** Change a config value (admin API). The old and new values go to config_audit. */
export async function setConfig(key: string, value: unknown, byUser: string | null): Promise<void> {
  const c = await db().connect();
  try {
    await c.query("begin");
    const old = (await c.query("select value from config where key = $1 for update", [key])).rows[0];
    if (!old) throw new Error(`config key "${key}" does not exist`);
    await c.query("update config set value = $2, updated_at = now(), updated_by = $3 where key = $1", [key, JSON.stringify(value), byUser]);
    await c.query("insert into config_audit (key, old_value, new_value, by_user) values ($1,$2,$3,$4)", [key, JSON.stringify(old.value), JSON.stringify(value), byUser]);
    await c.query("commit");
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
  }
}
