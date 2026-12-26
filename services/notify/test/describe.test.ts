// describe() only: no database, no port.
import { test, expect } from "vitest";
import { describe as describeEvent } from "../src/index.ts";

test("a firing refused for funds reads as a limit titled Not enough funds", () => {
  expect(describeEvent({ type: "limit", scope: "strategy", breach: "funds", name: "AP news", detail: "You have $1.00 on Hyperliquid. Deposit or size down." }))
    .toEqual({ kind: "limit", title: "Not enough funds", body: "AP news: You have $1.00 on Hyperliquid. Deposit or size down." });
  expect(describeEvent({ type: "limit", scope: "strategy", detail: "x" })?.title).toBe("Strategy limit reached");
});
