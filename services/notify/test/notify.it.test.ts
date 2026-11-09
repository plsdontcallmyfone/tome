// Notifications against real Postgres (tome_test) and a local stand-in for Telegram's bot API (port 12247).
// Run: TOME_DATABASE_URL=postgres:///tome_test pnpm --filter @tome/notify test
import { test, expect, beforeAll, afterAll, beforeEach } from "vitest";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { one } from "@tome/db";
import {
  describe as describeEvent, makeNotifier, flushNotifications, listNotifications, markRead, setMuted,
  telegramStatus, telegramLink, telegramUnlink, telegramPollOnce, resetTelegram,
} from "../src/index.ts";

const PORT = 12247;
const TOKEN = "111:test-token-not-real";
const sent: { chat_id: string | number; text: string }[] = [];
let updates: any[] = [];
let nextUpdate = 1;
let server: http.Server;
let dir = "";
let userId = "";

const say = (chatId: number, text: string, username = "trader") => updates.push({ update_id: nextUpdate++, message: { chat: { id: chatId }, from: { username }, text } });

beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.endsWith("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
  server = http.createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    const p = body ? JSON.parse(body) : {};
    const reply = (result: unknown) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ok: true, result })); };
    if (!req.url?.startsWith(`/bot${TOKEN}/`)) { res.writeHead(401); return res.end(JSON.stringify({ ok: false, description: "Unauthorized" })); }
    const method = req.url.split("/").pop();
    if (method === "getMe") return reply({ username: "tome_test_bot" });
    if (method === "getUpdates") { const out = updates.filter((u) => u.update_id >= (p.offset ?? 0)); updates = []; return reply(out); }
    if (method === "sendMessage") { sent.push({ chat_id: p.chat_id, text: p.text }); return reply({ message_id: sent.length }); }
    res.writeHead(404); res.end(JSON.stringify({ ok: false, description: "no such method" }));
  });
  await new Promise<void>((r) => server.listen(PORT, "127.0.0.1", r));
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "tome-notify-"));
  process.env.TOME_TELEGRAM_API = `http://127.0.0.1:${PORT}`;
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
});
beforeEach(async () => {
  userId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`n${Date.now()}${Math.floor(Math.random() * 1e6)}`]))!.id;
  sent.length = 0;
  updates = [];
  // each test starts with Telegram not set up, then turns it on when it needs it
  process.env.TOME_TELEGRAM_ENV = path.join(dir, "absent.env");
  resetTelegram();
});
function turnOnTelegram() {
  const f = path.join(dir, "telegram.env");
  fs.writeFileSync(f, `TELEGRAM_BOT_TOKEN=${TOKEN}\n`, { mode: 0o600 });
  process.env.TOME_TELEGRAM_ENV = f;
  resetTelegram();
}

test("which events are kept, and how they read", () => {
  expect(describeEvent({ type: "evaluation", fired: false })).toBeNull();
  expect(describeEvent({ type: "action", status: "practice", detail: "practice long 0.01 ETH" })).toEqual({ kind: "trade", title: "Practice trade", body: "practice long 0.01 ETH" });
  expect(describeEvent({ type: "action", ok: false, status: "rejected", detail: "no" })!.kind).toBe("rejected");
  expect(describeEvent({ type: "exit", reason: "stop", detail: "closed ETH" })!.title).toBe("Stop hit");
  expect(describeEvent({ type: "limit", scope: "strategy", name: "Dip buyer", detail: "at its budget" })).toEqual({ kind: "limit", title: "Strategy limit reached", body: "Dip buyer: at its budget" });
  expect(describeEvent({ type: "kill", detail: "Everything in live was stopped and closed." })!.kind).toBe("kill");
  expect(describeEvent({ type: "coach", flag: { coin: "ETH", line: "12x is above your rule of 5x." } })).toEqual({ kind: "coach", title: "Coach: ETH", body: "12x is above your rule of 5x." });
  expect(describeEvent({ type: "coach", flag: {} })).toBeNull();
});

