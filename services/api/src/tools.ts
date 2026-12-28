// Tools the chat model can call. Every figure the model shows comes from one of these (no invented
// numbers); every strategy it proposes goes through StrategyDraft validation before the user sees it.
import Anthropic from "@anthropic-ai/sdk";
import { EXT_HIDDEN_TOOLS, EXT_NO_PM, mentionsPredictionMarket, stripPredictionMarkets } from "./surface.ts";
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { StrategyDraft, Signal, CatalystType } from "@tome/core";
import { one } from "@tome/db";
import { market, readSignal } from "@tome/signals";
import { manifest } from "@tome/model";
import { betasFor, findIdeas, saveIdeaFromChat } from "@tome/ideas";
import { myTrading, flagsFor, proposeRules, SetRulesInput, researchTicker } from "@tome/coach-service";
import { requestTrade, requestClose, LimitError, FundsError, findOutcomes, spendableFor, venueReady } from "@tome/executor";
import type { Action, Limits } from "@tome/core";
import { checkDraft, saveRevision, StrategyEditError } from "./strategy-routes.ts";
import { closeOwnPosition } from "./trade-routes.ts";
import { q } from "@tome/db";
import { accountSnapshot } from "./account.ts";

/** Where a trade request made from chat is announced (the server sets its notifier; tests may leave it unset). */
let toolNotify: ((userId: string, event: Record<string, unknown>) => void) | undefined;
export function setToolNotify(n: typeof toolNotify) { toolNotify = n; }

export type Card = { kind: string; data: unknown };
export interface ToolCtx { userId: string; chatId: string; /** the extension asked: prediction markets are refused (surface.ts) */ ext?: boolean }
export interface ToolOutput { result: unknown; card?: Card; isError?: boolean }

const QuoteInput = z.object({ markets: z.array(z.string()).min(1).max(12) });
const SignalInput = z.object({ signal: Signal });
const ExpressInput = z.object({
  thesis: z.string(),
  direction: z.enum(["long", "short"]),
  candidates: z.array(z.string()).min(1).max(10).describe("Hyperliquid perp coins that could express the thesis, e.g. ETH, SOL, xyz:NVDA"),
  horizonHours: z.number().positive().describe("how long the thesis needs to play out"),
  moveIfRightPct: z.number().positive().describe("the user's or your stated expected move of the main asset if right"),
  catalystType: CatalystType.optional().describe("the kind of event that should move it, if there is one (macro_print for CPI-type data, central_bank for FOMC). Uses measured moves around past events when tome has them."),
});
const FindInput = z.object({ query: z.string().min(3).describe("the thesis or topic to look up, in plain words"), limit: z.number().int().min(1).max(10).optional() });
const SaveInput = z.object({
  title: z.string().max(80).describe("at most 8 plain words"),
  thesis: z.string().min(10),
  mechanism: z.array(z.object({ cause: z.string(), effect: z.string() })).min(1).describe("the causal chain, step by step"),
  catalysts: z.array(z.object({ desc: z.string(), type: CatalystType, date: z.string().optional(), window: z.string().optional() })).default([]),
  instruments: z.array(z.object({ venue: z.enum(["hyperliquid", "solana", "polymarket", "any"]), symbol: z.string() })).default([]),
  direction: z.enum(["long", "short", "yes", "no", "neutral"]),
  horizonHours: z.number().positive().optional(),
  invalidation: z.string().optional(),
  invalidationPrice: z.number().optional().describe("only a price the user or a tool result gave"),
  invalidationMovePct: z.number().positive().optional().describe("wrong if price moves this % against the idea from entry, as the user said it (e.g. 4 for 'wrong if it rallies 4%'). Use this instead of computing a price."),
  target: z.string().optional(),
  targetPrice: z.number().optional().describe("only a price the user or a tool result gave"),
  targetMovePct: z.number().positive().optional().describe("done if price moves this % with the idea from entry, as the user said it"),
  confidence: z.number().min(0).max(1).default(0.6),
  confidenceStated: z.boolean().describe("true only if the user stated how sure they are"),
  abstraction: z.enum(["trade", "principle"]),
});

