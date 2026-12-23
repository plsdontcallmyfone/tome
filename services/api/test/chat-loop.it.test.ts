// The turn loop with a scripted model (no model calls, no money): step status, history kept in memory
// across steps (and equal to what is stored), the closing sentence after the last step, partial text kept
// on a failure, the friendly 402, and a retry that does not store the message twice.
import { test, expect, beforeAll, vi } from "vitest";
import { q, one } from "@tome/db";

type Step = { text?: string; tool?: { name: string; input: unknown }; fail?: Error };
const script: Step[] = [];
const seen: any[] = [];
const systems: any[] = [];

vi.mock("@tome/model", async (orig) => {
  const real: any = await orig();
  let n = 0;
  return {
    ...real,
    anthropic: () => ({
      beta: {
        messages: {
          stream: (params: any) => {
            seen.push(JSON.parse(JSON.stringify(params.messages)));
            systems.push(JSON.parse(JSON.stringify(params.system)));
            const step = script.shift() ?? { text: "ok" };
            const handlers: ((d: string) => void)[] = [];
            return {
              on: (ev: string, cb: (d: string) => void) => { if (ev === "text") handlers.push(cb); },
              finalMessage: async () => {
                if (step.text) for (const h of handlers) h(step.text);
                if (step.fail) throw step.fail;
                const content: any[] = [];
                if (step.text) content.push({ type: "text", text: step.text });
                if (step.tool) content.push({ type: "tool_use", id: `toolu_${++n}`, name: step.tool.name, input: step.tool.input });
                return { content, stop_reason: step.tool ? "tool_use" : "end_turn", usage: { input_tokens: 1, output_tokens: 1 } };
              },
            };
          },
        },
      },
    }),
  };
});

const { chatTurn, ensureChat, MAX_STEPS_NOTE } = await import("../src/chat.ts");
const { chatError, MODEL_UNAVAILABLE, resetAlerts } = await import("../src/chat-errors.ts");

let userId = "";
beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("run with TOME_DATABASE_URL=postgres:///tome_test (or a tome_test_* copy)");
  userId = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`loop${Date.now()}`]))!.id;
});

function collector() {
  const events: { ev: string; data: any }[] = [];
  return { events, emit: ((ev: string, data: unknown) => { events.push({ ev, data }); }) as any };
}
const rows = (chatId: string) => q<{ role: string; content: any }>("select role, content from messages where chat_id = $1 order by id", [chatId]);

test("a tool step shows its label, then Still working, and the next step sees the stored history", async () => {
  script.length = 0; seen.length = 0;
  script.push({ text: "Let me check.", tool: { name: "no_such_tool", input: {} } }, { text: "Done." });
  const chatId = await ensureChat(userId);
  const c = collector();
  await chatTurn(userId, chatId, "hello", c.emit);
  const statuses = c.events.filter((e) => e.ev === "status").map((e) => e.data);
  expect(statuses).toEqual(["Working", "Still working"]);
  expect(c.events.at(-1)!.ev).toBe("done");
  // the second model call got exactly what is stored: user, assistant with the tool call, the tool result
  const stored = (await rows(chatId)).slice(0, 3).map((r) => ({ role: r.role === "assistant" ? "assistant" : "user", content: r.content }));
  expect(seen[1]).toEqual(stored);
  expect(seen[1][2].content[0]).toMatchObject({ type: "tool_result", is_error: true });
});

test("using every step ends on a sentence, which is stored", async () => {
  script.length = 0;
  for (let i = 0; i < 8; i++) script.push({ tool: { name: "no_such_tool", input: {} } });
  const chatId = await ensureChat(userId);
  const c = collector();
  await chatTurn(userId, chatId, "loop", c.emit);
  expect(c.events.filter((e) => e.ev === "text").map((e) => e.data).join("")).toBe(MAX_STEPS_NOTE);
  const last = (await rows(chatId)).at(-1)!;
  expect(last).toMatchObject({ role: "assistant", content: [{ type: "text", text: MAX_STEPS_NOTE }] });
});

