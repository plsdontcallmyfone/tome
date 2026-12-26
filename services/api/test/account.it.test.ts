// What the chat knows about the user's money (src/account.ts) and the chat tools built on it (my_account,
// ask_choice, propose_trade's funds answers), run in this process against real Postgres with no model. Every trade is
// live: balances are read (read only) from Hyperliquid mainnet for the funded test address in live-key.ts, and a
// random address stands in for an empty wallet. Nothing is ever sent.
// Run: TOME_DATABASE_URL=postgres:///tome_test_a npx vitest run test/account.it.test.ts
import { test, expect, beforeAll, beforeEach } from "vitest";
import { q, one } from "@tome/db";
import { spendableFor } from "@tome/executor";
import { accountSnapshot, accountSummaryText } from "../src/account.ts";
import { runTool } from "../src/tools.ts";
import { addLiveHlKey } from "./live-key.ts";

let userId = "";
let chatId = "";
const EMPTY = () => "0x" + [...crypto.getRandomValues(new Uint8Array(20))].map((b) => b.toString(16).padStart(2, "0")).join("");

beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test_a");
});
beforeEach(async () => {
  userId = (await one<{ id: string }>("insert into users (username, display_name) values ($1, 'Ana') returning id", [`acct${Date.now()}${Math.floor(Math.random() * 1e6)}`]))!.id;
  chatId = (await one<{ id: string }>("insert into chats (user_id, train) values ($1, false) returning id", [userId]))!.id;
});

test("snapshot of a new user: name, no wallet so no balance, nothing open or waiting, no venue ready", async () => {
  const s = await accountSnapshot(userId);
  expect(s.name).toBe("Ana");
  expect(s.cashUsd).toBeNull();
  expect(s.balances).toEqual([]);
  expect(s.spendable).toEqual([]);
  expect(s.positions).toEqual([]);
  expect(s.waiting).toEqual([]);
  expect(s.live).toEqual({ possible: false, networks: [] });
  expect(s.ready.map((r) => r.venue).sort()).toEqual(["evm", "hyperliquid", "solana"]);
  expect(s.ready.every((r) => !r.ready && /Keys page/.test(String(r.reason)))).toBe(true);
  const text = accountSummaryText(s);
  expect(text).toContain("Name: Ana");
  expect(text).toContain("Every trade is live");
  expect(text).toContain("no wallet switched on");
  expect(text).toContain("Open positions: none");
  expect(text).toContain("Trading keys switched on: none");
  expect(text).not.toMatch(/practice/i);
  expect(text).not.toMatch(/[\u2014\u2013]/);
}, 30_000);

test("snapshot with a funded Hyperliquid wallet and a live position: the balance read from the venue, what it can spend, the position", async () => {
  const acct = await addLiveHlKey(userId);
  await q("insert into positions (account_id, mode, venue, network, market, side, entry_px, size, margin_usd, cost_usd) values ($1,'live','hyperliquid','mainnet','ETH','long',3000,0.1,300,300)", [acct]);
  const s = await accountSnapshot(userId, { fresh: true });
  expect(s.balances).toHaveLength(1);
  const b = s.balances[0]!;
  expect(b).toMatchObject({ venue: "hyperliquid", network: "mainnet", name: "Hyperliquid", error: null });
  expect(b.usd).toBeGreaterThan(1000);
  expect(s.cashUsd).toBe(b.usd);
  expect(s.spendable).toEqual([{ venue: "hyperliquid", network: "mainnet", name: "Hyperliquid", usd: b.spendableUsd }]);
  expect(s.ready.find((r) => r.venue === "hyperliquid")).toMatchObject({ ready: true, reason: null });
  expect(s.positions).toHaveLength(1);
  const p = s.positions[0]!;
  expect(p).toMatchObject({ market: "ETH", side: "long", sizeUsd: 300, entryPx: 3000 });
  expect("mode" in p).toBe(false);
  if (p.markPx !== null) expect(p.pnlUsd).toBeCloseTo((p.markPx - 3000) * 0.1, 6);
  const text = accountSummaryText(s);
  expect(text).toMatch(/Balance: \$[\d,]+\.\d\d/);
  expect(text).toMatch(/Can spend on a new trade: Hyperliquid \$[\d,]+\.\d\d/);
  expect(text).toMatch(/ETH long, size \$300\.00, (P&L [+-]\$[\d,]+\.\d\d|no price now)/);
}, 30_000);

