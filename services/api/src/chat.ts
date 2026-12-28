// One chat turn: stream the model's reply, run its tools (which produce live cards), loop until it
// is done. History is append-only (full assistant content, including thinking blocks, goes back
// unchanged), which keeps the prompt cache warm and satisfies preserved thinking.
//
// Browser tools (client-tools.ts) run in the extension's side panel, not here. When the model calls one,
// the server runs any server tools from the same message, parks their results in chats.pending, sends
// `tool_request` and ends the stream. The panel runs the browser tools and posts the results to
// /api/chat/:id/tool-results, which saves one tool row and resumes the loop.
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { q, one, config } from "@tome/db";
import { anthropic, claudeModel, directOnly, manifest } from "@tome/model";
import { distillChat } from "@tome/ideas";
import { allToolDefs, runTool, type Card } from "./tools.ts";
import { CLIENT_TOOL_DEFS, CLIENT_TOOL_NAMES } from "./client-tools.ts";
import { recordUsage, usageToday } from "./ops.ts";
import { wiredSignalsText } from "@tome/signals";
import { stepLabel, STILL_WORKING } from "./step-labels.ts";
import { accountSummary } from "./account.ts";
import { isAttachment, stable, type AttachBlock } from "./attachments.ts";

export type Emit = (event: "text" | "card" | "status" | "done" | "error" | "tool_request", data: unknown) => void;
/** strategyId: the chat was opened from that strategy's page, so the model is given its current draft to revise. */
/** retry: the user pressed Retry after a failed turn; their message is not stored a second time. */
/** attachments: photos and files the user attached, already checked (attachments.ts toBlocks). */
export interface TurnOpts { client: boolean; /** the caller is the extension: no prediction markets (surface.ts) */ ext?: boolean; signal?: AbortSignal; strategyId?: string; retry?: boolean; attachments?: AttachBlock[] }

/** One context line for a chat opened from a strategy's page; null when the strategy is not this user's. */
export async function strategyContext(userId: string, strategyId: string): Promise<string | null> {
  const s = await one<{ id: string; draft: unknown; status: string; revision: number }>("select id, draft, status, revision from strategies where id = $1 and user_id = $2 and agent_id is null", [strategyId, userId]);
  if (!s) return null;
  return `This chat was opened from the user's strategy ${s.id} (status ${s.status}, revision ${s.revision}). When they ask for a change, call revise_strategy with this id and the complete new draft. Its draft when this turn began: ${JSON.stringify(s.draft)}`;
}

type ToolResult = Anthropic.Beta.BetaToolResultBlockParam;
interface Pending { uses: { id: string; name: string; input: unknown }[]; server: ToolResult[] }

/** Screenshots kept in what the model sees; older ones become a short note (the stored rows keep them). */
const KEEP_IMAGES = 2;

/** Exported for tests. What the model sees of a chat: the stored rows, with older screenshots and attachments trimmed. */
export async function history(chatId: string): Promise<Anthropic.Beta.BetaMessageParam[]> {
  const rows = await q<{ role: string; content: any }>("select role, content from messages where chat_id = $1 order by id", [chatId]);
  const keep = Number(await config<number>("chat.attachments_keep").catch(() => 4));
  return trimHistory(rows, keep);
}

/** Exported for tests. Newest first: the last KEEP_IMAGES screenshots and the last `keep` user attachments stay whole. */
export function trimHistory(rows: { role: string; content: any }[], keep: number): Anthropic.Beta.BetaMessageParam[] {
  const msgs = rows.map((r) => ({ role: r.role === "assistant" ? "assistant" : "user", content: r.content })) as Anthropic.Beta.BetaMessageParam[];
  let seen = 0, attached = 0;
  for (let i = msgs.length - 1; i >= 0; i--) {
    const c = msgs[i]!.content;
    if (!Array.isArray(c)) continue;
    const user = rows[i]!.role === "user";
    // within a message too, the last block is the newest
    msgs[i]!.content = (c as any[]).slice().reverse().map((b: any) => {
      if (user && isAttachment(b)) {
        const name = String(b.title ?? "untitled");
        if (++attached > keep) return { type: "text", text: `[earlier attachment ${name} removed to save space]` };
        // an image block has no title field in the API: the name is ours, kept in the stored row only
        if (b.type === "image") { const { title: _t, ...img } = b; return img; }
        return b;
      }
      if (b.type === "tool_result" && Array.isArray(b.content)) {
        return { ...b, content: b.content.map((x: any) => (x.type === "image" ? (++seen > KEEP_IMAGES ? { type: "text", text: "[older screenshot removed to save space]" } : x) : x)) };
      }
      return b;
    }).reverse() as any;
  }
  return msgs;
}