test("a failure keeps the text already shown, and a 402 reads as the model being unavailable", async () => {
  script.length = 0;
  script.push({ text: "Partly there", fail: new Error("402 {\"error\":{\"message\":\"This request requires more credits\"}}") });
  const chatId = await ensureChat(userId);
  const c = collector();
  let err: unknown = null;
  try { await chatTurn(userId, chatId, "explain", c.emit); } catch (e) { err = e; }
  expect(err).toBeTruthy();
  const stored = await rows(chatId);
  expect(stored.at(-1)).toMatchObject({ role: "assistant", content: [{ type: "text", text: "Partly there" }] });
  resetAlerts();
  const told: { userId: string; event: any }[] = [];
  const admin = (await one<{ id: string }>("insert into users (username, is_admin) values ($1, true) returning id", [`loopadmin${Date.now()}`]))!.id;
  const msg = chatError(err, (u, event) => told.push({ userId: u, event }));
  expect(msg).toBe(MODEL_UNAVAILABLE);
  expect(msg).not.toMatch(/openrouter|credits|402/i);
  await new Promise((r) => setTimeout(r, 200));
  expect(told.some((t) => t.userId === admin && t.event.type === "ops_alert" && /credits/i.test(t.event.detail))).toBe(true);
  // a second failure inside the window does not alert again
  const before = told.length;
  chatError(err, (u, event) => told.push({ userId: u, event }));
  await new Promise((r) => setTimeout(r, 100));
  expect(told.length).toBe(before);
  await q("update users set is_admin = false where id = $1", [admin]);
});

test("Retry after a failure with no reply does not store the message twice", async () => {
  script.length = 0;
  script.push({ fail: new Error("529 overloaded") }, { text: "Here it is." });
  const chatId = await ensureChat(userId);
  await chatTurn(userId, chatId, "again please", collector().emit).catch(() => null);
  await chatTurn(userId, chatId, "again please", collector().emit, { client: false, retry: true });
  const stored = await rows(chatId);
  expect(stored.filter((r) => r.role === "user").length).toBe(1);
  expect(stored.at(-1)).toMatchObject({ role: "assistant", content: [{ type: "text", text: "Here it is." }] });
});

test("the account block comes after the cache breakpoint, once per turn, with the user's practice cash", async () => {
  script.length = 0; systems.length = 0;
  script.push({ text: "Hi." });
  const chatId = await ensureChat(userId);
  await chatTurn(userId, chatId, "how much cash do I have", collector().emit);
  const sys = systems[0] as any[];
  const bp = sys.findIndex((b) => b.cache_control);
  const acct = sys.findIndex((b) => String(b.text).startsWith("The user's account at the start of this turn"));
  expect(bp).toBeGreaterThanOrEqual(0);
  expect(acct).toBeGreaterThan(bp);
  expect(sys[acct].cache_control).toBeUndefined();
  expect(sys[acct].text).toMatch(/Practice USDC: cash \$[\d,]+\.\d\d/);
});

test("ask_choice ends the turn: no further model call, a choices card, and the next message is the tap", async () => {
  script.length = 0; seen.length = 0;
  script.push({ tool: { name: "ask_choice", input: { question: "How much SOL?", options: ["$100", "$500"] } } }, { text: "should not be reached" });
  const chatId = await ensureChat(userId);
  const c = collector();
  await chatTurn(userId, chatId, "buy some SOL", c.emit);
  expect(seen.length).toBe(1);
  expect(c.events.filter((e) => e.ev === "card").map((e) => e.data)).toEqual([{ kind: "choices", data: { question: "How much SOL?", options: ["$100", "$500"], allowCustom: false } }]);
  expect(c.events.at(-1)!.ev).toBe("done");
  expect(script.length).toBe(1);
  script.length = 0;
});
