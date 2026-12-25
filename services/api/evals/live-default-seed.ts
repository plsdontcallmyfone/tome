// Seeds two dev users on tome_test for the live-by-default screenshots: "ld_on" (a Hyperliquid mainnet signer
// that is switched on: public data only, no key anywhere) and "ld_off" (no signer). For each: a chat with one
// propose_trade asked with no mode (the real tool, so live or practice is the server's default) and one strategy
// draft. Nothing is approved, so nothing is prepared, signed or sent. Prints JSON with the ids.
//   cd services/api && TOME_DATABASE_URL=postgres:///tome_test npx tsx evals/live-default-seed.ts
import { q, one, db } from "@tome/db";
import { runTool } from "../src/tools.ts";

if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
const ADDR = "0x5555555555555555555555555555555555555555";
const out: Record<string, { chatId: string; strategyId: string; mode: unknown }> = {};
for (const who of ["ld_on", "ld_off"]) {
  const userId = (await one<{ id: string }>("insert into users (username) values ($1) on conflict (username) do update set username = excluded.username returning id", [who]))!.id;
  await q("update trade_requests set status = 'rejected', decided_at = now() where user_id = $1 and status in ('pending','approved')", [userId]);
  if (who === "ld_on" && !(await one("select 1 from trade_keys where user_id = $1 and removed_at is null and enabled", [userId]))) {
    const k = (await one<{ id: string }>("insert into trade_keys (user_id, kind, label, network, address, location, enabled) values ($1,'hl_api','Laptop','hyperliquid:mainnet',$2,'web',true) returning id", [userId, ADDR]))!;
    await q("insert into accounts (user_id, venue, network, address, agent_address, trade_key_id) values ($1,'hyperliquid','mainnet',$2,$2,$3) on conflict (user_id, venue, network, address) do update set trade_key_id = excluded.trade_key_id", [userId, ADDR, k.id]);
  }
  const chatId = (await one<{ id: string }>("insert into chats (user_id, title, train) values ($1, 'Live by default', false) returning id", [userId]))!.id;
  const input = { venue: "hyperliquid", market: "ETH", side: "long", sizeUsd: 50, leverage: 3, stopPct: 10, targetPct: 30, plan: "ETH held above its morning low while funding stays flat. Long 3x, out at a 10% loss on the position or a 30% gain." };
  const r: any = await runTool("propose_trade", input, { userId, chatId });
  if (r.isError) throw new Error(JSON.stringify(r.result));
  const draft = { name: "ETH dip buyer", thesis: "Buy ETH when it is oversold on the hour.", signals: [{ id: "p", kind: "price", label: "ETH price", params: { market: "ETH" } }], triggers: [{ id: "t", signal: "p", op: "gt", value: 0, label: "ETH price above zero" }], actions: [{ id: "a1", venue: "hyperliquid", kind: "open", market: "ETH", side: "long", size: { usd: 20 }, leverage: 2, stopPct: 10, targetPct: 20, label: "Long ETH 2x with $20" }], limits: { budgetUsd: 100, maxPerTradeUsd: 20, maxLeverage: 3, maxRuns: 3 }, checkEverySecs: 60 };
  const sid = (await one<{ id: string }>(`with s as (insert into strategies (user_id, chat_id, draft, mode, status) values ($1,$2,$3,'practice','draft') returning id, draft)
     insert into strategy_revisions (strategy_id, n, draft, source) select id, 1, draft, 'created' from s returning strategy_id as id`, [userId, chatId, JSON.stringify(draft)]))!.id;
  await q("insert into messages (chat_id, role, content) values ($1,'user',$2)", [chatId, JSON.stringify([{ type: "text", text: "Long ETH 3x with $50, 10% stop, 30% target." }])]);
  await q("insert into messages (chat_id, role, content) values ($1,'assistant',$2)", [chatId, JSON.stringify([{ type: "text", text: "Here is the trade." }, { type: "tool_use", id: "toolu_ld_1", name: "propose_trade", input }])]);
  await q("insert into messages (chat_id, role, content) values ($1,'tool',$2)", [chatId, JSON.stringify([{ type: "tool_result", tool_use_id: "toolu_ld_1", content: JSON.stringify(r.result) }])]);
  out[who] = { chatId, strategyId: sid, mode: r.result.mode };
}
console.log(JSON.stringify(out));
await db().end();
