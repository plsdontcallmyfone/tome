// describe() only: no database, no port.
import { test, expect } from "vitest";
import { describe as describeEvent } from "../src/index.ts";

test("a refused practice firing reads as a limit titled Not enough practice USDC", () => {
  expect(describeEvent({ type: "limit", scope: "strategy", breach: "practice_cash", name: "AP news", detail: "Not enough practice USDC: you have $1.00 and this needs $20.00." }))
    .toEqual({ kind: "limit", title: "Not enough practice USDC", body: "AP news: Not enough practice USDC: you have $1.00 and this needs $20.00." });
  expect(describeEvent({ type: "limit", scope: "strategy", detail: "x" })?.title).toBe("Strategy limit reached");
});
