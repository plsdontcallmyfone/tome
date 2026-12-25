// Photos and files in chat (no model calls, no money): the checks on what may be attached, the stored user
// content, what the model is sent (older attachments trimmed, names taken off image blocks), Retry with
// attachments, the ideas transcript that must never carry an attachment's content, and the HTTP route
// (limits, a refusal before any model call, the body cap).
import { test, expect, beforeAll, afterAll, vi } from "vitest";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { q, one } from "@tome/db";

const script: { text?: string; fail?: Error }[] = [];
const seen: any[] = [];

vi.mock("@tome/model", async (orig) => {
  const real: any = await orig();
  return {
    ...real,
    anthropic: () => ({
      beta: {
        messages: {
          stream: (params: any) => {
            seen.push(JSON.parse(JSON.stringify(params.messages)));
            const step = script.shift() ?? { text: "ok" };
            return {
              on: () => {},
              finalMessage: async () => {
                if (step.fail) throw step.fail;
                return { content: [{ type: "text", text: step.text ?? "ok" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } };
              },
            };
          },
        },
      },
    }),
  };
});

const { chatTurn, ensureChat, trimHistory } = await import("../src/chat.ts");
const { toBlocks, attachLimits, AttachmentError, sniff } = await import("../src/attachments.ts");
const { transcriptOf } = await import("@tome/ideas");

// the smallest real files: a 1x1 PNG, a JPEG header, a GIF header, a WebP header, a PDF header
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
const b64 = (bytes: number[] | string) => Buffer.from(typeof bytes === "string" ? bytes : Uint8Array.from(bytes)).toString("base64");
const JPEG = b64([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const GIF = b64("GIF89a\x01\x00\x01\x00\x00\x00\x00;");
const WEBP = b64("RIFF\x1a\x00\x00\x00WEBPVP8 ");
const PDF = b64("%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n");

let userId = "";
let L: Awaited<ReturnType<typeof attachLimits>>;
beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("run with TOME_DATABASE_URL=postgres:///tome_test (or a tome_test_* copy)");
  userId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`att${Date.now()}`]))!.id;
  L = await attachLimits();
});

const collector = () => ((_ev: string, _d: unknown) => {}) as any;
const rows = (chatId: string) => q<{ role: string; content: any }>("select role, content from messages where chat_id = $1 order by id", [chatId]);
const refuse = (fn: () => unknown, re: RegExp) => { let e: unknown; try { fn(); } catch (x) { e = x; } expect(e).toBeInstanceOf(AttachmentError); expect((e as Error).message).toMatch(re); };

test("limits come from config", async () => {
  const c = await q<{ key: string; value: any }>("select key, value from config where key like 'chat.%'");
  const v = Object.fromEntries(c.map((r) => [r.key, r.value]));
  expect(L.max).toBe(Number(v["chat.attachments_max"]));
  expect(L.maxMb).toBe(Number(v["chat.attachment_max_mb"]));
  expect(L.keep).toBe(Number(v["chat.attachments_keep"]));
  expect(L.types).toContain("application/pdf");
});

test("first bytes name the real type", () => {
  expect(sniff(Buffer.from(PNG, "base64"))).toBe("image/png");
  expect(sniff(Buffer.from(JPEG, "base64"))).toBe("image/jpeg");
  expect(sniff(Buffer.from(GIF, "base64"))).toBe("image/gif");
  expect(sniff(Buffer.from(WEBP, "base64"))).toBe("image/webp");
  expect(sniff(Buffer.from(PDF, "base64"))).toBe("application/pdf");
  expect(sniff(Buffer.from("hello"))).toBeNull();
});

test("each kind becomes the block the model reads, with its name kept", () => {
  const out = toBlocks([
    { name: "chart.png", mediaType: "image/png", data: PNG },
    { name: "report.pdf", mediaType: "application/pdf", data: PDF },
    { name: "trades.csv", mediaType: "text/csv", data: "coin,size\nBTC,1\n" },
  ], L);
  expect(out[0]).toEqual({ type: "image", source: { type: "base64", media_type: "image/png", data: PNG }, title: "chart.png" });
  expect(out[1]).toEqual({ type: "document", source: { type: "base64", media_type: "application/pdf", data: PDF }, title: "report.pdf" });
  expect(out[2]).toEqual({ type: "document", source: { type: "text", media_type: "text/plain", data: "coin,size\nBTC,1\n" }, title: "trades.csv" });
});