async function save(chatId: string, role: "user" | "assistant" | "tool", content: unknown, modelVersion?: string) {
  await q("insert into messages (chat_id, role, content, model_version) values ($1,$2,$3,$4)", [chatId, role, JSON.stringify(content), modelVersion ?? null]);
}

export async function ensureChat(userId: string, chatId?: string): Promise<string> {
  if (chatId) {
    const c = await one<{ id: string }>("select id from chats where id = $1 and user_id = $2", [chatId, userId]);
    if (!c) throw new Error("no such chat");
    return c.id;
  }
  const u = await one<{ training_opt_in: boolean }>("select training_opt_in from users where id = $1", [userId]);
  const c = await one<{ id: string }>("insert into chats (user_id, train) values ($1,$2) returning id", [userId, u?.training_opt_in ?? false]);
  return c!.id;
}

/** A turn left waiting on the browser is closed with error results, so the history stays valid. */
async function closePending(chatId: string, why: string) {
  const c = await one<{ pending: Pending | null }>("select pending from chats where id = $1", [chatId]);
  if (!c?.pending) return;
  const results = orderResults(c.pending, new Map());
  for (const r of results) if (CLIENT_TOOL_NAMES.has(c.pending.uses.find((u) => u.id === r.tool_use_id)?.name ?? "")) { r.content = JSON.stringify({ error: why }); r.is_error = true; }
  await save(chatId, "tool", results);
  await q("update chats set pending = null where id = $1", [chatId]);
}

function orderResults(p: Pending, client: Map<string, ToolResult>): ToolResult[] {
  const server = new Map(p.server.map((r) => [r.tool_use_id, r]));
  return p.uses.map((u) => server.get(u.id) ?? client.get(u.id) ?? { type: "tool_result", tool_use_id: u.id, content: JSON.stringify({ error: "no result from the browser" }), is_error: true });
}

export async function chatTurn(userId: string, chatId: string, text: string, emit: Emit, opts: TurnOpts = { client: false }): Promise<void> {
  await closePending(chatId, "the user sent a new message before this finished");
  // attachments first, then the words: Anthropic's vision and PDF guides put images and documents before the question
  const content: unknown[] = [...(opts.attachments ?? [])];
  if (text.trim()) content.push({ type: "text", text });
  if (content.length === 0) throw new Error("Type a message or attach a file.");
  // a retry of a turn that failed before any reply was stored would otherwise repeat the message
  const last = opts.retry ? await one<{ role: string; content: any }>("select role, content from messages where chat_id = $1 order by id desc limit 1", [chatId]) : null;
  const same = last?.role === "user" && stable(last.content) === stable(content);
  if (!same) await save(chatId, "user", content);
  if (opts.client) await q("update chats set browser = true where id = $1", [chatId]);
  await runLoop(userId, chatId, emit, opts);
}

const ImageBlock = z.object({ type: z.literal("image"), source: z.object({ type: z.literal("base64"), media_type: z.enum(["image/jpeg", "image/png", "image/webp"]), data: z.string().max(5_000_000) }) });
const TextBlock = z.object({ type: z.literal("text"), text: z.string().max(200_000) });
export const ClientResults = z.object({
  results: z.array(z.object({
    tool_use_id: z.string(),
    content: z.union([z.string().max(200_000), z.array(z.union([TextBlock, ImageBlock])).max(8)]),
    is_error: z.boolean().optional(),
  })).min(1).max(16),
});

