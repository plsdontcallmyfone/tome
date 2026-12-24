// What the chat knows about the user's money (src/account.ts) and the chat tools built on it (my_account,
// ask_choice, propose_trade's cash answers), run in this process against real Postgres with no model.
// Positions are written as a practice fill writes them; marks read the live Hyperliquid testnet ETH price.
// Run: TOME_DATABASE_URL=postgres:///tome_test_a npx vitest run test/account.it.test.ts
import { test, expect, beforeAll, beforeEach } from "vitest";
import { q, one, config } from "@tome/db";
import { cashOf, chargeOpen, inTx, practiceAccount } from "@tome/executor";
import { accountSnapshot, accountSummaryText } from "../src/account.ts";
import { practiceBalance } from "../src/practice-routes.ts";
import { runTool } from "../src/tools.ts";

let userId = "";
let chatId = "";
let START = 0;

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
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test_a");
  START = Number(await config("practice.starting_usd"));
});
beforeEach(async () => {
  userId = (await one<{ id: string }>("insert into users (username, display_name) values ($1, 'Ana') returning id", [`acct${Date.now()}${Math.floor(Math.random() * 1e6)}`]))!.id;
  chatId = (await one<{ id: string }>("insert into chats (user_id, train) values ($1, false) returning id", [userId]))!.id;
});

test("snapshot of a new user: name, the starting cash, nothing open or waiting, no key so no live", async () => {
  const s = await accountSnapshot(userId);
  expect(s.name).toBe("Ana");
  expect(s.practice).toEqual({ cashUsd: START, inPositionsUsd: 0, equityUsd: START, open: 0, unpriced: 0 });
  expect(s.positions).toEqual([]);
  expect(s.waiting).toEqual([]);
  expect(s.live).toEqual({ possible: false, networks: [] });
  const text = accountSummaryText(s);
  expect(text).toContain("Name: Ana");
  expect(text).toContain(`cash $${START.toLocaleString("en-US", { minimumFractionDigits: 2 })}`);
  expect(text).toContain("Open positions: none");
  expect(text).toContain("live trading is not possible");
  expect(text).not.toMatch(/[\u2014\u2013]/);
});

test("snapshot with a practice position: the same practice figures as the balance route, the position with its size and P&L", async () => {
  await open(300, 1.5);
  const [s, bal] = await Promise.all([accountSnapshot(userId), practiceBalance(userId)]);
  expect(s.practice.cashUsd).toBeCloseTo(START - 301.5, 6);
  expect(s.practice.cashUsd).toBeCloseTo(bal.cashUsd, 6);
  expect(s.practice.open).toBe(1);
  // both read the live mark a moment apart: equal to the cent is enough
  if (bal.equityUsd !== null && s.practice.equityUsd !== null) expect(Math.abs(s.practice.equityUsd - bal.equityUsd)).toBeLessThan(5);
  expect(s.positions).toHaveLength(1);
  const p = s.positions[0]!;
  expect(p).toMatchObject({ market: "ETH", side: "long", mode: "practice", sizeUsd: 300, entryPx: 3000 });
  if (p.markPx !== null) expect(p.pnlUsd).toBeCloseTo((p.markPx - 3000) * 0.1, 6);
  const text = accountSummaryText(s);
  expect(text).toMatch(/ETH long, practice, size \$300\.00, (P&L [+-]\$[\d,]+\.\d\d|no price now)/);
});

test("waiting trades and switched-on keys show; a key that is off does not make live possible", async () => {
  await q("insert into trade_keys (user_id, kind, label, network, address, enabled) values ($1,'hl_api','laptop','hyperliquid:testnet','0x1111111111111111111111111111111111111111',false)", [userId]);
  expect((await accountSnapshot(userId)).live.possible).toBe(false);
  await q("update trade_keys set enabled = true where user_id = $1", [userId]);
  await q(
    `insert into trade_requests (user_id, source, chat_id, kind, "order", plan, quote, exits, meta, expires_at)
     values ($1,'chat',$2,'open',$3,'A plan long enough.','{}','{}','{}', now() + interval '2 minutes')`,
    [userId, chatId, JSON.stringify({ venue: "hyperliquid", mode: "practice", market: "SOL", side: "long", size_usd: 100, leverage: 2, notional_usd: 200 })],
  );
  const s = await accountSnapshot(userId);
  expect(s.live).toEqual({ possible: true, networks: ["hyperliquid:testnet"] });
  expect(s.keys).toEqual([{ network: "hyperliquid:testnet", kind: "hl_api", label: "laptop", address: "0x1111111111111111111111111111111111111111" }]);
  expect(s.waiting).toHaveLength(1);
  expect(s.waiting[0]!.mode).toBe("practice");
  const text = accountSummaryText(s);
  expect(text).toContain("Waiting for the user's answer (1)");
  expect(text).toContain("hyperliquid:testnet (laptop)");
});

test("my_account returns the snapshot and an account card", async () => {
  const out = await runTool("my_account", {}, { userId, chatId });
  expect(out.isError).toBeFalsy();
  expect(out.card?.kind).toBe("account");
  expect((out.result as any).practice.cashUsd).toBe(START);
  expect(out.card?.data).toEqual(out.result);
});

test("ask_choice: a choices card with the options; refuses fewer than two distinct ones", async () => {
  const ok = await runTool("ask_choice", { question: "How much SOL?", options: ["$100", " $500 ", "$1,000"], allowCustom: true }, { userId, chatId });
  expect(ok.isError).toBeFalsy();
  expect(ok.card).toEqual({ kind: "choices", data: { question: "How much SOL?", options: ["$100", "$500", "$1,000"], allowCustom: true } });
  expect((ok.result as any).asked).toBe(true);
  const dup = await runTool("ask_choice", { question: "How much SOL?", options: ["$100", "$100 "] }, { userId, chatId });
  expect(dup.isError).toBe(true);
  const bad = await runTool("ask_choice", { question: "How much?", options: ["a", "b", "c", "d", "e", "f"] }, { userId, chatId });
  expect(bad.isError).toBe(true);
});

test("propose_trade over the practice cash: nothing is asked, the result carries the cash and what it needed", async () => {
  const out = await runTool("propose_trade", { venue: "hyperliquid", market: "ETH", side: "long", sizeUsd: START * 5, mode: "practice", plan: "Too big on purpose for this test." }, { userId, chatId });
  expect(out.isError).toBe(true);
  const r = out.result as any;
  expect(r.error).toMatch(/^Not enough practice USDC: you have \$/);
  expect(r.cashUsd).toBe(START);
  expect(r.neededUsd).toBeGreaterThan(START * 5);
  expect(out.card).toBeUndefined();
  const asked = await q("select id from trade_requests where chat_id = $1 and status = 'pending'", [chatId]);
  expect(asked).toHaveLength(0);
});

test("propose_trade in practice: the card and the result carry the cash after the fill (cash less size less fee)", async () => {
  const out = await runTool("propose_trade", { venue: "hyperliquid", market: "ETH", side: "long", sizeUsd: 100, leverage: 2, stopPct: 10, mode: "practice", plan: "A small practice long for this test." }, { userId, chatId });
  expect(out.isError).toBeFalsy();
  const r = out.result as any;
  const req = (out.card!.data as any).request;
  const fee = Number(req.quote.est_fee_usd ?? 0);
  expect(fee).toBeGreaterThanOrEqual(0);
  expect(r.cashAfterUsd).toBeCloseTo((await cashOf(userId)) - 100 - fee, 6);
  expect((out.card!.data as any).cashAfterUsd).toBe(r.cashAfterUsd);
});
