// docs/WIDGETS.md part D: the engine keeps what each reading was made of next to the numbers and sends
// it with the evaluation event. Real Postgres (tome_test); the reader is a fake, so no network.
import { test, expect, beforeAll } from "vitest";
import { one } from "@tome/db";
import type { Reading } from "@tome/signals";
import { detailOf, tickStrategy } from "../src/engine.ts";

let userId = "";
beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.endsWith("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
  userId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`d${Date.now()}`]))!.id;
});

const item = { title: "Fed holds rates", by: "CoinDesk", url: "https://example.com/a", at: "2026-11-11T10:00:00.000Z" };
const READINGS: Record<string, Reading> = {
  n: { ok: true, value: 1, unit: "count", at: 1, source: "rss: CoinDesk", detail: { items: [item] } },
  f: { ok: true, value: 29, unit: "index", at: 1, source: "alternative.me", detail: { label: "Fear" } },
  p: { ok: true, value: 3000, unit: "usd", at: 1, source: "test" },
  x: { ok: false, reason: "not ready" },
};
const draft = (signals: string[]) => ({
  name: "detail", thesis: "never fires, only reads",
  signals: signals.map((id) => ({ id, kind: id === "n" ? "news" : id === "f" ? "fear_greed" : "price", label: id, params: id === "n" ? { query: "fed" } : id === "f" ? {} : { market: "ETH" } })),
  triggers: [{ id: "t", signal: signals[0], op: "gt", value: 1e12, label: "never" }],
  actions: [{ id: "a", venue: "hyperliquid", kind: "open", market: "ETH", side: "long", size: { usd: 20 }, leverage: 2, stopPct: 50, label: "Long ETH" }],
  limits: { budgetUsd: 20, maxPerTradeUsd: 20, maxLeverage: 3, maxRuns: 1 },
  checkEverySecs: 15,
});
const read = (async (sig: { id: string }) => READINGS[sig.id]!) as any;

test("detailOf keeps only readings that say what they were made of", () => {
  expect(detailOf(READINGS)).toEqual({ n: { items: [item] }, f: { label: "Fear" } });
  expect(detailOf({ p: READINGS.p!, x: READINGS.x! })).toBeNull();
  expect(detailOf({ e: { ok: true, value: 1, unit: "count", at: 1, source: "s", detail: {} } })).toBeNull();
});

test("a tick stores detail by signal id and sends it with the evaluation event", async () => {
  const events: any[] = [];
  const s = await one<any>("insert into strategies (user_id, draft, mode, status) values ($1,$2,'alerts','running') returning *", [userId, JSON.stringify(draft(["n", "f", "p"]))]);
  await tickStrategy(s, (_u, e) => events.push(e), read);
  const want = { n: { items: [item] }, f: { label: "Fear" } };
  const row = await one<any>("select values, fired, detail from evaluations where strategy_id = $1", [s.id]);
  expect(row.fired).toBe(false);
  expect(row.values).toEqual({ n: 1, f: 29, p: 3000 });
  expect(row.detail).toEqual(want);
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ type: "evaluation", strategyId: s.id, detail: want });
});

test("with no detail the column and the event carry null", async () => {
  const events: any[] = [];
  const s = await one<any>("insert into strategies (user_id, draft, mode, status) values ($1,$2,'alerts','running') returning *", [userId, JSON.stringify(draft(["p"]))]);
  await tickStrategy(s, (_u, e) => events.push(e), read);
  expect((await one<any>("select detail from evaluations where strategy_id = $1", [s.id])).detail).toBeNull();
  expect(events[0].detail).toBeNull();
});
