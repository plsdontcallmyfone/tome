// A chat for the account and choices checks (apps/web/e2e/account-chips.mjs), run for real with no model:
// a my_account card, a practice ETH long that was approved (so it filled and has follow-up chips), a second
// practice request still waiting (its card shows "Cash after"), and an ask_choice last, so its chips are live.
// Uses the dev user "owner". Prints the chat id.
// Run: cd services/api && TOME_DATABASE_URL=postgres:///<a tome_test db> npx tsx evals/account-seed.ts
import { q, one, db } from "@tome/db";
import { approveTrade } from "@tome/executor";
import { runTool } from "../src/tools.ts";

if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("set TOME_DATABASE_URL to a tome_test database");
const user = (await one<{ id: string }>("select id from users where username = 'owner'"))
  ?? (await one<{ id: string }>("insert into users (username) values ('owner') returning id"));
const userId = user!.id;
const chatId = (await one<{ id: string }>("insert into chats (user_id, title, train) values ($1, 'Account and choices', false) returning id", [userId]))!.id;

const save = (role: string, content: unknown) => q("insert into messages (chat_id, role, content, model_version) values ($1,$2,$3,$4)", [chatId, role, JSON.stringify(content), role === "assistant" ? "seed" : null]);
await save("user", [{ type: "text", text: "What do I have, and buy some ETH" }]);
let n = 0;
const kinds: string[] = [];
async function call(name: string, input: unknown) {
  const id = `toolu_acct_${++n}`;
  const out = await runTool(name, input, { userId, chatId });
  await save("assistant", [{ type: "text", text: `Calling ${name}.` }, { type: "tool_use", id, name, input }]);
  await save("tool", [{ type: "tool_result", tool_use_id: id, content: JSON.stringify(out.result), is_error: out.isError ?? false }]);
  kinds.push(`${name}:${out.card?.kind ?? (out.isError ? `error ${JSON.stringify(out.result).slice(0, 120)}` : "none")}`);
  return out;
}
const plan = "A small practice long on ETH, closed by the stop.";
const filled = await call("propose_trade", { venue: "hyperliquid", market: "ETH", side: "long", sizeUsd: 100, leverage: 2, stopPct: 10, mode: "practice", plan });
const reqId = (filled.result as any).requestId;
if (reqId) {
  const r: any = await approveTrade(reqId, userId);
  kinds.push(`approve:${r.status}`);
}
await call("propose_trade", { venue: "hyperliquid", market: "SOL", side: "long", sizeUsd: 50, mode: "practice", plan: "A small practice long on SOL to show the cash after." });
await call("my_account", {});
await call("ask_choice", { question: "How much more ETH do you want to buy?", options: ["$100", "$500", "$1,000"], allowCustom: true });
console.error(kinds.join(" "));
console.log(chatId);
await db().end();
