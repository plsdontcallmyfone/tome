// Live by default in the chat (owner 2026-12-25): propose_trade and quick_trade with no mode use live when a wallet
// is switched on for the venue, else practice with the reason on the card; an explicit mode is kept. GET
// /api/trade-mode's view and the account block say the same. Real Postgres (tome_test) and live Hyperliquid MAINNET
// READS only (prices, a public account state): a live request is only asked here, never approved, so nothing is
// prepared, signed or sent.
// Run: TOME_DATABASE_URL=postgres:///tome_test TOME_SETTLE=0 TOME_AGENTS=0 npx vitest run test/live-default.it.test.ts
import { test, expect, beforeAll, beforeEach } from "vitest";
import { q, one } from "@tome/db";
import { practiceBecause } from "@tome/executor";
import { runTool } from "../src/tools.ts";
import { tradeMode } from "../src/trade-mode.ts";
import { accountSnapshot, accountSummaryText } from "../src/account.ts";

let userId = "";
let chatId = "";
// a well-formed public address; whatever Hyperliquid reports for it is read, never assumed
const HL = "0x3333333333333333333333333333333333333333";
const trade = { venue: "hyperliquid", market: "ETH", side: "long", sizeUsd: 20, leverage: 2, stopPct: 10, plan: "ETH held its range low twice today; a 10% stop on the position." };

async function hlKey(enabled: boolean) {
  const k = (await one<{ id: string }>("insert into trade_keys (user_id, kind, label, network, address, location, enabled) values ($1,'hl_api','test','hyperliquid:mainnet',$2,'web',$3) returning id", [userId, HL, enabled]))!;
  await q("insert into accounts (user_id, venue, network, address, agent_address, trade_key_id) values ($1,'hyperliquid','mainnet',$2,$2,$3)", [userId, HL, k.id]);
}

beforeAll(() => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
});
beforeEach(async () => {
  userId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`ld${Date.now()}${Math.floor(Math.random() * 1e6)}`]))!.id;
  chatId = (await one<{ id: string }>("insert into chats (user_id, train) values ($1, false) returning id", [userId]))!.id;
});

test("no wallet on: propose_trade with no mode asks in practice, and the card carries why", async () => {
  const out: any = await runTool("propose_trade", trade, { userId, chatId });
  expect(out.isError).toBeFalsy();
  expect(out.result.mode).toBe("practice");
  expect(out.result.modeNote).toBe(practiceBecause.noKey("Hyperliquid"));
  expect(out.card.data.modeNote).toBe("Practice, because no wallet is switched on for Hyperliquid. Turn one on in Keys.");
  expect(out.card.data.request.order.mode).toBe("practice");
  expect(typeof out.result.cashAfterUsd).toBe("number");
});

test("a Hyperliquid wallet on: propose_trade with no mode asks LIVE on mainnet (waiting for approval and a device signature)", async () => {
  await hlKey(true);
  const out: any = await runTool("propose_trade", trade, { userId, chatId });
  expect(out.isError, JSON.stringify(out.result)).toBeFalsy();
  expect(out.result.mode).toBe("live");
  expect(out.result.modeNote).toBeNull();
  const r = await one<any>(`select status, "order" from trade_requests where id = $1`, [out.result.requestId]);
  expect(r.status).toBe("pending");
  expect(r.order).toMatchObject({ mode: "live", venue: "hyperliquid", network: "mainnet" });
  // asked only: never approved here, so nothing was prepared for signing
  expect((await one<any>("select prepared from trade_requests where id = $1", [out.result.requestId]))?.prepared ?? null).toBeNull();
});

test("an explicit practice is kept even with a wallet on", async () => {
  await hlKey(true);
  const out: any = await runTool("propose_trade", { ...trade, mode: "practice" }, { userId, chatId });
  expect(out.result.mode).toBe("practice");
  expect(out.result.modeNote).toBeNull();
});

test("a wallet switched off: practice, told to turn it on", async () => {
  await hlKey(false);
  const out: any = await runTool("propose_trade", trade, { userId, chatId });
  expect(out.result.mode).toBe("practice");
  expect(out.result.modeNote).toBe(practiceBecause.keyOff("Hyperliquid"));
});

test("quick_trade's ticket opens on the default mode", async () => {
  const off: any = await runTool("quick_trade", { market: "ETH" }, { userId, chatId });
  expect(off.card.data).toMatchObject({ mode: "practice", modeNote: practiceBecause.noKey("Hyperliquid") });
  await hlKey(true);
  const on: any = await runTool("quick_trade", { market: "ETH" }, { userId, chatId });
  expect(on.card.data).toMatchObject({ mode: "live", modeNote: null });
});

test("trade-mode view and the account block: practice with no wallet, live with one, balances read from the venue", async () => {
  const before = await tradeMode(userId, true);
  expect(before).toMatchObject({ mode: "practice", balances: [], totalUsd: null });
  expect(accountSummaryText(await accountSnapshot(userId))).toContain("practice on Hyperliquid, Solana, Arbitrum");
  await hlKey(true);
  const after = await tradeMode(userId, true);
  expect(after.mode).toBe("live");
  expect(after.balances).toHaveLength(1);
  const w = after.balances[0]!;
  expect(w).toMatchObject({ venue: "hyperliquid", network: "mainnet", name: "Hyperliquid", address: HL });
  // either the venue answered (the figure is the sum of what it reported) or it says it could not be read; never a made-up figure
  if (w.error === null) {
    expect(w.lines.map((l) => l.label)).toEqual(["Perps account", "Spot USDC"]);
    expect(w.usd).toBeCloseTo(w.lines.reduce((s, l) => s + l.usd!, 0), 9);
    expect(after.totalUsd).toBe(w.usd);
  } else { expect(w.usd).toBeNull(); expect(after.totalUsd).toBeNull(); }
  expect(accountSummaryText(await accountSnapshot(userId))).toContain("live on Hyperliquid");
});
