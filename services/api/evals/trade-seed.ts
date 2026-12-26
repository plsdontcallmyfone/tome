// Seeds one chat for the dev user "owner" on tome_test with a trade request in every state the card can
// show (pending, sending, executed, failed, expired, rejected, a close), plus pending requests from a
// strategy and an agent for the side bar strip. Live prices. Prints the chat id.
// NEEDS REWORK since every trade is live (2026-12-26): requests now need a registered key that is on, a readable
// balance, and approve returns a payload to sign instead of a fill, so the "executed" and "failed" states no
// longer come from approveTrade alone. Run it against the fake Hyperliquid (TOME_HL_API_URL=http://127.0.0.1:12240).
//   cd services/api && TOME_DATABASE_URL=postgres:///tome_test npx tsx evals/trade-seed.ts
import { q, one, db, config } from "@tome/db";
import { requestTrade, requestClose, approveTrade, rejectTrade } from "@tome/executor";
import type { Action, Limits } from "@tome/core";

if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");

const userId = (await one<{ id: string }>("insert into users (username) values ('owner') on conflict (username) do update set username = excluded.username returning id"))!.id;
// start clean: nothing of this user is left waiting or open from an earlier run
await q("update trade_requests set status = 'rejected', decided_at = now() where user_id = $1 and status in ('pending','approved')", [userId]);
await q("update positions set closed_at = now(), exit_px = entry_px, pnl_usd = 0 where closed_at is null and account_id in (select id from accounts where user_id = $1)", [userId]);
const chatId = (await one<{ id: string }>("insert into chats (user_id, title, train) values ($1, 'Trade request card states', false) returning id", [userId]))!.id;

const limits = (usd: number, lev: number): Limits => ({ budgetUsd: usd, maxPerTradeUsd: usd, maxLeverage: lev, maxRuns: 1 });
const act = (market: string, side: "long" | "short", usd: number, lev: number, stopPct?: number, targetPct?: number): Action =>
  ({ id: `seed-${market}-${Math.random().toString(36).slice(2, 8)}`, venue: "hyperliquid", kind: "open", market, side, size: { usd }, leverage: lev, stopPct, targetPct, label: `${side} ${market}` });
const ask = (a: Action, plan: string, over: Record<string, unknown> = {}) =>
  requestTrade({ userId, source: "chat", chatId, action: a, limits: limits((a.size as { usd: number }).usd, a.leverage ?? 1), plan, ...over } as any);

const made: { say: string; input: Record<string, unknown>; id: string }[] = [];
const add = async (say: string, a: Action, plan: string) => {
  const r = await ask(a, plan);
  made.push({ say, id: r.id, input: { venue: "hyperliquid", market: a.market, side: a.side, sizeUsd: (a.size as { usd: number }).usd, leverage: a.leverage, stopPct: a.stopPct, targetPct: a.targetPct, plan } });
  return r;
};

// 1. pending
await add("Waiting for your answer:", act("ETH", "long", 50, 3, 10, 30), "ETH has held above its morning low while funding stays flat. Long 3x, out at a 10% loss on the position or a 30% gain.");
// 2. sending (approved, not finished yet)
const sending = await add("Being sent:", act("SOL", "short", 40, 2, 8), "SOL is lagging the rest of the market today. Short 2x with an 8% stop on the position.");
await q("update trade_requests set status = 'approved', decided_at = now() where id = $1", [sending.id]);
// 3. executed
const done = await add("Approved and filled:", act("BTC", "long", 100, 2, 5, 15), "BTC reclaimed yesterday's high. Long 2x, 5% stop on the position, 15% target.");
await approveTrade(done.id, userId);
// 4. failed: the price drifted past the allowance
const drift = await add("Approved, but the price had moved:", act("ETH", "short", 25, 2, 10), "A quick fade of the move up. Short 2x with a 10% stop on the position.");
const maxDrift = Number(await config("trade.max_drift_bps"));
await approveTrade(drift.id, userId, { price: async () => Number(drift.quote.px) * (1 + (maxDrift + 37) / 10_000) });
// 5. expired
const exp = await add("Never answered:", act("HYPE", "long", 30, 2, 12), "HYPE volume is picking up into the unlock. Long 2x with a 12% stop on the position.");
await q("update trade_requests set expires_at = now() - interval '1 second', created_at = created_at - interval '3 minutes' where id = $1", [exp.id]);
// 6. rejected
const rej = await add("Turned down:", act("DOGE", "long", 15, 1, 15), "A small long with no leverage and a 15% stop.");
await rejectTrade(rej.id, userId);
// 7. a close request on the BTC position that was opened above
const pos = (await one<any>("select result from trade_requests where id = $1", [done.id]))!.result.positionId;
const close = await requestClose({ userId, source: "chat", chatId, positionIds: [pos], reason: "closed early", plan: "The breakout failed back under yesterday's high, so the reason for the trade is gone. Close it before the stop." });
made.push({ say: "Closing early asks too:", id: close!.id, input: { venue: "hyperliquid", market: "BTC", side: "long", sizeUsd: 100, plan: close!.plan } });

// requests from a strategy and an agent, for the strip in the side bar
const draft = { name: "ETH dip buyer", thesis: "Buy ETH when it is oversold on the hour.", signals: [{ id: "p", kind: "price", label: "ETH price", params: { market: "ETH" } }], triggers: [{ id: "t", signal: "p", op: "gt", value: 0, label: "ETH hourly RSI below 30" }], actions: [act("ETH", "long", 20, 2, 10, 20)], limits: { budgetUsd: 100, maxPerTradeUsd: 20, maxLeverage: 3, maxRuns: 3 }, checkEverySecs: 60 };
const sid = (await one<{ id: string }>("insert into strategies (user_id, draft, mode, status) values ($1,$2,'live','stopped') returning id", [userId, JSON.stringify(draft)]))!.id;
await requestTrade({ userId, source: "strategy", strategyId: sid, action: draft.actions[0]!, limits: draft.limits, plan: `Your strategy "${draft.name}" fired: ${draft.triggers[0]!.label}. ${draft.thesis}`, meta: { name: draft.name, fire: `${sid}:seed` } });

// the chat history that rebuilds the cards (the same rows a real propose_trade turn stores)
await q("insert into messages (chat_id, role, content) values ($1,'user',$2)", [chatId, JSON.stringify([{ type: "text", text: "Show me every state of the trade request card." }])]);
for (const [i, m] of made.entries()) {
  const tid = `toolu_seed_${i}`;
  await q("insert into messages (chat_id, role, content) values ($1,'assistant',$2)", [chatId, JSON.stringify([{ type: "text", text: m.say }, { type: "tool_use", id: tid, name: "propose_trade", input: m.input }])]);
  await q("insert into messages (chat_id, role, content) values ($1,'tool',$2)", [chatId, JSON.stringify([{ type: "tool_result", tool_use_id: tid, content: JSON.stringify({ requested: true, requestId: m.id, status: "pending" }) }])]);
}
console.log(chatId);
await db().end();
