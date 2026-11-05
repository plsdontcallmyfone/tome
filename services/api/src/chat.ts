// One chat turn: stream the model's reply, run its tools (which produce live cards), loop until it
// is done. History is append-only (full assistant content, including thinking blocks, goes back
// unchanged), which keeps the prompt cache warm and satisfies preserved thinking.
import Anthropic from "@anthropic-ai/sdk";
import { q, one } from "@tome/db";
import { anthropic, CHAT_MODEL, CHAT_EFFORT } from "./llm.ts";
import { TOOL_DEFS, runTool, type Card } from "./tools.ts";

export type Emit = (event: "text" | "card" | "status" | "done" | "error", data: unknown) => void;

const SYSTEM = `You are tome, a trading assistant. People tell you what they think will happen in the world or the markets, and you help them turn it into a strategy that runs from their own wallet.

How you work:
- Every number you state comes from a tool result in this conversation (market_quote, read_signal, rank_expressions). If you do not have a number, say so; never estimate prices, funding, volumes or odds from memory.
- When an idea could be traded more than one way, call rank_expressions to find the fastest horse: the market that moves most and soonest if the idea is right, for the least risk. Explain the pick in one or two sentences with its numbers.
- When the user wants to act on an idea, call draft_strategy. Signals are what to watch, triggers are conditions that must ALL be true, actions are what to do. Always include a stop (stopPct, loss on the position) unless the user explicitly refuses one, and set limits that match what they said. Size is margin in USD; the position is margin times leverage, so say both. If they gave no size, ask, or use a small size and say so.
- Strategies are saved as drafts. The user reads them and presses start, choosing practice (pretend money at real prices), alerts only, or live. You never start one and nothing trades from chat.
- Venues: Hyperliquid perps (crypto, plus stocks, forex and commodities listed there). Solana spot is coming with the mandate deploy; say so if asked.
- Signals wired today: price, funding, open_interest, indicator (rsi, sma), fear_greed, polymarket. Others (x_posts, news, wallets, calendar, forecasts) are not wired yet; say that rather than drafting a strategy that depends on them.
- Write short, plain, connected sentences. No hype, no promises about returns, no em dashes.`;

async function history(chatId: string): Promise<Anthropic.Beta.BetaMessageParam[]> {
  const rows = await q<{ role: string; content: any }>("select role, content from messages where chat_id = $1 order by id", [chatId]);
  return rows.map((r) => ({ role: r.role === "assistant" ? "assistant" : "user", content: r.content }));
}

async function save(chatId: string, role: "user" | "assistant" | "tool", content: unknown) {
  await q("insert into messages (chat_id, role, content) values ($1,$2,$3)", [chatId, role, JSON.stringify(content)]);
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
  for (let step = 0; step < 8; step++) {
    const messages = await history(chatId);
    const stream = client.beta.messages.stream({
      model: CHAT_MODEL,
      max_tokens: 32000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      cache_control: { type: "ephemeral" },
      output_config: { effort: CHAT_EFFORT },
      system: SYSTEM,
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
    await save(chatId, "assistant", msg.content);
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
  emit("done", { chatId });
}
