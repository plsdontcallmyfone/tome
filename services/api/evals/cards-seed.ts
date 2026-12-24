// A chat that holds one stored call of most chat tools, run for real (no model): opening it checks that
// every card comes back on reload. Prints the chat id. Uses the dev user "owner".
// Run: cd services/api && TOME_DATABASE_URL=postgres:///<a tome_test db> npx tsx evals/cards-seed.ts
import { q, one, db } from "@tome/db";
import { runTool } from "../src/tools.ts";

if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("set TOME_DATABASE_URL to a tome_test database");
const user = (await one<{ id: string }>("select id from users where username = 'owner'"))
  ?? (await one<{ id: string }>("insert into users (username) values ('owner') returning id"));
const userId = user!.id;
const chatId = (await one<{ id: string }>("insert into chats (user_id, title, train) values ($1, 'Every card', false) returning id", [userId]))!.id;

const calls: [string, unknown][] = [
  ["market_quote", { markets: ["BTC", "ETH"] }],
  ["research", { coin: "ETH" }],
  ["my_trading", {}],
  ["find_outcomes", { query: "BTC", limit: 3 }],
  ["fear_greed", {}],
  ["news", { query: "bitcoin", limit: 3 }],
  ["top_traders", { venue: "hyperliquid", period: "day" }],
  ["quick_trade", { market: "SOL", side: "long", leverage: 2 }],
  ["watch", { name: "ETH above 5000", signal: { id: "s1", kind: "price", label: "ETH price", params: { venue: "hyperliquid", market: "ETH" } }, trigger: { op: "gt", value: 5000, label: "ETH above $5,000" }, frequency: "once" }],
  ["read_signal", { signal: { id: "s1", kind: "price", label: "BTC price", params: { venue: "hyperliquid", market: "BTC" } } }],
];

const save = (role: string, content: unknown) => q("insert into messages (chat_id, role, content, model_version) values ($1,$2,$3,$4)", [chatId, role, JSON.stringify(content), role === "assistant" ? "seed" : null]);
await save("user", [{ type: "text", text: "Show me every card" }]);
let n = 0;
const kinds: string[] = [];
for (const [name, input] of calls) {
  const id = `toolu_seed_${++n}`;
  let out: any;
  try { out = await runTool(name, input, { userId, chatId }); } catch (e) { out = { result: { error: (e as Error).message }, isError: true }; }
  await save("assistant", [{ type: "text", text: `Calling ${name}.` }, { type: "tool_use", id, name, input }]);
  await save("tool", [{ type: "tool_result", tool_use_id: id, content: JSON.stringify(out.result), is_error: out.isError ?? false }]);
  kinds.push(`${name}:${out.card?.kind ?? (out.isError ? "error" : "none")}`);
}
await save("assistant", [{ type: "text", text: "That is every card." }]);
console.error(kinds.join(" "));
console.log(chatId);
await db().end();