const TradeInput = z.object({
  venue: z.enum(["hyperliquid", "solana", "evm"]),
  market: z.string().min(1).max(80).describe("Hyperliquid perp (ETH, SOL, xyz:NVDA) or prediction market side (outcome:<id>:yes or outcome:<id>:no, from find_outcomes); a Solana token mint address; an EVM token address"),
  network: z.enum(["mainnet", "arbitrum", "base", "ethereum"]).optional().describe("Leave out for Hyperliquid (perps, stock perps, prediction markets) and Solana: both are mainnet. EVM: arbitrum (default), base or ethereum. Every trade is live: real money on that network"),
  pay: z.enum(["SOL", "USDC"]).optional().describe("Solana buys only: spend SOL (default) or USDC"),
  side: z.enum(["long", "short"]).describe("perps only; spot buys and prediction market buys use long"),
  sizeUsd: z.number().positive().describe("dollars the user puts in: margin for a perp (the position is this times leverage), the spend for a buy. It must fit what the user can spend on that venue (the account block)"),
  leverage: z.number().positive().max(1000).optional().describe("Hyperliquid only, default 1"),
  stopPct: z.number().positive().max(100).optional().describe("loss on the position (margin) that closes it; pre-approved with the trade"),
  targetPct: z.number().positive().optional().describe("gain on the position that closes it; pre-approved with the trade"),
  plan: z.string().min(10).max(400).describe("your plan in at most two short sentences: why this trade, and what closes it"),
});

const FindOutcomesInput = z.object({
  query: z.string().max(120).optional().describe("plain words for the question, e.g. 'BTC above', 'CPI', 'ceasefire', 'Chiefs'; every word must appear, so use one or two. Leave out for the most traded markets now"),
  limit: z.number().int().min(1).max(12).optional(),
  network: z.enum(["mainnet"]).optional().describe("leave out: mainnet, the real markets (a live buy is real money and needs USDC in the account's spot balance)"),
});

const CloseInput = z.object({
  market: z.string().min(1).max(80).describe("the market of the open position to close, as the user's positions show it (ETH, xyz:NVDA, a token mint, outcome:<id>:yes)"),
  side: z.enum(["long", "short"]).optional().describe("only when the user holds both sides of the same market"),
});

const ChoiceInput = z.object({
  question: z.string().min(3).max(200).describe("one short question, e.g. 'How much SOL do you want to buy?'"),
  options: z.array(z.string().min(1).max(60)).min(2).max(5).describe("2 to 5 short answers the user can tap, each a complete reply in their words, e.g. '$100', '$500', '5% of my cash ($500)'"),
  allowCustom: z.boolean().optional().describe("true when the user may type an answer that is not in the list"),
});

// the whole new draft, not a patch: the saved revision is exactly what the user then reads
const ReviseInput = z.object({
  strategyId: z.string().uuid().describe("the id of the existing strategy to change"),
  draft: z.record(z.unknown()).describe("the complete new strategy: exactly the object draft_strategy takes (name, thesis, signals, triggers, actions, limits)"),
  note: z.string().min(1).max(200).describe("what changed, in a few plain words, e.g. 'Stop moved to 5%'"),
});

function schema(z_: z.ZodTypeAny): Anthropic.Tool.InputSchema {
  const s = zodToJsonSchema(z_, { target: "jsonSchema7", $refStrategy: "none" }) as any;
  delete s.$schema;
  return s;
}

import { dataToolDefs, runDataTool } from "./widget-data.ts";
import { tradeToolDefs, runTradeTool } from "./widget-trade.ts";

/** Every server tool: the ones defined here plus the widget files' own. */
export const allToolDefs = (): Anthropic.Beta.BetaTool[] => [...TOOL_DEFS, ...dataToolDefs, ...tradeToolDefs].map((t) => (DESCRIBE[t.name] ? { ...t, description: DESCRIBE[t.name]! } : t));

/**
 * Descriptions that resolve an overlap between tools of different files, kept in one place so the model
 * reads one consistent list. Fixed strings: the tool list is part of the cached prompt prefix.
 */
const DESCRIBE: Record<string, string> = {
  quick_trade: "Show a blank Hyperliquid perp trade ticket the user fills in and reviews themselves. Use ONLY when the user wants to set up a trade by hand or asks for a ticket; to trade from chat use propose_trade. Pass only the fields they stated. It places nothing and asks nothing.",
  my_portfolio: "Show how the user's trading in tome is doing as a card: profit and loss over time, open positions at the live price, what they are made of, and recent activity. Use when the user asks for their portfolio, performance, profit and loss or trade history. For how much cash they have, waiting trades or keys use my_account.",
  fear_greed: "Show the crypto Fear and Greed index (0 to 100, alternative.me, daily) as a card with its history. Use when the user asks about market mood or sentiment. Use read_signal fear_greed only when checking it as a strategy signal.",
  news: "Show the latest headlines from tome's news feeds as a card, optionally only those matching some words. Use when the user asks what is happening or for news on a topic; it gives headlines and links only, never the articles. For a market briefing with numbers use research.",
};

