// Request limits, the usage ledger with the provider's listed prices, the daily cap, and config edits with audit.
import { test, expect, beforeAll } from "vitest";
import { q, one, config, setConfig } from "@tome/db";
import { adminNames, allow, applyAdminEnv, recordUsage, usageToday } from "../src/ops.ts";
import { clientIp } from "../src/access-routes.ts";

let userId = "";
beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("run with TOME_DATABASE_URL=postgres:///tome_test");
  userId = (await one<{ id: string }>("insert into users (username) values ('ops_test') on conflict (username) do update set username = excluded.username returning id"))!.id;
  await q("delete from llm_usage where user_id = $1", [userId]);
});

test("token bucket: a burst up to the limit, then refused, then refilled with time", () => {
  const t0 = 1_000_000;
  for (let i = 0; i < 5; i++) expect(allow("u1", "chat", 5, t0)).toBe(true);
  expect(allow("u1", "chat", 5, t0)).toBe(false);
  expect(allow("u2", "chat", 5, t0)).toBe(true);
  expect(allow("u1", "chat", 5, t0 + 12_000)).toBe(true);
  expect(allow("u1", "chat", 5, t0 + 12_000)).toBe(false);
});

test("usage is priced from the provider's list, the cap trips, config edits are audited", async () => {
  await recordUsage(userId, "anthropic/claude-opus-5.5", "chat", { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 2000 });
  const row = await one<any>("select * from llm_usage where user_id = $1", [userId]);
  expect(row.calls).toBe(1);
  expect(Number(row.output_tokens)).toBe(500);
  expect(Number(row.cost_usd)).toBeGreaterThan(0);
  await recordUsage(userId, "no-such/model", "chat", { input_tokens: 10, output_tokens: 10 });
  const unknown = await one<any>("select cost_usd from llm_usage where user_id = $1 and model = 'no-such/model'", [userId]);
  expect(unknown.cost_usd).toBeNull();
  expect((await usageToday(userId)).over).toBe(false);
  const cap = await config<number>("limits.llm_daily_usd");
  try {
    await setConfig("limits.llm_daily_usd", 0.000001, userId);
    expect((await usageToday(userId)).over).toBe(true);
  } finally {
    await setConfig("limits.llm_daily_usd", cap, userId);
  }
  const audit = await q("select old_value, new_value from config_audit where key = 'limits.llm_daily_usd' and by_user = $1 order by id desc limit 2", [userId]);
  expect(audit.length).toBe(2);
  await expect(setConfig("no.such.key", 1, userId)).rejects.toThrow(/does not exist/);
});

test("the shared daily cap stops everyone once all users together reach it", async () => {
  const other = (await one<{ id: string }>("insert into users (username) values ('ops_test_b') on conflict (username) do update set username = excluded.username returning id"))!.id;
  const shared = await config<number>("limits.llm_global_daily_usd");
  try {
    await setConfig("limits.llm_global_daily_usd", 0, userId);
    expect((await usageToday(other)).over).toBe(false); // 0 = off
    await setConfig("limits.llm_global_daily_usd", 0.000001, userId);
    const u = await usageToday(other); // other spent nothing; ops_test's spend counts for everyone
    expect(u.over).toBe(true);
    expect(u.global).toBe(true);
    expect(u.spentUsd).toBe(0);
  } finally {
    await setConfig("limits.llm_global_daily_usd", shared, userId);
  }
});

test("TOME_ADMIN names admins by Privy user id as well as username", async () => {
  const did = `did:privy:opstest${Date.now()}`;
  const id = (await one<{ id: string }>("insert into users (privy_did) values ($1) returning id", [did]))!.id;
  const before = process.env.TOME_ADMIN;
  try {
    process.env.TOME_ADMIN = `someone_else, ${did}`;
    expect(adminNames()).toEqual(["someone_else", did]);
    await applyAdminEnv();
    expect((await one<{ is_admin: boolean }>("select is_admin from users where id = $1", [id]))!.is_admin).toBe(true);
  } finally {
    process.env.TOME_ADMIN = before;
    await q("delete from users where id = $1", [id]);
  }
});

test("per-IP limits read the proxy's forwarded address only from a trusted proxy", () => {
  const req = (peer: string, fwd?: string) => ({ socket: { remoteAddress: peer }, headers: fwd ? { "x-forwarded-for": fwd } : {} }) as any;
  const before = process.env.TOME_TRUSTED_PROXY;
  try {
    delete process.env.TOME_TRUSTED_PROXY;
    expect(clientIp(req("127.0.0.1", "9.9.9.9"))).toBe("9.9.9.9");
    expect(clientIp(req("172.18.0.1", "9.9.9.9"))).toBe("172.18.0.1"); // not trusted yet
    expect(clientIp(req("5.5.5.5", "9.9.9.9"))).toBe("5.5.5.5"); // a client cannot pick its own address
    process.env.TOME_TRUSTED_PROXY = "172.";
    expect(clientIp(req("::ffff:172.18.0.1", "1.1.1.1, 9.9.9.9"))).toBe("9.9.9.9"); // the hop the proxy added
    expect(clientIp(req("5.5.5.5", "9.9.9.9"))).toBe("5.5.5.5");
  } finally {
    if (before === undefined) delete process.env.TOME_TRUSTED_PROXY;
    else process.env.TOME_TRUSTED_PROXY = before;
  }
});
