// Pure parts of the shared chat: rebuilding a stored chat (cards and browser steps) and step labels.
import { test, expect } from "vitest";
import { fromHistory, actLabel } from "../src/chat";

test("a stored chat comes back with its cards and browser steps, in order", () => {
  const rows = [
    { role: "user", content: [{ type: "text", text: "what does this page say about BTC?" }] },
    { role: "assistant", content: [{ type: "tool_use", id: "a", name: "page_read", input: {} }, { type: "tool_use", id: "b", name: "market_quote", input: { markets: ["BTC"] } }] },
    { role: "tool", content: [
      { type: "tool_result", tool_use_id: "a", content: "<page url=\"x\">BTC 1</page>" },
      { type: "tool_result", tool_use_id: "b", content: JSON.stringify({ rows: [{ market: "BTC", price: 1 }] }) },
    ] },
    { role: "assistant", content: [{ type: "text", text: "The page shows 1." }] },
  ];
  const turns = fromHistory(rows);
  expect(turns.map((t) => t.role)).toEqual(["user", "assistant"]);
  const parts = turns[1]!.parts;
  expect(parts.map((p) => p.t)).toEqual(["act", "card", "text"]);
  expect(parts[0]).toMatchObject({ t: "act", name: "page_read", state: "done" });
  expect(parts[1]).toMatchObject({ t: "card", card: { kind: "quotes" } });
});

test("a failed browser step is shown as failed", () => {
  const rows = [
    { role: "assistant", content: [{ type: "tool_use", id: "a", name: "click", input: { ref: "e3" } }] },
    { role: "tool", content: [{ type: "tool_result", tool_use_id: "a", content: "{\"error\":\"no element\"}", is_error: true }] },
  ];
  expect(fromHistory(rows)[0]!.parts[0]).toMatchObject({ t: "act", state: "error" });
});

test("step labels are plain words and never long", () => {
  expect(actLabel("page_read", {})).toBe("Reading the page");
  expect(actLabel("type", { ref: "e1", text: "0.1" })).toBe('Typing "0.1"');
  expect(actLabel("navigate", { url: "https://example.com/" + "x".repeat(100) }).length).toBeLessThan(60);
  for (const n of ["find", "screenshot", "click", "key", "scroll", "tabs"]) expect(actLabel(n, {})).not.toMatch(/undefined/);
});

test("the research cards come back when a stored chat is opened, with the network they were read on", () => {
  const use = (name: string, input: unknown, result: unknown) => fromHistory([
    { role: "assistant", content: [{ type: "tool_use", id: "a", name, input }] },
    { role: "tool", content: [{ type: "tool_result", tool_use_id: "a", content: JSON.stringify(result) }] },
  ])[0]!.parts[0] as any;
  const markets = [{ id: 1, question: "Q?", expiry: null, sides: [{ market: "outcome:1:yes", name: "Yes", price: 0.4 }] }];
  expect(use("find_outcomes", {}, { network: "mainnet", markets }).card).toMatchObject({ kind: "outcomes", data: { network: "mainnet", markets: [{ sides: [{ mid: 0.4, side: "yes" }] }] } });
  // chats stored before the result named its network were read on the test network unless the call said otherwise
  expect(use("find_outcomes", { query: "x" }, { markets }).card.data.network).toBe("testnet");
  expect(use("news", {}, { query: null, items: [] }).card.kind).toBe("news");
  expect(use("fear_greed", {}, { value: 13, label: "Extreme Fear", at: "2026-12-24T00:00:00Z" }).card.data.value).toBe(13);
  expect(use("top_traders", {}, { venue: "polymarket", period: "week", rows: [] }).card.kind).toBe("traders");
});