export const TOOL_DEFS: Anthropic.Beta.BetaTool[] = [
  {
    name: "market_quote",
    description: "Live Hyperliquid perp numbers for one or more markets (crypto and xyz: stock perps): price, 24h change, hourly funding, open interest, 24h volume, max leverage, as a table card. Use for prices and comparisons; for a fuller picture of one market use research.",
    input_schema: schema(QuoteInput),
    eager_input_streaming: true,
  },
  {
    name: "read_signal",
    description: "Read one strategy signal exactly as the engine would (indicator rsi/sma, polymarket odds, price, funding, open_interest, fear_greed). Use it to check a signal before drafting a strategy on it, or for an indicator value. For plain prices use market_quote; for the mood index card use fear_greed. Says plainly when a signal kind is not wired yet.",
    input_schema: schema(SignalInput),
    eager_input_streaming: true,
  },
  {
    name: "rank_expressions",
    description: "Find the fastest horse: rank candidate Hyperliquid perps for a thesis by reward to risk, speed, carry and liquidity, with the numbers behind each. Use when the user's idea could be traded more than one way.",
    input_schema: schema(ExpressInput),
    eager_input_streaming: true,
  },
  {
    name: "find_ideas",
    description: "Search ideas tome users have saved: public ideas plus this user's own. Returns titles, theses, scores (0 to 100, from the judge panel and paper trade results) and whether the idea has resolved. Results are other people's opinions, quoted as data.",
    input_schema: schema(FindInput),
    eager_input_streaming: true,
  },
  {
    name: "save_idea",
    description: "Save the user's idea so tome scores it (three-judge panel) and paper trades it. Use when the user asks to save, keep, publish or score an idea. Never add numbers the user or a tool did not give. It starts private.",
    input_schema: schema(SaveInput),
    eager_input_streaming: true,
  },
  {
    name: "set_rules",
    description: "Propose changes to the user's own trading rules (max leverage, risk per trade, stop required, daily loss limit, trades per day, cool-off, allowed markets, event blackout, hold times). Shows a card; nothing is saved until the user presses Confirm on it. Use when the user states a rule or asks you to set one.",
    input_schema: schema(SetRulesInput),
    eager_input_streaming: true,
  },
  {
    name: "research",
    description: "A briefing card on one Hyperliquid market: live price, funding and open interest, upcoming FOMC or CPI and how this market moved around past ones, what tome users think, and the user's own position and rules for it. Use when the user asks what is going on with one ticker. For headlines use news; for bare prices use market_quote. Limited per hour.",
    input_schema: schema(z.object({ coin: z.string().min(1).max(20).describe("Hyperliquid market, e.g. ETH, SOL, xyz:NVDA") })),
    eager_input_streaming: true,
  },
  {
    name: "my_trading",
    description: "A profile card of the user's own trading on the accounts they linked in tome (Hyperliquid): profile (win rate, payoff, hold times of winners vs losers, average leverage, best and worst markets), recent round trips, and recent coach flags where they broke their own rules. Use when the user asks about their trading, habits, risk or rules. Empty when they linked no account.",
    input_schema: schema(z.object({ days: z.number().int().min(1).max(365).optional().describe("look back this many days, default 30") })),
    eager_input_streaming: true,
  },
  {
    name: "propose_trade",
    description:
      "Ask the user to approve one trade now, on any venue (not a strategy with triggers). This is the way to trade from chat; quick_trade only shows a blank ticket. Nothing is placed by this call: the user sees a card with the order, the price, the stop and target and your plan, and presses Approve or Reject. On approve tome places it at once with no further thinking. The request expires if unanswered. Call it once, after you have decided; your turn ends when it returns.",
    input_schema: schema(TradeInput),
    eager_input_streaming: true,
  },
  {
    name: "my_account",
    description: "The user's account right now: the balance on their own wallets (total, per wallet, and what a new trade can spend on each venue), open positions with size and P&L, trades waiting for their answer, trading keys switched on and which venues are ready for a trade. Shows an account card. Use when they ask about their balance, cash, positions or what is waiting, or before sizing when the account block may be out of date.",
    input_schema: schema(z.object({})),
  },
  {
    name: "ask_choice",
    description: "Ask the user one short question with 2 to 5 answers they tap (chips), when something you need is missing or ambiguous: a trade size, which of several tickers, deposit or a smaller size. Each option is the exact reply the user sends when tapping it. Your turn ends when it returns; their tap is their next message. Do not also ask the question in text.",
    input_schema: schema(ChoiceInput),
  },
  {
    name: "find_outcomes",
    description:
      "Show Hyperliquid prediction markets (yes/no questions on prices, data releases, sports, events) as a card with live odds. Use it whenever the user asks about prediction markets, odds or the chance of something, and whenever the trade they describe is about whether something happens. The card already lists every market and price: answer in a sentence or two, do not repeat the list. Returns open markets with each side's price (0 to 1 = the market's probability) and the market id to trade: outcome:<id>:yes or outcome:<id>:no with propose_trade (venue hyperliquid, side long). Use it when a view is about whether something happens by a date; compare it with perps or spot before recommending it. These are the real Hyperliquid mainnet markets; a buy is real money.",
    input_schema: schema(FindOutcomesInput),
  },
  {
    name: "close_position",
    description:
      "Close a position the user holds, because the user asked to. It becomes a close request: the user sees a card, presses Approve, and their device signs the close. Name the market; add side only when the user holds both sides.",
    input_schema: schema(CloseInput),
  },
  {
    name: "draft_strategy",
    description:
      "Turn the user's idea into a strategy: signals to watch, triggers that must ALL be true, actions, and limits. To branch (one trigger leads to one action, another trigger to a different action, e.g. good news long, bad news short) give each action `when`: the ids of the triggers it waits on; an action without `when` waits on all triggers. It is validated and saved as a draft the user reads and starts themselves; nothing trades from chat. On a validation error, fix the draft and call again.",
    input_schema: schema(StrategyDraft),
    eager_input_streaming: true,
  },
  {
    name: "revise_strategy",
    description:
      "Change a strategy that already exists: the user names it, or the chat was opened from its page (its id and current draft are then given to you). Send the complete new draft, not only the changed part; it is validated like draft_strategy and saved as a new revision of the same strategy. As there, an action may carry `when` (the ids of the triggers it waits on) to branch; without it the action waits on all triggers. A running strategy cannot be changed: ask the user to stop it first. Use draft_strategy for a new strategy.",
    // the draft's schema is draft_strategy's, sent once in the tool list; the draft is validated the same way on save
    input_schema: schema(ReviseInput),
    eager_input_streaming: true,
  },
];

