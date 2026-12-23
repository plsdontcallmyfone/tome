// The practice USDC routes (src/practice-routes.ts), run in this process against real Postgres (no port): balance,
// ledger, reset and its switch, and the cash figures the portfolio carries. Positions here are written as a fill
// would write them; equity reads the live Hyperliquid ETH price, as the other suites here do.
// Run: TOME_DATABASE_URL=postgres:///tome_test_p1 npx vitest run test/practice-routes.it.test.ts
import { test, expect, beforeAll, beforeEach } from "vitest";
import { q, one, config, setConfig } from "@tome/db";
import { cashOf, chargeOpen, inTx, practiceAccount } from "@tome/executor";
import { practiceRoutes, practiceBalance } from "../src/practice-routes.ts";
import { portfolio } from "../src/widget-trade.ts";

let userId = "";
let START = 0;
const events: any[] = [];

async function route(method: string, path: string): Promise<{ status: number; body: any }> {
  let out = { status: 0, body: null as any };
  const json = (_res: any, status: number, body: unknown) => { out = { status, body }; };
  const r = practiceRoutes(json as any, (_u, e) => events.push(e)).find(([m, re]) => m === method && re.test(path.split("?")[0]!));
  if (!r) throw new Error(`no route ${method} ${path}`);
  await r[2]({ url: path } as any, {} as any, { userId }, path.match(r[1])!);
  return out;
}

/** A practice position as a fill writes it: order, position and the debit in one transaction. */
async function open(costUsd: number, feeUsd: number) {
  const accountId = await practiceAccount(userId);
  return inTx(async (c) => {
    const order = (await c.query<{ id: string }>(`insert into orders (account_id, mode, venue, market, side, size_usd, leverage, request, status, fill_px, fill_sz) values ($1,'practice','hyperliquid','ETH','long',$2,1,'{}','practice',3000,$3) returning id`, [accountId, costUsd, costUsd / 3000])).rows[0]!;
    const pos = (await c.query<{ id: string }>(`insert into positions (account_id, mode, venue, network, market, side, entry_px, size, margin_usd, cost_usd) values ($1,'practice','hyperliquid','testnet','ETH','long',3000,$2,$3,$3) returning id`, [accountId, costUsd / 3000, costUsd])).rows[0]!;
    await chargeOpen(c, { userId, costUsd, feeUsd, positionId: pos.id, orderId: order.id });
    return pos.id;
  });
}

beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test_p1");
  START = Number(await config("practice.starting_usd"));
});
beforeEach(async () => {
  userId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`pr${Date.now()}${Math.floor(Math.random() * 1e6)}`]))!.id;
});

test("balance: a new user reads the starting amount; with no open position, equity is the cash", async () => {
  const r = await route("GET", "/api/practice/balance");
  expect(r.status).toBe(200);
  expect(r.body).toEqual({ cashUsd: START, inPositionsUsd: 0, equityUsd: START, open: 0, unpriced: 0 });
});

test("ledger: newest first, with the seed, the open and its fee; limit and before page through it", async () => {
  const pos = await open(250, 1.25);
  const r = await route("GET", "/api/practice/ledger");
  expect(r.status).toBe(200);
  expect(r.body.rows.map((x: any) => [x.kind, x.amountUsd, x.balanceAfterUsd])).toEqual([
    ["fee", -1.25, START - 251.25], ["open", -250, START - 250], ["seed", START, START],
  ]);
  expect(r.body.rows[1].positionId).toBe(pos);
  const page = await route("GET", `/api/practice/ledger?limit=1&before=${r.body.rows[0].id}`);
  expect(page.body.rows.map((x: any) => x.kind)).toEqual(["open"]);
});

test("an open position counts at its live mark in equity; the portfolio carries cash and equity", async () => {
  await open(300, 0);
  const b = await practiceBalance(userId);
  expect(b.cashUsd).toBe(START - 300);
  expect(b.open).toBe(1);
  // ETH is read from the live feed: whatever it is, equity = cash + max(0, cost + P&L)
  if (b.unpriced === 0) {
    expect(b.inPositionsUsd).toBeGreaterThan(0);
    expect(b.equityUsd).toBeCloseTo(b.cashUsd + b.inPositionsUsd!, 6);
  } else {
    expect(b.equityUsd).toBeNull();
  }
  const p = await portfolio(userId, "practice", 10);
  expect(p.cashUsd).toBe(START - 300);
  expect(p.open).toHaveLength(1);
  expect((await portfolio(userId, "live", 10)).cashUsd).toBeNull();
}, 30_000);

test("reset: closes open practice positions with no cash effect, back to the start; refused while switched off", async () => {
  await open(500, 2);
  await q("update practice_cash set balance_usd = 7 where user_id = $1", [userId]);
  const r = await route("POST", "/api/practice/reset");
  expect(r.status).toBe(200);
  expect(r.body.balanceUsd).toBe(START);
  expect(r.body.closed).toHaveLength(1);
  expect(await cashOf(userId)).toBe(START);
  expect((await q("select 1 from positions p join accounts a on a.id = p.account_id where a.user_id = $1 and p.closed_at is null", [userId])).length).toBe(0);
  expect((await q<any>("select kind from practice_ledger where user_id = $1 order by id", [userId])).map((x) => x.kind)).toEqual(["seed", "open", "fee", "reset"]);
  expect(events.at(-1)).toMatchObject({ type: "practice_reset" });

  await setConfig("practice.allow_reset", false, null);
  try {
    const off = await route("POST", "/api/practice/reset");
    expect(off.status).toBe(403);
  } finally {
    await setConfig("practice.allow_reset", true, null);
  }
}, 30_000);
