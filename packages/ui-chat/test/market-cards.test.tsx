// The research cards' own arithmetic and wording, rendered without a browser: missing values are said, never filled in.
import { expect, test } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CardView } from "../src/cards";
import { bandColor, chance, sidePx, slices, splitQuestion } from "../src/market-cards";

const html = (kind: string, data: unknown) => renderToStaticMarkup(createElement(CardView, { card: { kind, data } }));

test("a chance reads like one, and no price is not a chance", () => {
  expect([0.88118, 0.112065, 0.0641, 0.00667, 0.995, null].map(chance)).toEqual(["88%", "11%", "6.4%", "<1%", ">99%", "n/a"]);
  expect(sidePx({ market: "m", name: "Yes", mid: null, mark: null })).toBeNull();
});

test("an answer of a bigger question is split from its event; a plain question, or a time in it, is left whole", () => {
  expect(splitQuestion("Fed decision (January 2027): No change?")).toEqual({ event: "Fed decision (January 2027)", label: "No change" });
  const q = "Will BTC be above 48500 at 2026-12-24 14:00 UTC?";
  expect(splitQuestion(q)).toEqual({ event: null, label: q });
});

test("prediction markets: odds and volume shown, and the test network is never passed off as real odds", () => {
  const markets = [{ id: 7, question: "Fed decision (January 2027): Increase?", expiry: null, dayVolumeUsd: 883628, sides: [{ market: "outcome:7:yes", name: "Yes", mid: 0.88 }, { market: "outcome:7:no", name: "No", mid: 0.12 }] }];
  const h = html("outcomes", { network: "mainnet", markets });
  for (const t of ["88%", "$883.6K today", "Increase", "live odds"]) expect(h).toContain(t);
  expect(html("outcomes", { network: "testnet", markets })).toContain("not real odds");
  expect(html("outcomes", { network: "mainnet", markets: [] })).toContain("No open prediction market");
  expect(html("outcomes", { network: "mainnet", markets: [{ ...markets[0], sides: [{ market: "x", name: "Yes", mid: null, mark: null }] }] })).toContain("n/a");
});

test("fear and greed bands follow the index's own", () => {
  expect(new Set([13, 30, 50, 60, 100].map(bandColor)).size).toBe(4);
  expect(bandColor(13)).toContain("red");
  expect(bandColor(50)).toContain("yellow");
});

test("portfolio shares add up over priced positions of the same market; an unpriced one is left out", () => {
  const p = (market: string, size: number, markPx: number | null) => ({ id: market + size, market, side: "long", size, entryPx: 1, markPx, unrealisedUsd: null, openedAt: "" });
  expect(slices([p("ETH", 1, 100), p("ETH", 2, 100), p("BTC", 1, 100), p("SOL", 5, null)])).toEqual([{ market: "ETH", usd: 300, share: 0.75 }, { market: "BTC", usd: 100, share: 0.25 }]);
  expect(slices([])).toEqual([]);
});
