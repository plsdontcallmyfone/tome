// Seeds strategies for the workflow polish look (docs/WORKFLOW-POLISH.md) for the dev user "owner", on a TEST
// database only: a news signal with a matched post and two branches (a prediction market buy and a Hyperliquid
// short that already ran once, in practice), a running strategy with a request waiting, a draft with an "and"
// join, and a stopped strategy with a closed practice trade. Practice fills use live prices. Prints the ids.
//   cd services/api && TOME_DATABASE_URL=postgres:///tome_test_w2 node --import tsx ../../apps/web/e2e/workflow-polish-seed.mts
// A seed may write sentiment trigger operators the core schema does not know yet (lane W1 adds them); it writes
// the draft straight into the table, so nothing parses it until the engine runs, and the engine stays off here.
import { q, one, db } from "../../../packages/db/src/index.ts";
import { requestTrade, approveTrade, requestClose, findOutcomes } from "../../../services/executor/src/index.ts";

if (!/tome_test/.test(process.env.TOME_DATABASE_URL ?? "")) throw new Error("set TOME_DATABASE_URL to a tome_test database");

const userId = (await one<{ id: string }>("insert into users (username) values ('owner') on conflict (username) do update set username = excluded.username returning id"))!.id;
// start clean: earlier seeded strategies of this user go away
const old = await q<{ id: string }>("select id from strategies where user_id = $1", [userId]);
for (const { id } of old) {
  await q("delete from evaluations where strategy_id = $1", [id]);
  await q("update trade_requests set strategy_id = null where strategy_id = $1", [id]);
  await q("update orders set strategy_id = null where strategy_id = $1", [id]);
  await q("update positions set strategy_id = null where strategy_id = $1", [id]);
  await q("delete from strategy_revisions where strategy_id = $1", [id]);
  await q("update agents set strategy_id = null where strategy_id = $1", [id]).catch(() => {});
  await q("delete from citations where strategy_id = $1", [id]).catch(() => {});
  await q("delete from strategies where id = $1", [id]);
}
await q("update trade_requests set status = 'rejected', decided_at = now() where user_id = $1 and status in ('pending','approved')", [userId]);

const insert = async (draft: any, status: string, mode = "practice", extra: { started?: string } = {}) =>
  (await one<{ id: string }>("insert into strategies (user_id, draft, mode, status, started_at, created_at) values ($1, $2, $3, $4, $5, now() - interval '2 days') returning id",
    [userId, JSON.stringify(draft), mode, status, extra.started ?? (status === "draft" ? null : new Date(Date.now() - 36 * 3600e3).toISOString())]))!.id;

