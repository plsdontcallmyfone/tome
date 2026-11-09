// Live model: stating a rule in chat proposes it on a card; it is saved only after the confirm route.
import { test, expect, beforeAll } from "vitest";
import { one } from "@tome/db";
import { getRules, confirmRules, deleteCoachData } from "@tome/coach-service";
import { manifest } from "@tome/model";
import { wiredSignalsText } from "@tome/signals";
import { chatTurn, ensureChat } from "../src/chat.ts";

let userId = "";
beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("run with TOME_DATABASE_URL=postgres:///tome_test");
  userId = (await one<{ id: string }>("insert into users (username) values ('coach_chat') on conflict (username) do update set username = excluded.username returning id"))!.id;
  await deleteCoachData(userId);
});

test("the prompt's signal list is filled from the registry", () => {
  expect(manifest().prompts.chat).toContain("{{signals}}");
  const t = wiredSignalsText();
  expect(t).toMatch(/news/);
  expect(t).toMatch(/liquidations.*not wired/);
});

test("a stated rule becomes a proposal card and is saved only on confirm", async () => {
  const chatId = await ensureChat(userId);
  const events: { ev: string; data: any }[] = [];
  await chatTurn(userId, chatId, "My rule from now on: never more than 5x leverage, and at most 1% of my account at risk per trade.", ((ev: string, data: unknown) => { events.push({ ev, data }); }) as any);
  const card = events.find((e) => e.ev === "card" && e.data.kind === "rules");
  expect(card, JSON.stringify(events.filter((e) => e.ev !== "text").slice(-4))).toBeTruthy();
  const changes = card!.data.data.changes.map((c: any) => `${c.rule}=${c.to}`);
  expect(changes).toContain("maxLeverage=5");
  expect(changes).toContain("maxRiskPctAtStop=1");
  expect((await getRules(userId)).maxLeverage).toBeUndefined();
  await confirmRules(userId, card!.data.data.proposalId);
  const saved = await getRules(userId);
  expect(saved.maxLeverage).toBe(5);
  expect(saved.maxRiskPctAtStop).toBe(1);
}, 240_000);
