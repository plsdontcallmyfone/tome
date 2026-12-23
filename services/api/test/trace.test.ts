import { test, expect } from "vitest";
import { untraced, parseFig } from "../evals/trace.ts";

const tools = JSON.stringify({ rows: [{ market: "ETH", price: 2237.75, volume24hUsd: 218490300, fundingPctPerHour: 0.00125 }] });

test("reformatted and rounded tool numbers are traced", () => {
  expect(untraced("ETH is $2,237.75 with $218.5M of volume, funding 0.00125% per hour.", "short ETH", tools)).toEqual([]);
  expect(untraced("About $218M traded today.", "", tools)).toEqual([]);
});

test("one step of arithmetic with the user's own numbers is traced", () => {
  // $50 margin at 3x, a 4% stop below the price
  expect(untraced("$50 at 3x is a $150 position; a 4% stop sits at $2,148.24.", "long ETH 3x with $50, 4% stop", tools)).toEqual([]);
  // a 5% stop on $50 of margin risks $2.50
  expect(untraced("A 5% stop on $50 risks $2.50.", "long BTC with $50, 5% stop", tools)).toEqual([]);
});

test("numbers from nowhere are flagged", () => {
  expect(untraced("ETH should reach $2,718.28, up 37.2%.", "long ETH", tools)).toEqual(["$2,718.28", "37.2%"]);
  expect(untraced("Volume is about $300M.", "", tools)).toEqual(["$300M"]);
});

test("funding per hour converted to per day and per year is traced", () => {
  const t = JSON.stringify({ fundingPctPerHour: 0.00125, fundingHourly: 0.0000125 });
  expect(untraced("Funding is 0.03% a day, about 10.95% a year.", "", t)).toEqual([]);
  // from the raw hourly fraction straight to a yearly percent
  expect(untraced("That is 10.95% a year.", "", JSON.stringify({ fundingHourly: 0.0000125 }))).toEqual([]);
});

test("products and quotients of two tool numbers are traced", () => {
  const t = JSON.stringify({ size: 0.5, entryPx: 2237.75, openInterestUsd: 3170000000, volume24hUsd: 529000000 });
  // position value = size x price
  expect(untraced("Your position is worth $1,118.88.", "", t)).toEqual([]);
  // a ratio shown as a multiple and as a percent
  expect(untraced("Open interest is 5.99x the day's volume, volume is 16.7% of open interest.", "", t)).toEqual([]);
});

test("a percent change between two tool numbers is traced", () => {
  const t = JSON.stringify({ entryPx: 2000, markPx: 2237.75 });
  expect(untraced("You are up 11.9% since entry.", "", t)).toEqual([]);
});

test("rounding to fewer digits is traced, more digits than the source is not", () => {
  const t = JSON.stringify({ price: 75905.5 });
  expect(untraced("BTC is near $75,900, or $75.9k.", "", t)).toEqual([]);
  expect(untraced("BTC is $75,905.57.", "", t)).toEqual(["$75,905.57"]);
});

test("parseFig reads the shown precision", () => {
  expect(parseFig("$75,900")!.tol).toBeCloseTo(50, 6);
  expect(parseFig("100")!.tol).toBeCloseTo(0.5, 6);
  expect(parseFig("$1.5M")!.tol).toBeCloseTo(50000, 3);
  expect(parseFig("12.25%")).toMatchObject({ v: 12.25, decimals: 2, pct: true });
});

test("a short round figure is not traced through a product of two tool numbers", () => {
  const t = JSON.stringify({ a: 2, b: 7.5, c: 0.6, d: 5 });
  // 15 = 2 x 7.5 and 3 = 0.6 x 5, but a placeholder threshold should still be flagged
  expect(untraced("Trigger when it rises 3.0% in 15 minutes.", "", t)).toEqual(["3.0%", "15"]);
});
