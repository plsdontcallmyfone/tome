import pg from "pg";

export const DATABASE_URL = process.env.TOME_DATABASE_URL ?? "postgres:///tome";

let pool: pg.Pool | null = null;
export function db(): pg.Pool {
  pool ??= new pg.Pool({ connectionString: DATABASE_URL, max: 10 });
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