export async function runTool(name: string, input: unknown, ctx: ToolCtx): Promise<ToolOutput> {
  if (!ctx.ext) return runAnyTool(name, input, ctx);
  // the Chrome Web Store allows no prediction markets in an extension: none are read, shown or traded there
  if (EXT_HIDDEN_TOOLS.has(name) || mentionsPredictionMarket(input)) return { result: { error: EXT_NO_PM }, isError: true };
  const out = await runAnyTool(name, input, ctx);
  return { ...out, result: stripPredictionMarkets(out.result), ...(out.card ? { card: stripPredictionMarkets(out.card) } : {}) };
}

async function runAnyTool(name: string, input: unknown, ctx: ToolCtx): Promise<ToolOutput> {
  switch (name) {
    case "market_quote": {
      const p = QuoteInput.safeParse(input);
      if (!p.success) return { result: { error: p.error.issues }, isError: true };
      const all = await market.perps();
      const rows = p.data.markets.map((m) => {
        const c = all.get(m.toUpperCase()) ?? all.get(m);
        return c
          ? { market: c.coin, price: c.mid ?? c.mark, change24hPct: +c.change24hPct.toFixed(2), fundingPctPerHour: +(c.fundingHourly * 100).toFixed(5), openInterestUsd: Math.round(c.openInterestUsd), volume24hUsd: Math.round(c.dayVolumeUsd), maxLeverage: c.maxLeverage }
          : { market: m, error: "not listed on Hyperliquid" };
      });
      return { result: { source: `hyperliquid ${market.network}`, at: new Date().toISOString(), rows }, card: { kind: "quotes", data: rows } };
    }
    case "read_signal": {
      const p = SignalInput.safeParse(input);
      if (!p.success) return { result: { error: p.error.issues }, isError: true };
      // a first read of a slow source (X posts) may need longer than an engine tick allows
      const r = await readSignal(p.data.signal, { maxWaitMs: 60_000 });
      return { result: r, card: { kind: "signal", data: { signal: p.data.signal, reading: r } } };
    }
    case "rank_expressions": {
      const p = ExpressInput.safeParse(input);
      if (!p.success) return { result: { error: p.error.issues }, isError: true };
      const ranked = await rankExpressions(p.data);
      return { result: ranked, card: { kind: "expressions", data: ranked } };
    }
    case "find_ideas": {
      const p = FindInput.safeParse(input);
      if (!p.success) return { result: { error: p.error.issues }, isError: true };
      const rows = await findIdeas(ctx.userId, p.data.query, p.data.limit);
      const quoted = `<ideas>\n${JSON.stringify(rows)}\n</ideas>`;
      return { result: rows.length ? quoted : "No saved ideas match yet.", card: { kind: "ideas", data: { query: p.data.query, rows } } };
    }
    case "save_idea": {
      const p = SaveInput.safeParse(input);
      if (!p.success) return { result: { error: "invalid idea", issues: p.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) }, isError: true };
      const r = await saveIdeaFromChat(ctx.userId, ctx.chatId, p.data);
      if ("error" in r) return { result: { error: r.error }, isError: true };
      const note = r.status === "merged" ? "This repeats an earlier idea closely, so it was merged into that one." : r.falsifiable ? "Saved privately. The judges are scoring it now and a paper trade opens at the current price." : "Saved privately and being scored. It has no horizon or no invalidation, so it cannot be paper traded; add both to get an outcome score.";
      return { result: { saved: true, ideaId: r.id, status: r.status, droppedFigures: r.dropped, note }, card: { kind: "idea", data: { id: r.mergedInto ?? r.id, title: r.title, status: r.status } } };
    }
    case "set_rules": {
      const r: any = await proposeRules(ctx.userId, input);
      return { result: r, card: r.proposalId ? { kind: "rules", data: r } : undefined };
    }
    case "research": {
      const coin = String((input as any)?.coin ?? "");
      const r = await researchTicker(ctx.userId, coin);
      if (!r.ok) return { result: r, isError: true };
      return { result: r, card: { kind: "research", data: r } };
    }
    case "my_trading": {
      const days = typeof (input as any)?.days === "number" ? (input as any).days : 30;
      const [t, flags] = await Promise.all([myTrading(ctx.userId, { days, recent: 10 }), flagsFor(ctx.userId, { limit: 15 })]);
      if (t.addresses === 0) {
        const result = { linked: 0, note: "No trading account linked yet. The user can link a Hyperliquid address on the Coach page or let the extension watch them trade." };
        return { result, card: { kind: "trading", data: result } };
      }
      const result = { days, ...t, flags: flags.map((f: any) => ({ kind: f.kind, severity: f.severity, coin: f.coin, line: f.line, at: f.at })) };
      return { result, card: { kind: "trading", data: result } };
    }
    case "propose_trade": {
      const p = TradeInput.safeParse(input);
      if (!p.success) return { result: { error: "invalid trade", issues: p.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) }, isError: true };
      const t = p.data;
      // spot (Solana, EVM) and prediction market sides are bought, never shorted, and carry no leverage
      const spot = t.venue === "solana" || t.venue === "evm" || t.market.startsWith("outcome:");
      if (spot && t.side === "short") return { result: { error: "This market is bought and sold, not shorted: use long to buy" }, isError: true };
      const lev = spot ? 1 : t.leverage ?? 1;
      const action: Action = {
        id: `chat-${Date.now()}`, venue: t.venue, kind: spot ? "buy" : "open", market: t.market, network: t.network, pay: t.pay, side: spot ? undefined : t.side, size: { usd: t.sizeUsd },
        leverage: spot ? undefined : lev, stopPct: t.stopPct, targetPct: t.targetPct, label: spot ? `Buy ${t.market} with $${t.sizeUsd}` : `${t.side === "long" ? "Long" : "Short"} ${t.market} ${lev}x with $${t.sizeUsd}`,
      };
      // a one-off trade is its own budget; the user's account limits still apply (guard.ts)
      const limits: Limits = { budgetUsd: t.sizeUsd, maxPerTradeUsd: t.sizeUsd, maxLeverage: lev, maxRuns: 1 };
      // every trade is live (owner 2026-12-26). A venue that is not ready (no key on, or not open yet) is refused
      // with the plain reason; the user still approves, and their device signs.
      const ready = await venueReady(ctx.userId, t.venue, t.network ?? null);
      if (!ready.ready) return { result: { error: ready.reason, note: "No request was made and nothing traded. Tell the user why in one sentence." }, isError: true };
      try {
        const req = await requestTrade({ userId: ctx.userId, source: "chat", chatId: ctx.chatId, action, limits, plan: t.plan, meta: { name: "tome" } }, { notify: toolNotify });
        // what the venue's spendable balance will be once this fills (now, less the amount, less the quoted fee)
        const after = await cashAfter(ctx.userId, req);
        return {
          result: { requested: true, requestId: req.id, status: "pending", expiresAt: req.expiresAt, quotedPrice: req.quote?.px, cashAfterUsd: after.usd, cashVenue: after.venue, note: "The user now sees a card with Approve and Reject. NOTHING HAS TRADED. Do not say it was placed, filled or opened. Your turn is over." },
          card: { kind: "trade", data: { id: req.id, request: req, cashAfterUsd: after.usd, cashVenue: after.venue } },
        };
      } catch (e) {
        if (e instanceof FundsError) {
          // the model offers a deposit or a size that fits, with ask_choice
          return { result: { error: e.message, cashUsd: e.haveUsd, neededUsd: e.needUsd, venue: e.venueName, note: "No request was made and nothing traded. The size is more than the user can spend on this venue. Offer Deposit or a size that fits (ask_choice), or tell them in one sentence." }, isError: true };
        }
        return { result: { error: (e as Error).message, limit: e instanceof LimitError ? e.scope : undefined, note: "No request was made and nothing traded. Tell the user why in one sentence." }, isError: true };
      }
    }
    case "my_account": {
      const s = await accountSnapshot(ctx.userId);
      return { result: s, card: { kind: "account", data: s } };
    }
    case "ask_choice": {
      const p = ChoiceInput.safeParse(input);
      if (!p.success) return { result: { error: "invalid choices", issues: p.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) }, isError: true };
      const options = [...new Set(p.data.options.map((o) => o.trim()).filter(Boolean))];
      if (options.length < 2) return { result: { error: "give at least two different options" }, isError: true };
      const data = { question: p.data.question.trim(), options, allowCustom: p.data.allowCustom ?? false };
      return { result: { asked: true, ...data, note: "The user sees the question with tappable answers. Your turn is over; their answer comes as their next message." }, card: { kind: "choices", data } };
    }
    case "find_outcomes": {
      const p = FindOutcomesInput.safeParse(input);
      if (!p.success) return { result: { error: "invalid search" }, isError: true };
      try {
        const network = p.data.network ?? "mainnet";
        // an event's "none of the listed" answer that nobody traded sits at a made-up 50%: not an odd worth showing
        const markets = (await findOutcomes(p.data.query ?? "", { network, limit: 100, sort: "volume" }))
          .filter((m) => m.dayVolumeUsd || !/none of the listed/i.test(m.question)).slice(0, p.data.limit ?? 6);
        return {
          result: { network, markets: markets.map((m) => ({ id: m.id, question: m.question, expiry: m.expiry, sides: m.sides.map((s) => ({ market: s.market, name: s.name, price: s.mid ?? s.mark })), dayVolumeUsd: m.dayVolumeUsd })) },
          card: { kind: "outcomes", data: { network, markets } },
        };
      } catch (e) {
        return { result: { error: (e as Error).message }, isError: true };
      }
    }
    case "close_position": {
      const p = CloseInput.safeParse(input);
      if (!p.success) return { result: { error: "invalid close", issues: p.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) }, isError: true };
      const held = await q<any>(
        `select p.id, p.market, p.side from positions p join accounts a on a.id = p.account_id
          where a.user_id = $1 and p.closed_at is null and p.mode = 'live' and lower(p.market) = lower($2) and ($3::text is null or p.side = $3)
          order by p.opened_at`, [ctx.userId, p.data.market, p.data.side ?? null]);
      if (held.length === 0) return { result: { error: `You hold no open position in ${p.data.market}.` }, isError: true };
      const kinds = new Set(held.map((h) => h.side));
      if (kinds.size > 1) return { result: { error: "More than one position matches; ask which side.", held: held.map((h) => ({ side: h.side })) }, isError: true };
      const out: any[] = [];
      let card: any;
      if (held.length > 1) {
        // several live positions in the same market and side close with one request, one signature
        const req = await requestClose({ userId: ctx.userId, source: "chat", chatId: ctx.chatId, positionIds: held.map((h) => h.id), reason: "closed by you", plan: "You asked to close this position.", actionId: `close-${held[0].id}` }, { notify: toolNotify }).catch((e) => { out.push((e as Error).message); return null; });
        if (req) return { result: { requested: true, requestId: req.id, note: "The user now sees a close card with Approve and Reject. NOTHING HAS CLOSED YET." }, card: { kind: "trade", data: { id: req.id, request: req } } };
        return { result: { error: out[0] ?? "the close could not be asked" }, isError: true };
      }
      for (const h of held) {
        try {
          const r = await closeOwnPosition(h.id, ctx.userId, toolNotify);
          if (r.trade) card = { kind: "trade", data: { id: (r.trade as any).id, request: r.trade } };
          out.push("a close request is waiting for the user's approval");
        } catch (e) { out.push((e as Error).message); }
      }
      return card
        ? { result: { requested: true, requestId: card.data.id, notes: out, note: "The user now sees a close card with Approve and Reject. NOTHING HAS CLOSED YET." }, card }
        : { result: { closed: out } };
    }
    case "draft_strategy": {
      const p = await checkDraft(input);
      if (!p.ok) return { result: { error: p.error, issues: p.issues }, isError: true };
      // the draft as created is revision 1 (docs/WORKFLOW.md); edits go through revise_strategy
      const row = await one<{ id: string }>(
        `with s as (insert into strategies (user_id, chat_id, draft, mode, status) values ($1,$2,$3,'alerts','draft') returning id, draft)
         insert into strategy_revisions (strategy_id, n, draft, source) select id, 1, draft, 'created' from s returning strategy_id as id`,
        [ctx.userId, ctx.chatId, JSON.stringify(p.draft)],
      );
      return { result: { saved: true, strategyId: row!.id, note: "Saved as a draft. The user reviews it and starts it; Start opens on Live (asks before every trade) when a wallet is switched on for every venue it trades on, else on Alerts with the reason. They pick Alerts or Live." }, card: { kind: "strategy", data: { id: row!.id, draft: p.draft } } };
    }
    case "revise_strategy": {
      const p = ReviseInput.safeParse(input);
      if (!p.success) return { result: { error: "invalid input", issues: p.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) }, isError: true };
      try {
        const r = await saveRevision(ctx.userId, p.data.strategyId, p.data.draft, { note: p.data.note, source: "chat" });
        return {
          result: { saved: true, strategyId: p.data.strategyId, revision: r.revision, note: "Saved as a new revision of the same strategy. It is a draft: nothing runs until the user starts it." },
          card: { kind: "strategy", data: { id: p.data.strategyId, draft: r.draft, revision: r.revision } },
        };
      } catch (e) {
        if (!(e instanceof StrategyEditError)) throw e;
        if (e.code === 409) return { result: { error: "This strategy is running, so nothing was changed. Ask the user to stop it first, then call revise_strategy again." }, isError: true };
        if (e.code === 404) return { result: { error: "No strategy of this user has that id. Nothing was changed." }, isError: true };
        return { result: { error: e.message, issues: e.issues, note: "Nothing was saved. Fix the draft and call again." }, isError: true };
      }
    }
  }
  const widget = (await runDataTool(name, input, ctx)) ?? (await runTradeTool(name, input, ctx));
  if (widget) return widget;
  return { result: { error: `unknown tool ${name}` }, isError: true };
}

