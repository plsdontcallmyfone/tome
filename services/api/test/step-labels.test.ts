import { test, expect } from "vitest";
import { stepLabel } from "../src/step-labels.ts";
import { classify, chatError, MODEL_UNAVAILABLE, MODEL_BUSY, TURN_FAILED } from "../src/chat-errors.ts";
import { allToolDefs } from "../src/tools.ts";

test("every server tool has its own plain label", () => {
  for (const t of allToolDefs()) {
    const l = stepLabel(t.name, {});
    expect(l, t.name).not.toBe("Working");
    expect(l).not.toMatch(/_|\.\.\.$|[\u2013\u2014]/);
  }
});

test("labels use the tool's input where it helps", () => {
  expect(stepLabel("market_quote", { markets: ["eth"] })).toBe("Getting the ETH price");
  expect(stepLabel("market_quote", { markets: ["BTC", "ETH"] })).toBe("Getting the BTC and ETH prices");
  expect(stepLabel("market_quote", { markets: ["a", "b", "c", "d", "e"] })).toBe("Getting prices for 5 markets");
  expect(stepLabel("research", { coin: "xyz:NVDA" })).toBe("Researching NVDA");
  expect(stepLabel("close_position", { market: "outcome:12:yes" })).toBe("Closing your prediction market position");
  expect(stepLabel("close_position", { market: "So11111111111111111111111111111111111111112" })).toBe("Closing your token position");
  expect(stepLabel("read_signal", { signal: { kind: "indicator", params: { market: "SOL" } } })).toBe("Reading SOL indicator");
  expect(stepLabel("propose_trade", {})).toBe("Checking your limits and preparing the trade");
});

test("model failures are told without the provider, its billing or keys", () => {
  expect(classify("402 This request requires more credits")).toBe("billing");
  expect(classify("401 authentication_error invalid x-api-key")).toBe("auth");
  expect(classify("529 overloaded_error")).toBe("busy");
  // a key's own spend limit is a billing matter, though the provider answers 403
  expect(classify('403 {"type":"error","error":{"type":"permission_error","message":"Key limit exceeded (total limit)."}}')).toBe("billing");
  expect(chatError(new Error("402 payment_required"))).toBe(MODEL_UNAVAILABLE);
  expect(chatError(new Error("401 authentication_error"))).toBe(MODEL_UNAVAILABLE);
  expect(chatError(new Error("429 rate_limit_error"))).toBe(MODEL_BUSY);
  expect(chatError(new Error("no such chat"))).toBe("No such chat");
  expect(chatError(new Error('500 {"type":"error","error":{"type":"api_error"}}'))).toBe(TURN_FAILED);
  expect(chatError(new Error("request to https://openrouter.ai/api failed"))).toBe(TURN_FAILED);
});
