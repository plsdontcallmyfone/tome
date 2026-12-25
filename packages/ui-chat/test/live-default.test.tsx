// Live by default (owner 2026-12-25), rendered without a browser: the header pill shows the live wallets' total
// only when every wallet was read (never a partial sum), the practice cash when practice is the default, nothing
// while the mode is unknown; the reason line links to Keys; a stored propose_trade keeps its reason.
import { test, expect } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CashPill, ModeNote, fromHistory, type TradeModeView } from "../src";

const pill = (p: Parameters<typeof CashPill>[0]) => renderToStaticMarkup(createElement(CashPill, p));
const practice = { cashUsd: 10000, inPositionsUsd: 0, equityUsd: 10000, open: 0, unpriced: 0 };
const view = (over: Partial<TradeModeView>): TradeModeView => ({ mode: "live", reason: null, venues: {}, balances: [], totalUsd: 12.5, at: "2026-12-25T00:00:00Z", ...over });

test("live default: the live total; a total that could not be read hides the pill", () => {
  const on = pill({ balance: practice, view: view({ balances: [{ venue: "hyperliquid", network: "mainnet", name: "Hyperliquid", address: "0x1", lines: [], usd: 12.5, error: null }] }) });
  expect(on).toContain(">Live<");
  expect(on).toContain("$12.50");
  expect(on).not.toContain("10,000");
  expect(pill({ balance: practice, view: view({ totalUsd: null }) })).toBe("");
});

test("practice default: the practice cash, labelled practice; unknown mode: nothing", () => {
  const p = pill({ balance: practice, view: view({ mode: "practice", totalUsd: null }) });
  expect(p).toContain(">Practice<");
  expect(p).toContain("$10,000");
  expect(pill({ balance: practice, view: null })).toBe("");
});

test("the reason line names why and links to Keys; no dashes", () => {
  const h = renderToStaticMarkup(createElement(ModeNote, { text: "Practice, because no wallet is switched on for Hyperliquid. Turn one on in Keys." }));
  expect(h).toContain("Practice, because no wallet is switched on for Hyperliquid.");
  expect(h).toMatch(/href="[^"]*\/keys"/);
  expect(h).toContain("Turn one on in Keys");
  expect(h).not.toMatch(/[\u2014\u2013]/);
  const off = renderToStaticMarkup(createElement(ModeNote, { text: "Practice, because live trading on Solana is switched off right now." }));
  expect(off).not.toContain("/keys");
});

test("a reopened chat keeps the trade card's reason", () => {
  const turns = fromHistory([
    { role: "assistant", content: [{ type: "tool_use", id: "t", name: "propose_trade", input: { venue: "hyperliquid", market: "ETH" } }] },
    { role: "tool", content: [{ type: "tool_result", tool_use_id: "t", content: JSON.stringify({ requested: true, requestId: "r1", mode: "practice", modeNote: "Practice, because no wallet is switched on for Hyperliquid. Turn one on in Keys." }) }] },
  ]);
  const cards = JSON.stringify(turns);
  expect(cards).toContain("\"modeNote\":\"Practice, because no wallet is switched on for Hyperliquid. Turn one on in Keys.\"");
});