/**
 * M1 expression ranking from live Hyperliquid data. Expected move of each candidate is scaled by its
 * realized 30-day volatility relative to the first candidate (a beta proxy until the event-study table
 * exists, M3); risk is one daily volatility move; carry is funding over the horizon.
 */
/**
 * What the user can still spend on the trade's venue once this open fills: the venue's spendable balance now
 * (Hyperliquid withdrawable; Solana or EVM USDC when the trade pays USDC), less the amount, less the quoted fee.
 * Null when the balance is unknown, or the trade pays with SOL or ETH (a USDC figure would say nothing then).
 */
export async function cashAfter(userId: string, req: { order?: any; quote?: any }): Promise<{ usd: number | null; venue: string | null }> {
  const o = req.order ?? {};
  const spend = Number(o.size_usd);
  if (!Number.isFinite(spend) || !o.venue || !o.network) return { usd: null, venue: null };
  const outcome = String(o.market ?? "").startsWith("outcome:");
  if (outcome || (o.venue !== "hyperliquid" && String(o.pay ?? "").toUpperCase() !== "USDC")) return { usd: null, venue: null };
  const have = await spendableFor(userId, o.venue, o.network);
  if (have.usd === null) return { usd: null, venue: have.name };
  const fee = Number(req.quote?.est_fee_usd ?? 0);
  return { usd: Math.round((have.usd - spend - (Number.isFinite(fee) ? fee : 0)) * 1e6) / 1e6, venue: have.name };
}

