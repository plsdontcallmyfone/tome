// One chat turn: stream the model's reply, run its tools (which produce live cards), loop until it
// is done. History is append-only (full assistant content, including thinking blocks, goes back
// unchanged), which keeps the prompt cache warm and satisfies preserved thinking.
import Anthropic from "@anthropic-ai/sdk";
import { q, one } from "@tome/db";
import { anthropic, claudeModel, directOnly, manifest } from "@tome/model";
import { distillChat } from "@tome/ideas";
import { TOOL_DEFS, runTool, type Card } from "./tools.ts";

export type Emit = (event: "text" | "card" | "status" | "done" | "error", data: unknown) => void;



async function history(chatId: string): Promise<Anthropic.Beta.BetaMessageParam[]> {
  const rows = await q<{ role: string; content: any }>("select role, content from messages where chat_id = $1 order by id", [chatId]);
  return rows.map((r) => ({ role: r.role === "assistant" ? "assistant" : "user", content: r.content }));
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

export async function chatTurn(userId: string, chatId: string, text: string, emit: Emit): Promise<void> {
  await save(chatId, "user", [{ type: "text", text }]);
  const client = anthropic();
  const m = manifest();
  for (let step = 0; step < 8; step++) {
    const messages = await history(chatId);
    const stream = client.beta.messages.stream({
      model: claudeModel(m.claude.model),
      max_tokens: 32000,
      ...directOnly(),
      cache_control: { type: "ephemeral" },
      output_config: { effort: m.claude.effort },
      system: m.prompts.chat,
      tools: TOOL_DEFS,
      messages,
    } as any);
    stream.on("text", (d: string) => emit("text", d));
    let msg: Anthropic.Beta.BetaMessage;
    try {
      msg = await stream.finalMessage();
    } catch (err) {
      // only an unparseable streamed tool input is retried; everything else surfaces
      if (!(err instanceof SyntaxError) || step >= 2) throw err;
      emit("status", "re-asking: a tool input did not parse");
      continue;
    }
    await save(chatId, "assistant", msg.content, m.version);
    if (msg.stop_reason === "refusal") { emit("error", "The model declined this request."); break; }
    if (msg.stop_reason === "pause_turn") continue;
    const uses = msg.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
    if (uses.length === 0) break;
    if (msg.stop_reason === "max_tokens") { emit("error", "The reply was cut off; try a shorter request."); break; }
    const results: Anthropic.Beta.BetaToolResultBlockParam[] = await Promise.all(
      uses.map(async (u) => {
        emit("status", `${u.name.replace(/_/g, " ")}...`);
        try {
          const out = await runTool(u.name, u.input, { userId, chatId });
          if (out.card) emit("card", out.card satisfies Card);
          return { type: "tool_result", tool_use_id: u.id, content: JSON.stringify(out.result), is_error: out.isError ?? false };
        } catch (e) {
          return { type: "tool_result", tool_use_id: u.id, content: JSON.stringify({ error: (e as Error).message }), is_error: true };
        }
      }),
    );
    await save(chatId, "tool", results);
  }
  emit("done", { chatId, model: m.version });
  // opted-in chats become scored ideas in the background (distillChat checks chats.train)
  void distillChat(chatId).catch((e) => console.error(`[ideas] distill ${chatId}: ${(e as Error).message}`));
}
