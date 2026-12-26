// The account card (my_account) and the header pill, rendered without a browser: every figure from the server's
// answer, the balance across the user's own wallets, nothing about pretend money.
import { test, expect } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CardView } from "../src/cards";
import { CashPill, type TradeModeView } from "../src/cash";

const wallet = { venue: "hyperliquid", network: "mainnet", name: "Hyperliquid", address: "0x12aa00000000000000000000000000000000beab", lines: [{ label: "Perps account", amount: 120, unit: "USD", usd: 120 }], usd: 120, error: null, spendableUsd: 95.5 };

test("the account card shows the balance, each wallet and what it can trade with", () => {
  const data = { name: "ana", cashUsd: 120, balances: [wallet], spendable: [{ venue: "hyperliquid", network: "mainnet", name: "Hyperliquid", usd: 95.5 }], positions: [], waiting: [], keys: [{ network: "mainnet", kind: "hl_api", label: "Main", address: wallet.address }], live: { possible: true, networks: ["mainnet"] }, ready: [], at: new Date().toISOString() };
  const h = renderToStaticMarkup(createElement(CardView, { card: { kind: "account", data } }));
  expect(h).toContain("Balance");
  expect(h).toContain("$120.00");
  expect(h).toContain("$95.50 to trade");
  expect(h).not.toMatch(/practice/i);
});

test("the pill says Balance with the wallets' total, and nothing without a full figure", () => {
  const view: TradeModeView = { venues: {}, balances: [wallet], totalUsd: 120, at: "" };
  expect(renderToStaticMarkup(createElement(CashPill, { view }))).toContain(">Balance<");
  expect(renderToStaticMarkup(createElement(CashPill, { view, onClick: () => {} }))).toContain("<button");
  expect(renderToStaticMarkup(createElement(CashPill, { view: { ...view, totalUsd: null } }))).toBe("");
  expect(renderToStaticMarkup(createElement(CashPill, { view: null }))).toBe("");
});