// 1. news on X, two branches
const markets = await findOutcomes("", { limit: 100 });
const m = markets.filter((x) => x.expiry && Date.parse(x.expiry) > Date.now() + 2 * 86400e3).pop() ?? markets[markets.length - 1]!;
const news = {
  name: "Anthropic headlines", thesis: "Trade the AP's Anthropic headlines: good news buys the prediction market, bad news shorts.",
  signals: [{ id: "ap", kind: "x_posts", label: "AP news", params: { handle: "AP", about: "Anthropic" } }],
  triggers: [
    { id: "good", signal: "ap", op: "sentiment_positive", label: "Good news for Anthropic?" },
    { id: "bad", signal: "ap", op: "sentiment_negative", label: "Bad news for Anthropic?" },
  ],
  actions: [
    { id: "buy-yes", venue: "hyperliquid", kind: "buy", market: `outcome:${m.id}:yes`, size: { usd: 5 }, when: ["good"], label: "Buy Yes" },
    { id: "short", venue: "hyperliquid", kind: "open", market: "BTC", side: "short", size: { usd: 20 }, leverage: 5, stopPct: 5, targetPct: 10, when: ["bad"], label: "Short BTC" },
  ],
  limits: { budgetUsd: 60, maxPerTradeUsd: 20, maxLeverage: 5, maxRuns: 3 }, checkEverySecs: 60, citedIdeas: [],
};
const s1 = await insert(news, "running");
const post = (min: number, match: boolean, sentiment: string, title: string) => ({ id: `seed-${min}`, title, by: "@AP", name: "The Associated Press", handle: "AP", source: "x", url: "https://x.com/AP", at: new Date(Date.now() - min * 60e3).toISOString(), match, sentiment });
// what Claude read that check, per sentiment trigger (the engine stores it as met._sentiment)
const tally = (positive: number, negative: number, neutral: number) => ({ positive, negative, neutral, unclassified: 0, subject: "Anthropic", reason: null });
const rows: [number, Record<string, boolean>, boolean, any][] = [
  [300, { good: false, bad: false }, false, null],
  [240, { good: false, bad: false }, false, null],
  [180, { good: false, bad: true }, true, { ap: { items: [post(182, true, "negative", "Defense Secretary gives Anthropic a Friday deadline to open its AI technology for unrestricted military use or risk losing contracts."), post(400, false, "neutral", "Markets open mixed as tech shares slip.")] } }],
  [120, { good: false, bad: false }, false, null],
  [60, { good: false, bad: false }, false, null],
  [2, { good: false, bad: false }, false, { ap: { items: [post(182, true, "negative", "Defense Secretary gives Anthropic a Friday deadline to open its AI technology for unrestricted military use or risk losing contracts."), post(400, false, "neutral", "Markets open mixed as tech shares slip.")] } }],
];
for (const [min, met, fired, detail] of rows) {
  await q(`insert into evaluations (strategy_id, at, "values", met, fired, detail) values ($1, now() - ($2 || ' minutes')::interval, $3, $4, $5, $6)`,
    [s1, String(min), JSON.stringify({ ap: fired ? 1 : 0 }), JSON.stringify({ ...met, _missing: {}, _sentiment: fired ? { good: tally(0, 1, 1), bad: tally(0, 1, 1) } : { good: tally(0, 0, 0), bad: tally(0, 0, 0) } }), fired, detail ? JSON.stringify(detail) : null]);
}
await q("update strategies set last_eval_at = now() - interval '2 minutes' where id = $1", [s1]);
const shortReq = await requestTrade({ userId, source: "strategy", strategyId: s1, mode: "practice", action: news.actions[1] as any, limits: news.limits as any, plan: `Your strategy "${news.name}" fired: Bad news for Anthropic?`, meta: { name: news.name, fire: `${s1}:seed` } } as any);
await approveTrade(shortReq.id, userId);

// 2. running, a request waiting
const dip = {
  name: "ETH dip buyer", thesis: "Buy ETH when it falls under its recent range.",
  signals: [{ id: "eth", kind: "price", label: "ETH price", params: { venue: "hyperliquid", market: "ETH" } }],
  triggers: [{ id: "under", signal: "eth", op: "lt", value: 100000, label: "ETH under $100,000" }],
  actions: [{ id: "long-eth", venue: "hyperliquid", kind: "open", market: "ETH", side: "long", size: { usd: 25 }, leverage: 2, stopPct: 8, targetPct: 16, label: "Long ETH" }],
  limits: { budgetUsd: 100, maxPerTradeUsd: 25, maxLeverage: 3, maxRuns: 2 }, checkEverySecs: 30, citedIdeas: [],
};
const s2 = await insert(dip, "running");
// readings at the real price (Hyperliquid's public mids, the same source the charts read)
const mids: Record<string, string> = await fetch("https://api.hyperliquid.xyz/info", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "allMids" }) }).then((r) => r.json()).catch(() => ({}));
const eth = Number(mids.ETH ?? NaN);
for (const min of [20, 15, 10, 5, 1]) await q(`insert into evaluations (strategy_id, at, "values", met, fired) values ($1, now() - ($2 || ' minutes')::interval, $3, $4, $5)`, [s2, String(min), JSON.stringify(Number.isFinite(eth) ? { eth } : {}), JSON.stringify({ under: true, _missing: {} }), min === 1]);
await q("update strategies set last_eval_at = now() - interval '1 minute' where id = $1", [s2]);
const waitReq = await requestTrade({ userId, source: "strategy", strategyId: s2, mode: "practice", action: dip.actions[0] as any, limits: dip.limits as any, plan: `Your strategy "${dip.name}" fired: ETH under $100,000. ${dip.thesis}`, meta: { name: dip.name, fire: `${s2}:seed` } } as any);

