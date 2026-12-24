// A user closes their own position: practice closes at once; live becomes a close request a device signs.
import { beforeAll, expect, test } from "vitest";
import { one, q } from "@tome/db";
import { closeOwnPosition, tradeRoutes } from "../src/trade-routes.ts";

let userId = "", otherId = "", practiceAcct = "", liveAcct = "";
beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
  process.env.TOME_TELEGRAM_ENV = "/nonexistent/telegram.env";
  userId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`cp${Date.now()}`]))!.id;
  otherId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`co${Date.now()}`]))!.id;
  practiceAcct = (await one<{ id: string }>("insert into accounts (user_id, venue, network, address) values ($1,'hyperliquid','testnet','practice') returning id", [userId]))!.id;
  const addr = "0x" + "cd".repeat(20);
  const key = await one<{ id: string }>("insert into trade_keys (user_id, kind, label, network, address, location, enabled, proven_at) values ($1,'evm_pk','Close test key','hyperliquid:testnet',$2,'extension',true,now()) returning id", [userId, addr]);
  liveAcct = (await one<{ id: string }>("insert into accounts (user_id, venue, network, address, agent_address, trade_key_id) values ($1,'hyperliquid','testnet',$2,$2,$3) returning id", [userId, addr, key!.id]))!.id;
});

const pos = async (acct: string, mode: string) => (await one<{ id: string }>(
  "insert into positions (account_id, mode, venue, market, side, entry_px, size, margin_usd) values ($1,$2,'hyperliquid','ETH','long',3000,0.01,30) returning id", [acct, mode]))!.id;

test("practice: closes at once at the current price with its P&L", { timeout: 60000 }, async () => {
  const id = await pos(practiceAcct, "practice");
  const r = await closeOwnPosition(id, userId);
  expect(r.closed).toMatch(/closed ETH \(closed by you\)/);
  const row = await one<any>("select * from positions where id = $1", [id]);
  expect(row.closed_at).not.toBeNull();
  expect(Number(row.exit_px)).toBeGreaterThan(0);
});

test("live: a pending close request, nothing closed until a device signs", { timeout: 60000 }, async () => {
  const id = await pos(liveAcct, "live");
  const r = await closeOwnPosition(id, userId);
  expect(r.trade).toMatchObject({ kind: "close", status: "pending" });
  expect((await one<any>("select closed_at from positions where id = $1", [id])).closed_at).toBeNull();
});

test("another user's position, or one already closed, is refused", { timeout: 60000 }, async () => {
  const id = await pos(practiceAcct, "practice");
  await expect(closeOwnPosition(id, otherId)).rejects.toThrow(/no such position/);
  await closeOwnPosition(id, userId);
  await expect(closeOwnPosition(id, userId)).rejects.toThrow(/not open/);
});

test("GET /api/positions/:id says whether the position is open, only to its owner", { timeout: 60000 }, async () => {
  const get = async (id: string, who: string) => {
    let out = { status: 0, body: null as any };
    const r = tradeRoutes(((_res: any, status: number, body: unknown) => { out = { status, body }; }) as any, async () => ({}), () => {}).find(([m, re]) => m === "GET" && re.source.includes("positions"))!;
    const path = `/api/positions/${id}`;
    await r[2]({ url: path } as any, {} as any, { userId: who }, path.match(r[1])!);
    return out;
  };
  const id = await pos(practiceAcct, "practice");
  expect(await get(id, userId)).toEqual({ status: 200, body: { id, mode: "practice", venue: "hyperliquid", market: "ETH", side: "long", open: true } });
  expect((await get(id, otherId)).status).toBe(404);
  await closeOwnPosition(id, userId);
  expect((await get(id, userId)).body.open).toBe(false);
});