/** The side panel answers the browser tools it was asked to run; the loop continues. */
export async function resumeTurn(userId: string, chatId: string, body: z.infer<typeof ClientResults>, emit: Emit, opts: TurnOpts): Promise<void> {
  const c = await one<{ pending: Pending | null }>("select pending from chats where id = $1 and user_id = $2", [chatId, userId]);
  if (!c?.pending) throw new Error("this chat is not waiting on the browser");
  const asked = new Set(c.pending.uses.filter((u) => CLIENT_TOOL_NAMES.has(u.name)).map((u) => u.id));
  const client = new Map<string, ToolResult>();
  for (const r of body.results) {
    if (!asked.has(r.tool_use_id)) throw new Error(`unexpected result for ${r.tool_use_id}`);
    client.set(r.tool_use_id, { type: "tool_result", tool_use_id: r.tool_use_id, content: r.content as any, is_error: r.is_error ?? false });
  }
  // claim the pending turn atomically so a double post cannot save two tool rows
  const claimed = await one("update chats set pending = null where id = $1 and pending is not null returning id", [chatId]);
  if (!claimed) throw new Error("this chat is not waiting on the browser");
  await save(chatId, "tool", orderResults(c.pending, client));
  await runLoop(userId, chatId, emit, opts);
}

/** Steps a turn may take: more in the extension, where browser work takes many small steps. */
const MAX_STEPS = { web: 8, extension: 30 };
/** The last sentence of a turn that used every step it had, so it never ends in silence. */
export const MAX_STEPS_NOTE = "I stopped here because this took more steps than one reply allows. Say continue and I will pick it up.";