// a request normally expires in trade.approval_ttl_secs; this one waits an hour so the look check can see it
await q("update trade_requests set expires_at = now() + interval '1 hour' where id = $1", [waitReq.id]);

// the first branch was refused once for cash (what the engine records on a PracticeCashError; held until the next fill or edit)
await q("update strategies set refusal = $2 where id = $1", [s1, JSON.stringify({ actionId: "buy-yes", reason: "cash", message: "Not enough practice USDC for this buy and its fee.", cashUsd: 3.2, neededUsd: 5.01, at: new Date(Date.now() - 50 * 60e3).toISOString() })]);

// 3. a draft with two triggers joined by "and"
const draft3 = {
  name: "SOL breakout", thesis: "Go long SOL when it breaks out with momentum behind it.",
  signals: [
    { id: "sol", kind: "price", label: "SOL price", params: { venue: "hyperliquid", market: "SOL" } },
    { id: "rsi", kind: "indicator", label: "SOL hourly RSI", params: { market: "SOL", name: "rsi", period: 14, timeframe: "1h" } },
  ],
  triggers: [
    { id: "brk", signal: "sol", op: "change_pct_gte", value: 4, windowSecs: 86400, label: "SOL up 4% in a day" },
    { id: "mom", signal: "rsi", op: "gt", value: 60, label: "RSI above 60" },
  ],
  actions: [{ id: "long-sol", venue: "hyperliquid", kind: "open", market: "SOL", side: "long", size: { usd: 30 }, leverage: 3, stopPct: 6, targetPct: 15, label: "Long SOL" }],
  limits: { budgetUsd: 30, maxPerTradeUsd: 30, maxLeverage: 3, maxRuns: 1 }, checkEverySecs: 60, citedIdeas: [],
};
const s3 = await insert(draft3, "draft");

// 4. stopped, one closed practice trade
const fund = {
  name: "BTC funding fade", thesis: "Short BTC when funding runs hot.",
  signals: [{ id: "f", kind: "funding", label: "BTC funding", params: { market: "BTC" } }],
  triggers: [{ id: "hot", signal: "f", op: "gt", value: 0.00001, label: "Funding above 0.001% an hour" }],
  actions: [{ id: "short-btc", venue: "hyperliquid", kind: "open", market: "BTC", side: "short", size: { usd: 15 }, leverage: 2, stopPct: 10, label: "Short BTC" }],
  limits: { budgetUsd: 15, maxPerTradeUsd: 15, maxLeverage: 2, maxRuns: 1 }, checkEverySecs: 60, citedIdeas: [],
};
const s4 = await insert(fund, "stopped");
const fr = await requestTrade({ userId, source: "strategy", strategyId: s4, mode: "practice", action: fund.actions[0] as any, limits: fund.limits as any, plan: "seed", meta: { name: fund.name, fire: `${s4}:seed` } } as any);
const done: any = await approveTrade(fr.id, userId);
const pos = done?.result?.positionId;
if (pos) { const c = await requestClose({ userId, source: "strategy", strategyId: s4, positionIds: [pos], reason: "seed", plan: "Closed to record a result." } as any); if (c) await approveTrade(c.id, userId); }
await q("update strategies set stopped_at = now() where id = $1", [s4]);

console.log(JSON.stringify({ userId, news: s1, waiting: s2, draft: s3, stopped: s4, outcome: m.id }));
await db().end();