test("too many, too large, the wrong type, a disguised file, and broken base64 are refused", () => {
  const one = { name: "a.png", mediaType: "image/png", data: PNG };
  refuse(() => toBlocks(Array.from({ length: L.max + 1 }, () => one), L), /up to \d+ files/);
  refuse(() => toBlocks([{ name: "big.png", mediaType: "image/png", data: PNG + "A".repeat(L.maxMb * 1_000_000) }], L), /too large/);
  refuse(() => toBlocks([{ name: "x.svg", mediaType: "image/svg+xml", data: b64("<svg/>") }], L), /not supported/);
  refuse(() => toBlocks([{ name: "doc.docx", mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", data: b64("PK\x03\x04") }], L), /not supported/);
  // a PDF that says it is a PNG, and a script that says it is a PDF
  refuse(() => toBlocks([{ name: "fake.png", mediaType: "image/png", data: PDF }], L), /not the kind of file/);
  refuse(() => toBlocks([{ name: "fake.pdf", mediaType: "application/pdf", data: b64("#!/bin/sh\necho hi\n") }], L), /not the kind of file/);
  refuse(() => toBlocks([{ name: "bad.png", mediaType: "image/png", data: "not base64!" }], L), /could not be read/);
  refuse(() => toBlocks([{ name: "long.txt", mediaType: "text/plain", data: "a".repeat(L.textMaxChars + 1) }], L), /too long/);
  refuse(() => toBlocks([{ name: "bin.txt", mediaType: "text/plain", data: "a\u0000b" }], L), /not look like a text file/);
  // a narrower config list wins over what the code knows
  refuse(() => toBlocks([one], { ...L, types: ["application/pdf"] }), /not supported/);
  // names are one clean line
  expect(toBlocks([{ name: "a\nb\u0007.png", mediaType: "image/png", data: PNG }], L)[0]!.title).toBe("a b .png");
});

test("a message with attachments is stored as the blocks then the words; the model gets no image title", async () => {
  script.length = 0; seen.length = 0;
  const chatId = await ensureChat(userId);
  const attachments = toBlocks([{ name: "chart.png", mediaType: "image/png", data: PNG }, { name: "notes.md", mediaType: "text/markdown", data: "# BTC\nlong" }], L);
  await chatTurn(userId, chatId, "what do you see", collector(), { client: false, attachments });
  const stored = await rows(chatId);
  expect(stored[0]!.role).toBe("user");
  expect(stored[0]!.content.map((b: any) => b.type)).toEqual(["image", "document", "text"]);
  expect(stored[0]!.content[0].title).toBe("chart.png");
  const sent = seen[0][0].content;
  expect(sent[0]).toEqual({ type: "image", source: { type: "base64", media_type: "image/png", data: PNG } });
  expect(sent[1]).toMatchObject({ type: "document", title: "notes.md", source: { type: "text", media_type: "text/plain" } });
  expect(sent[2]).toEqual({ type: "text", text: "what do you see" });
});

test("files alone, with no words, are a message", async () => {
  script.length = 0;
  const chatId = await ensureChat(userId);
  await chatTurn(userId, chatId, "", collector(), { client: false, attachments: toBlocks([{ name: "r.pdf", mediaType: "application/pdf", data: PDF }], L) });
  const stored = await rows(chatId);
  expect(stored[0]!.content).toHaveLength(1);
  expect(stored[0]!.content[0].type).toBe("document");
  await expect(chatTurn(userId, chatId, "  ", collector(), { client: false })).rejects.toThrow(/Type a message/);
});

test("Retry with attachments does not store the message twice", async () => {
  script.length = 0;
  script.push({ fail: new Error("529 overloaded") }, { text: "Here it is." });
  const chatId = await ensureChat(userId);
  const mk = () => toBlocks([{ name: "chart.png", mediaType: "image/png", data: PNG }, { name: "r.pdf", mediaType: "application/pdf", data: PDF }], L);
  await chatTurn(userId, chatId, "read these", collector(), { client: false, attachments: mk() }).catch(() => null);
  await chatTurn(userId, chatId, "read these", collector(), { client: false, retry: true, attachments: mk() });
  const stored = await rows(chatId);
  expect(stored.filter((r) => r.role === "user").length).toBe(1);
  expect(stored.at(-1)).toMatchObject({ role: "assistant", content: [{ type: "text", text: "Here it is." }] });
  // the same words with different files is a new message, even on retry
  script.push({ fail: new Error("529 overloaded") });
  await chatTurn(userId, chatId, "again", collector(), { client: false, attachments: mk() }).catch(() => null);
  await chatTurn(userId, chatId, "again", collector(), { client: false, retry: true, attachments: mk().slice(0, 1) });
  expect((await rows(chatId)).filter((r) => r.role === "user").length).toBe(3);
});

test("history keeps the newest attachments whole and older ones as a note; screenshots trim on their own", () => {
  const img = (n: string) => ({ type: "image", source: { type: "base64", media_type: "image/png", data: PNG }, title: n });
  const doc = (n: string) => ({ type: "document", source: { type: "base64", media_type: "application/pdf", data: PDF }, title: n });
  const shot = { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } };
  const stored = [
    { role: "user", content: [img("old1.png"), doc("old2.pdf"), { type: "text", text: "first" }] },
    { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "screenshot", input: {} }] },
    { role: "tool", content: [{ type: "tool_result", tool_use_id: "t1", content: [shot] }] },
    { role: "assistant", content: [{ type: "tool_use", id: "t2", name: "screenshot", input: {} }] },
    { role: "tool", content: [{ type: "tool_result", tool_use_id: "t2", content: [shot] }] },
    { role: "assistant", content: [{ type: "tool_use", id: "t3", name: "screenshot", input: {} }] },
    { role: "tool", content: [{ type: "tool_result", tool_use_id: "t3", content: [shot] }] },
    { role: "user", content: [img("new1.png"), doc("new2.pdf"), { type: "text", text: "second" }] },
  ];
  const before = JSON.stringify(stored);
  const out = trimHistory(stored, 3) as any[];
  // the stored rows are not changed
  expect(JSON.stringify(stored)).toBe(before);
  // newest message: both whole, the image without its title
  expect(out[7].content[0]).toEqual(shot);
  expect(out[7].content[1]).toMatchObject({ type: "document", title: "new2.pdf" });
  // older message: one of three kept (keep = 3 counted from the newest), the rest a note
  expect(out[0].content[0]).toEqual({ type: "text", text: "[earlier attachment old1.png removed to save space]" });
  expect(out[0].content[1]).toMatchObject({ type: "document", title: "old2.pdf" });
  expect(out[0].content[2]).toEqual({ type: "text", text: "first" });
  // screenshots: the newest two stay, the oldest is a note
  expect(out[6].content[0].content[0]).toEqual(shot);
  expect(out[4].content[0].content[0]).toEqual(shot);
  expect(out[2].content[0].content[0]).toEqual({ type: "text", text: "[older screenshot removed to save space]" });
  // tool rows go as the user role, as before
  expect(out[2].role).toBe("user");
});

test("the ideas transcript names attachments and never carries their content", () => {
  const t = transcriptOf([{ role: "user", content: [
    { type: "image", source: { type: "base64", media_type: "image/png", data: PNG }, title: "chart.png" },
    { type: "document", source: { type: "text", media_type: "text/plain", data: "SECRET 123456" }, title: "notes.txt" },
    { type: "text", text: "long BTC" },
  ] }]);
  expect(t).toContain("user attached a photo: chart.png");
  expect(t).toContain("user attached a file: notes.txt");
  expect(t).toContain("user: long BTC");
  expect(t).not.toContain(PNG.slice(0, 20));
  expect(t).not.toContain("SECRET");
});

// ---- the HTTP route, against its own API (no model call happens on these paths) ----
const PORT = 12236;
const BASE = `http://127.0.0.1:${PORT}`;
let api: ChildProcess;
const NAME = `atth_${Date.now().toString(36)}`.slice(0, 24);
const post = (route: string, body: unknown) => fetch(BASE + route, { method: "POST", headers: { "content-type": "application/json", "x-tome-user": NAME }, body: typeof body === "string" ? body : JSON.stringify(body) });

beforeAll(async () => {
  api = spawn("npx", ["tsx", "src/server.ts"], {
    cwd: path.join(import.meta.dirname, ".."),
    env: { ...process.env, TOME_API_PORT: String(PORT), TOME_DEV_AUTH: "1", TOME_ENGINE: "0", TOME_IDEAS: "0", TOME_COACH: "0", TOME_AGENTS: "0", TOME_SETTLE: "0", TOME_TELEGRAM: "0", TOME_RECEIPTS: "0" },
    stdio: "ignore",
  });
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`${BASE}/api/health`)).ok) break; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
    if (i === 119) throw new Error("the API did not start");
  }
}, 90_000);
afterAll(async () => { api?.kill(); });

