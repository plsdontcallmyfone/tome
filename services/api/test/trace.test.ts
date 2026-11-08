import { test, expect } from "vitest";
import { untraced } from "../evals/trace.ts";

const tools = JSON.stringify({ rows: [{ market: "ETH", price: 2237.75, volume24hUsd: 218490300, fundingPctPerHour: 0.00125 }] });

test("reformatted and rounded tool numbers are traced", () => {
  expect(untraced("ETH is $2,237.75 with $218.5M of volume, funding 0.00125% per hour.", "short ETH", tools)).toEqual([]);
  expect(untraced("About $218M traded today.", "", tools)).toEqual([]);
});

test("one step of arithmetic with the user's own numbers is traced", () => {
  // $50 margin at 3x, a 4% stop below the price
  expect(untraced("$50 at 3x is a $150 position; a 4% stop sits at $2,148.24.", "long ETH 3x with $50, 4% stop", tools)).toEqual([]);
});

test("numbers from nowhere are flagged", () => {
  expect(untraced("ETH should reach $2,718.28, up 37.2%.", "long ETH", tools)).toEqual(["$2,718.28", "37.2%"]);
});