test("events are pushed live, stored once, listed in pages and marked read", async () => {
  const live: any[] = [];
  const notify = makeNotifier((u, e) => { if (u === userId) live.push(e); });
  notify(userId, { type: "evaluation", strategyId: "s", fired: false });
  for (let i = 1; i <= 5; i++) notify(userId, { type: "action", status: "practice", detail: `trade ${i}`, strategyId: "s" });
  notify(userId, { type: "limit", scope: "account", detail: "down $60.00 today" });
  await flushNotifications();
  // the raw events went out as before, plus one "notification" push per stored notice
  expect(live.filter((e) => e.type === "evaluation").length).toBe(1);
  expect(live.filter((e) => e.type === "notification").length).toBe(6);
  expect(live.find((e) => e.type === "notification").notification.title).toBeTruthy();
  const first = await listNotifications(userId, { limit: 4 });
  expect(first.rows.length).toBe(4);
  expect(first.unread).toBe(6);
  expect(first.rows[0]!.kind).toBe("limit");
  expect(first.rows[0]!.data.scope).toBe("account");
  const second = await listNotifications(userId, { limit: 4, before: first.next! });
  expect(second.rows.length).toBe(2);
  expect(second.next).toBeNull();
  expect(await markRead(userId, [first.rows[0]!.id])).toBe(5);
  expect((await listNotifications(userId, { unread: true })).rows.length).toBe(5);
  expect(await markRead(userId)).toBe(0);
  expect(sent.length).toBe(0);
});

test("Telegram: not set up says so; then link by code, deliver, mute a kind, unlink", async () => {
  const off = await telegramStatus(userId);
  expect(off.configured).toBe(false);
  expect(off.why).toMatch(/not set up/);
  await expect(telegramLink(userId)).rejects.toThrow(/not set up/);

  turnOnTelegram();
  const link = await telegramLink(userId);
  expect(link.bot).toBe("tome_test_bot");
  expect(link.url).toBe(`https://t.me/tome_test_bot?start=${link.code}`);
  expect(link.say).toContain(`/start ${link.code}`);
  expect((await telegramStatus(userId)).linked).toBe(false);

  // a wrong code is refused, a bare /start gets the how-to, the right code links
  say(900, "/start 0000000000");
  say(901, "/start");
  expect(await telegramPollOnce()).toBe(0);
  expect(sent.find((m) => m.chat_id === 900)!.text).toMatch(/not valid/);
  expect(sent.find((m) => m.chat_id === 901)!.text).toMatch(/Link Telegram/);
  say(777, `/start ${link.code}`, "achi");
  expect(await telegramPollOnce()).toBe(1);
  const on = await telegramStatus(userId);
  expect(on.linked).toBe(true);
  expect(on.name).toBe("@achi");
  // the code works once
  say(778, `/start ${link.code}`);
  expect(await telegramPollOnce()).toBe(0);

  sent.length = 0;
  const notify = makeNotifier(() => {});
  notify(userId, { type: "exit", reason: "target", detail: "closed ETH (target) at 3500, +$12.00" });
  await flushNotifications();
  expect(sent).toEqual([{ chat_id: "777", text: "Target hit\nclosed ETH (target) at 3500, +$12.00" }]);

  expect(await setMuted(userId, ["exit", "nonsense"])).toEqual(["exit"]);
  notify(userId, { type: "exit", reason: "stop", detail: "closed ETH (stop)" });
  notify(userId, { type: "kill", detail: "Everything stopped." });
  await flushNotifications();
  expect(sent.length).toBe(2);
  expect(sent[1]!.text).toMatch(/^Everything stopped/);
  // muted on Telegram, still in the app
  expect((await listNotifications(userId)).rows.filter((r) => r.kind === "exit").length).toBe(2);

  await telegramUnlink(userId);
  notify(userId, { type: "kill", detail: "again" });
  await flushNotifications();
  expect(sent.length).toBe(2);
  expect((await telegramStatus(userId)).linked).toBe(false);
});