async function rankExpressions(x: z.infer<typeof ExpressInput>) {
  const all = await market.perps();
  const vols: Record<string, number> = {};
  for (const m of x.candidates) {
    const c = all.get(m.toUpperCase()) ?? all.get(m);
    if (!c) continue;
    const candles = await market.candles(c.coin, "1d", 31 * 86400e3).catch(() => []);
    const rets = candles.slice(1).map((k, i) => Math.log(k.c / candles[i]!.c));
    const mean = rets.reduce((a, b) => a + b, 0) / Math.max(rets.length, 1);
    vols[c.coin] = rets.length > 5 ? Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length - 1)) : NaN;
  }
  const base = Object.values(vols).find((v) => Number.isFinite(v));
  const cfg = manifest().betas;
  const coins = x.candidates.map((m) => (all.get(m.toUpperCase()) ?? all.get(m))?.coin).filter(Boolean) as string[];
  const betas = x.catalystType ? await betasFor(x.catalystType, coins, x.horizonHours) : new Map();
  const ref = coins.map((c) => betas.get(c)).find((b) => b && b.n >= cfg.minN);
  const betaHorizon = cfg.horizonsH.reduce((a, h) => (Math.abs(h - x.horizonHours) < Math.abs(a - x.horizonHours) ? h : a), cfg.horizonsH[0]!);
  const rows = x.candidates.map((m) => {
    const c = all.get(m.toUpperCase()) ?? all.get(m);
    if (!c) return { market: m, error: "not listed" };
    const vol = vols[c.coin];
    if (!Number.isFinite(vol) || !base) return { market: c.coin, error: "not enough price history" };
    // measured event beta (move after this catalyst type vs the first candidate), shrunk toward the volatility ratio
    const volBeta = vol! / base;
    const b = betas.get(c.coin);
    let beta = volBeta, basis = "30-day volatility";
    if (ref && b && b.n >= cfg.minN) {
      const w = Math.min(b.n, ref.n) / (Math.min(b.n, ref.n) + cfg.shrinkK);
      beta = w * (b.moveMean / ref.moveMean) + (1 - w) * volBeta;
      basis = `${b.n} past events`;
    }
    const movePct = x.moveIfRightPct * beta;
    const riskPct = vol! * 100 * Math.sqrt(Math.min(x.horizonHours / 24, 7));
    // cost of holding: longs pay positive funding, shorts receive it (negative = you are paid)
    const carryCostPct = (x.direction === "long" ? 1 : -1) * c.fundingHourly * 100 * x.horizonHours;
    const liquid = c.dayVolumeUsd > 1_000_000;
    return {
      market: c.coin,
      expectedMovePct: +movePct.toFixed(2),
      riskPct: +riskPct.toFixed(2),
      carryCostPct: +carryCostPct.toFixed(3),
      rewardToRisk: +((movePct - carryCostPct) / riskPct).toFixed(2),
      dailyVolPct: +(vol! * 100).toFixed(2),
      volume24hUsd: Math.round(c.dayVolumeUsd),
      maxLeverage: c.maxLeverage,
      liquid,
      basis,
      eventHorizonHours: b ? betaHorizon : undefined,
      eventMovePct: b ? +b.moveMean.toFixed(2) : undefined,
      ordinaryMovePct: b ? +b.baseMean.toFixed(2) : undefined,
    };
  });
  const ok = rows.filter((r: any) => !r.error && r.liquid).sort((a: any, b: any) => b.rewardToRisk - a.rewardToRisk);
  const usedEvents = rows.some((r: any) => r.basis && r.basis !== "30-day volatility");
  return {
    catalystType: x.catalystType ?? null,
    usedEvents,
    method: usedEvents
      ? "Move if right scales your expected move by how much each market moved after past events of this kind only (eventMovePct: average absolute move over eventHorizonHours after the release, vs ordinaryMovePct over the same window on other days; Hyperliquid 4-hour candles around official dates), blended with 30-day volatility while the sample is small. Risk is a typical move over the horizon. Carry cost is the funding you pay over the horizon; green means you get paid."
      : "Move if right scales your expected move by how much each market usually moves (30-day volatility). Risk is a typical move over the horizon. Carry cost is the funding you pay over the horizon; green means you get paid. Measured moves around past events are used when the idea names a catalyst tome has history for (FOMC and CPI today).",
    pick: ok[0]?.market ?? null,
    rows,
  };
}