async function runLoop(userId: string, chatId: string, emit: Emit, opts: TurnOpts): Promise<void> {
  const client = anthropic();
  const m = manifest();
  const chat = await one<{ browser: boolean }>("select browser from chats where id = $1", [chatId]);
  // a chat that ever ran in the extension keeps the browser tools defined, so its history stays valid
  const browser = opts.client || Boolean(chat?.browser);
  const tools = browser ? [...allToolDefs(), ...CLIENT_TOOL_DEFS] : allToolDefs();
  // The tools and these blocks are the cached prefix: byte for byte the same on every turn of every user.
  // The list of signals comes from the reader registry, so the prompt cannot drift from what is wired.
  const system: Anthropic.Beta.BetaTextBlockParam[] = [{ type: "text", text: m.prompts.chat.replace("{{signals}}", wiredSignalsText()) }];
  if (browser) system.push({ type: "text", text: m.prompts.browser });
  // a breakpoint on the last fixed block, so per-request blocks after it never break the cache before it
  system[system.length - 1]!.cache_control = { type: "ephemeral" };
  // per-request context goes after the breakpoint, read once per turn
  const [about, account] = await Promise.all([opts.strategyId ? strategyContext(userId, opts.strategyId) : null, accountSummary(userId)]);
  if (account) system.push({ type: "text", text: account });
  if (about) system.push({ type: "text", text: about });
  const maxSteps = opts.client ? MAX_STEPS.extension : MAX_STEPS.web;
  const maxTokens = m.claude.maxTokens ?? 32000;
  // read once; each step appends what it saves, exactly as history() would read it back
  const messages = await history(chatId);
  let paused = false, ended = false;
  for (let step = 0; step < maxSteps; step++) {
    if (opts.signal?.aborted) { ended = true; break; }
    // the daily spend cap (config limits.llm_daily_usd) is checked before every model call
    const spend = await usageToday(userId);
    if (spend.over) { emit("error", spend.global ? "tome has reached today's usage limit for everyone. It resets at midnight UTC." : `You have reached today's usage limit ($${spend.capUsd}). It resets at midnight UTC.`); ended = true; break; }
    if (step > 0) emit("status", STILL_WORKING);
    const stream = client.beta.messages.stream({
      model: claudeModel(m.claude.model),
      max_tokens: maxTokens,
      ...directOnly(),
      cache_control: { type: "ephemeral" },
      output_config: { effort: m.claude.effort },
      system,
      tools,
      messages,
    } as any, { signal: opts.signal });
    let streamed = "";
    stream.on("text", (d: string) => { streamed += d; emit("text", d); });
    let msg: Anthropic.Beta.BetaMessage;
    try {
      msg = await stream.finalMessage();
    } catch (err) {
      // only an unparseable streamed tool input is retried (the step is asked again from the same history)
      const retry = err instanceof SyntaxError && step < 2 && !opts.signal?.aborted;
      // otherwise what the user already read stays in the chat, so a reload shows the same thing
      if (!retry && streamed.trim()) await save(chatId, "assistant", [{ type: "text", text: streamed }], m.version);
      if (opts.signal?.aborted) { ended = true; break; } // the user stopped it
      if (!retry) throw err;
      emit("status", STILL_WORKING);
      continue;
    }
    await save(chatId, "assistant", msg.content, m.version);
    messages.push({ role: "assistant", content: msg.content as any });
    void recordUsage(userId, claudeModel(m.claude.model), "chat", msg.usage).catch((e) => console.error(`[usage] ${(e as Error).message}`));
    if (msg.stop_reason === "refusal") { emit("error", "The model declined this request."); ended = true; break; }
    if (msg.stop_reason === "pause_turn") continue;
    const uses = msg.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
    if (uses.length === 0) { ended = true; break; }
    if (msg.stop_reason === "max_tokens") {
      // a cut-off tool call would leave history invalid; answer it with an error
      await save(chatId, "tool", uses.map((u) => ({ type: "tool_result", tool_use_id: u.id, content: JSON.stringify({ error: "cut off" }), is_error: true })));
      emit("error", "The reply was cut off. Try asking for less at once.");
      ended = true;
      break;
    }
    const clientUses = uses.filter((u) => CLIENT_TOOL_NAMES.has(u.name));
    const serverUses = uses.filter((u) => !CLIENT_TOOL_NAMES.has(u.name));
    // one live line: the label of the first tool of this step (tools of a step run together)
    if (serverUses.length > 0) emit("status", stepLabel(serverUses[0]!.name, serverUses[0]!.input));
    const server: ToolResult[] = await Promise.all(
      serverUses.map(async (u) => {
        try {
          const out = await runTool(u.name, u.input, { userId, chatId, ext: Boolean(opts.ext || opts.client) });
          if (out.card) emit("card", out.card satisfies Card);
          return { type: "tool_result", tool_use_id: u.id, content: JSON.stringify(out.result), is_error: out.isError ?? false } as ToolResult;
        } catch (e) {
          return { type: "tool_result", tool_use_id: u.id, content: JSON.stringify({ error: (e as Error).message }), is_error: true } as ToolResult;
        }
      }),
    );
    if (clientUses.length > 0 && opts.client) {
      const pending: Pending = { uses: uses.map((u) => ({ id: u.id, name: u.name, input: u.input })), server };
      await q("update chats set pending = $2 where id = $1", [chatId, JSON.stringify(pending)]);
      emit("tool_request", { chatId, calls: clientUses.map((u) => ({ id: u.id, name: u.name, input: u.input })) });
      paused = true;
      break;
    }
    // outside the extension the browser tools cannot run; say so to the model
    const unavailable: ToolResult[] = clientUses.map((u) => ({ type: "tool_result", tool_use_id: u.id, content: JSON.stringify({ error: "browser tools only work in the tome extension's side panel" }), is_error: true }));
    const all = new Map([...server, ...unavailable].map((r) => [r.tool_use_id, r]));
    const results = uses.map((u) => all.get(u.id)!);
    await save(chatId, "tool", results);
    messages.push({ role: "user", content: results });
    // a trade request ends the turn: the card carries Approve and Reject, and the model is not called again
    // to think it over (docs/KEYS.md N5). The approve button talks to the API directly.
    if (uses.some((u) => u.name === "propose_trade" && all.get(u.id)?.is_error === false)) { ended = true; break; }
    // a question with choices ends the turn too: the user answers by tapping a chip (their next message)
    if (uses.some((u) => u.name === "ask_choice" && all.get(u.id)?.is_error === false)) { ended = true; break; }
  }
  if (!paused && !ended) {
    // every step was used and the last one still wanted tools: end on a sentence, saved so a reload shows it
    emit("text", MAX_STEPS_NOTE);
    await save(chatId, "assistant", [{ type: "text", text: MAX_STEPS_NOTE }], m.version);
  }
  emit("done", { chatId, model: m.version, pending: paused });
  // opted-in chats become scored ideas in the background (distillChat checks chats.train)
  if (!paused) void distillChat(chatId).catch((e) => console.error(`[ideas] distill ${chatId}: ${(e as Error).message}`));
}
