// Forward-only migrations: every file in ../migrations runs once, in name order, in a transaction.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { db } from "./index.ts";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "migrations");
const pool = db();
await pool.query("create table if not exists _migrations (name text primary key, ran_at timestamptz not null default now())");
const done = new Set((await pool.query("select name from _migrations")).rows.map((r) => r.name));
for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
  if (done.has(f)) continue;
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query(fs.readFileSync(path.join(dir, f), "utf8"));
    await c.query("insert into _migrations(name) values ($1)", [f]);
    await c.query("commit");
    console.log("ran", f);
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
  }
}
await pool.end();