test("waiting trades and switched-on keys show; a key that is off does not make live possible", async () => {
  await q("insert into trade_keys (user_id, kind, label, network, address, enabled) values ($1,'hl_api','laptop','hyperliquid:testnet','0x1111111111111111111111111111111111111111',false)", [userId]);
  expect((await accountSnapshot(userId)).live.possible).toBe(false);
  await q("update trade_keys set enabled = true where user_id = $1", [userId]);
  await q(
    `insert into trade_requests (user_id, source, chat_id, kind, "order", plan, quote, exits, meta, expires_at)
     values ($1,'chat',$2,'open',$3,'A plan long enough.','{}','{}','{}', now() + interval '2 minutes')`,
    [userId, chatId, JSON.stringify({ venue: "hyperliquid", mode: "live", network: "mainnet", market: "SOL", side: "long", size_usd: 100, leverage: 2, notional_usd: 200 })],
  );
  const s = await accountSnapshot(userId);
  expect(s.live).toEqual({ possible: true, networks: ["hyperliquid:testnet"] });
  expect(s.keys).toEqual([{ network: "hyperliquid:testnet", kind: "hl_api", label: "laptop", address: "0x1111111111111111111111111111111111111111" }]);
  expect(s.waiting).toHaveLength(1);
  expect("mode" in s.waiting[0]!).toBe(false);
  const text = accountSummaryText(s);
  expect(text).toContain("Waiting for the user's answer (1)");
  expect(text).toContain("hyperliquid:testnet (laptop)");
}, 30_000);

test("my_account returns the snapshot and an account card: cashUsd is the total, with balances and spendable", async () => {
  const out = await runTool("my_account", {}, { userId, chatId });
  expect(out.isError).toBeFalsy();
  expect(out.card?.kind).toBe("account");
  const r = out.result as any;
  expect(r).toMatchObject({ cashUsd: null, balances: [], spendable: [] });
  expect(r.practice).toBeUndefined();
  expect(out.card?.data).toEqual(out.result);
}, 30_000);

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

test("propose_trade with no key on: refused with the reason, nothing asked", async () => {
  const out = await runTool("propose_trade", { venue: "hyperliquid", market: "ETH", side: "long", sizeUsd: 20, plan: "A small long for this test." }, { userId, chatId });
  expect(out.isError).toBe(true);
  expect((out.result as any).error).toBe("Turn on a trading key for Hyperliquid on the Keys page.");
  expect(await q("select id from trade_requests where chat_id = $1", [chatId])).toHaveLength(0);
}, 30_000);

test("propose_trade over what the wallet can spend: nothing is asked, the result carries the balance and what it needed", async () => {
  await addLiveHlKey(userId, EMPTY());
  const out = await runTool("propose_trade", { venue: "hyperliquid", market: "ETH", side: "long", sizeUsd: 50, plan: "Too big for an empty wallet on purpose." }, { userId, chatId });
  expect(out.isError).toBe(true);
  const r = out.result as any;
  expect(r.error).toBe("You have $0.00 on Hyperliquid. Deposit or size down.");
  expect(r).toMatchObject({ cashUsd: 0, neededUsd: 50, venue: "Hyperliquid" });
  expect(r.note).toMatch(/Deposit/);
  expect(out.card).toBeUndefined();
  expect(await q("select id from trade_requests where chat_id = $1 and status = 'pending'", [chatId])).toHaveLength(0);
}, 30_000);

test("propose_trade that fits: the card and the result carry what is left to spend on the venue after it (less size less fee)", async () => {
  await addLiveHlKey(userId);
  const out = await runTool("propose_trade", { venue: "hyperliquid", market: "ETH", side: "long", sizeUsd: 100, leverage: 2, stopPct: 10, plan: "A small long for this test." }, { userId, chatId });
  expect(out.isError, JSON.stringify(out.result)).toBeFalsy();
  const r = out.result as any;
  const req = (out.card!.data as any).request;
  const fee = Number(req.quote.est_fee_usd ?? 0);
  const have = (await spendableFor(userId, "hyperliquid", "mainnet")).usd!;
  expect(r.cashVenue).toBe("Hyperliquid");
  // the funded address is a live account, so its balance can move between two reads: within 1% is the same figure
  expect(Math.abs(r.cashAfterUsd - (have - 100 - fee))).toBeLessThan(have * 0.01);
  expect((out.card!.data as any)).toMatchObject({ cashAfterUsd: r.cashAfterUsd, cashVenue: "Hyperliquid" });
  await q("update trade_requests set status = 'rejected', decided_at = now() where id = $1", [r.requestId]);
}, 30_000);