test("GET /api/chat/limits gives the composer its limits from config", async () => {
  const r = await fetch(`${BASE}/api/chat/limits`, { headers: { "x-tome-user": NAME } });
  expect(r.status).toBe(200);
  const j = await r.json();
  expect(j).toEqual({ max: L.max, maxMb: L.maxMb, maxBytes: L.maxBytes, imageMaxPx: L.imageMaxPx, textMaxChars: L.textMaxChars, types: L.types });
});

test("POST /api/chat refuses a bad attachment with a sentence, before a chat or a model call", async () => {
  const chats = async () => Number((await one<{ n: string }>("select count(*) as n from chats c join users u on u.id = c.user_id where u.username = $1", [NAME]))?.n ?? 0);
  const n0 = await chats();
  let r = await post("/api/chat", { message: "look", attachments: [{ name: "fake.png", mediaType: "image/png", data: PDF }] });
  expect(r.status).toBe(400);
  expect((await r.json()).error).toMatch(/not the kind of file/);
  r = await post("/api/chat", { message: "", attachments: [] });
  expect(r.status).toBe(400);
  expect((await r.json()).error).toMatch(/Type a message or attach a file/);
  expect(await chats()).toBe(n0);
});

test("the chat body cap comes from config and answers 413 in words", async () => {
  const huge = JSON.stringify({ message: "x", attachments: [{ name: "a.pdf", mediaType: "application/pdf", data: "A".repeat(L.bodyMb * 1_000_000 + 10) }] });
  const r = await post("/api/chat", huge).catch((e) => e as Error);
  // the server may close the connection while the client is still sending; either way nothing is stored
  if (r instanceof Response) {
    expect(r.status).toBe(413);
    expect((await r.json()).error).toMatch(/too much to send/);
  }
  // other routes keep the 200 KB cap
  const r2 = await post("/api/me/profile", JSON.stringify({ name: "a".repeat(300_000) }));
  expect(r2.status).toBe(413);
}, 60_000);
