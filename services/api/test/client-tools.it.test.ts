// Browser tools, live model (costs a few chat turns): the turn pauses on a browser tool, the "side panel"
// (this test) answers, the loop resumes and the answer uses the page; an unanswered turn is closed cleanly.
import { test, expect, beforeAll } from "vitest";
import { q, one } from "@tome/db";
import { chatTurn, resumeTurn, ensureChat } from "../src/chat.ts";

let userId = "";
beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("run with TOME_DATABASE_URL=postgres:///tome_test");
  const u = await one<{ id: string }>("insert into users (username) values ('ext_test') on conflict (username) do update set username = excluded.username returning id");
  userId = u!.id;
});

function collector() {
  const events: { ev: string; data: any }[] = [];
  return { events, emit: (ev: string, data: unknown) => { events.push({ ev, data }); } };
}
const text = (es: { ev: string; data: any }[]) => es.filter((e) => e.ev === "text").map((e) => e.data).join("");

test("pause on page_read, resume with the page, answer from it", async () => {
  const chatId = await ensureChat(userId);
  const a = collector();
  await chatTurn(userId, chatId, "What price does the page I'm on show for the size field's market? Read the page.", a.emit as any, { client: true });
  const req = a.events.find((e) => e.ev === "tool_request");
  expect(req, JSON.stringify(a.events.slice(-3))).toBeTruthy();
  expect(a.events.at(-1)!.data.pending).toBe(true);
  const call = req!.data.calls[0];
  expect(["page_read", "find", "screenshot"]).toContain(call.name);
  const page = `<page url="http://127.0.0.1:12221/trade" title="Test Exchange">\nBTC-PERP\nMark price 98,765.4\nSize [e3 input]\n[e4 button] Preview order\n</page>`;
  const b = collector();
  await resumeTurn(userId, chatId, { results: req!.data.calls.map((c: any) => ({ tool_use_id: c.id, content: page })) }, b.emit as any, { client: true });
  const answer = text(b.events);
  expect(answer).toMatch(/98,?765/);
  const c = await one<{ pending: unknown }>("select pending from chats where id = $1", [chatId]);
  expect(c!.pending).toBeNull();
}, 240_000);

test("a new message closes a turn left waiting on the browser", async () => {
  const chatId = await ensureChat(userId);
  const a = collector();
  await chatTurn(userId, chatId, "Take a screenshot of my tab and describe it.", a.emit as any, { client: true });
  expect(a.events.some((e) => e.ev === "tool_request")).toBe(true);
  const b = collector();
  await chatTurn(userId, chatId, "Never mind. Just say hi in three words.", b.emit as any, { client: true });
  expect(b.events.some((e) => e.ev === "error")).toBe(false);
  const rows = await q<{ role: string; content: any[] }>("select role, content from messages where chat_id = $1 order by id", [chatId]);
  const errs = rows.filter((r) => r.role === "tool").flatMap((r) => r.content).filter((x: any) => x.is_error);
  expect(errs.length).toBeGreaterThan(0);
}, 240_000);

test("the web app (no browser tools) still works in a chat that used them", async () => {
  const chatId = await ensureChat(userId);
  await q("update chats set browser = true where id = $1", [chatId]);
  const a = collector();
  await chatTurn(userId, chatId, "Read my current tab please.", a.emit as any, { client: false });
  expect(a.events.some((e) => e.ev === "tool_request")).toBe(false);
  expect(a.events.at(-1)!.ev).toBe("done");
}, 240_000);
