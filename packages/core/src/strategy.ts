// A strategy is what one sentence becomes: signals to watch, triggers that must ALL be true, and
// the actions to take when they are. An action may instead name the triggers it waits on (`when`), so
// one strategy can branch: one trigger leads to one action, another trigger to a different action.
// The compiler produces this from the model's draft and it is validated here before anything is shown
// to the user or run by the engine.
import { z } from "zod";

export const Venue = z.enum(["hyperliquid", "solana", "evm"]);
export type Venue = z.infer<typeof Venue>;

export const SignalKind = z.enum([
  "price", // params: { venue, market }
  "funding", // params: { market } hourly funding rate on Hyperliquid
  "open_interest", // params: { market }
  "liquidations", // params: { market?, side?: "long"|"short", window }
  "x_posts", // params: { handle, about? } new posts by an account, optional topic filter
  "x_mentions", // params: { query, window } mention count
  "news", // params: { query, window } headline count
  "polymarket", // params: { market } probability of YES
  "wallet", // params: { address, chain } buys by a followed wallet
  "calendar", // params: { event } e.g. FOMC, CPI, earnings:NVDA
  "forecast", // params: { question } model forecast probability, updated on news
  "indicator", // params: { market, name: rsi|sma|ema|macd|bbands|atr, period, timeframe }
  "fear_greed", // params: {}
  "time", // params: { cron } scheduled
]);
export type SignalKind = z.infer<typeof SignalKind>;

export const Signal = z.object({
  id: z.string().min(1),
  kind: SignalKind,
  label: z.string().min(1), // plain English, shown on the card
  params: z.record(z.unknown()),
});
export type Signal = z.infer<typeof Signal>;

export const TriggerOp = z.enum(["lt", "lte", "gt", "gte", "crosses_above", "crosses_below", "change_pct_gte", "change_pct_lte", "event", "sentiment_positive", "sentiment_negative"]);
export type TriggerOp = z.infer<typeof TriggerOp>;

/** Ops that hold when Claude reads a new matching post or headline as good (or bad) news for the trigger's subject. */
export const SENTIMENT_OPS = ["sentiment_positive", "sentiment_negative"] as const;
export const isSentimentOp = (op: string): op is (typeof SENTIMENT_OPS)[number] => (SENTIMENT_OPS as readonly string[]).includes(op);
/** The signal kinds a sentiment trigger can watch: the ones whose items are posts or headlines. */
export const SENTIMENT_SIGNALS = ["news", "x_posts"] as const;

export const Trigger = z.object({
  id: z.string().min(1),
  signal: z.string().min(1), // Signal.id
  op: TriggerOp,
  value: z.number().optional(), // threshold; absent only for "event"
  windowSecs: z.number().int().positive().optional(), // for change_pct_* and counts
  subject: z
    .string()
    .min(1)
    .max(120)
    .optional()
    .describe("sentiment ops only: who or what the news must be good or bad for, e.g. Anthropic; left out = the signal's query, topic or handle"),
  label: z.string().min(1),
});
export type Trigger = z.infer<typeof Trigger>;

/** Margin committed to the trade. Position size (notional) = margin x leverage. */
export const Size = z.union([
  z.object({ usd: z.number().positive().describe("margin in USD; the position is this times leverage") }),
  z.object({ pctOfBudget: z.number().positive().max(100) }),
]);

export const Action = z.object({
  id: z.string().min(1),
  venue: Venue,
  kind: z.enum(["open", "close", "buy", "sell"]),
  market: z.string().min(1), // HL coin (e.g. "ETH", "xyz:NVDA"), HL outcome ("outcome:<id>:yes|no"), Solana mint, or EVM token address
  pay: z.enum(["SOL", "USDC"]).optional(), // Solana mainnet buys: what is spent (default SOL)
  network: z.string().min(1).optional(), // which network of the venue: Hyperliquid "mainnet", Solana "mainnet", EVM "arbitrum" | "base" | "ethereum"; left out = the venue's default (mainnet); older testnet names stay for existing positions
  side: z.enum(["long", "short"]).optional(), // perps only
  size: Size,
  leverage: z.number().positive().max(1000).optional(),
  stopPct: z.number().positive().max(100).optional(), // loss on the position that closes it
  targetPct: z.number().positive().optional(),
  when: z
    .array(z.string().min(1))
    .min(1)
    .optional()
    .describe("ids of the triggers this action waits on; leave out to wait on all triggers; use it to branch (one trigger leads to one action, another trigger to a different action)"),
  label: z.string().min(1),
});
export type Action = z.infer<typeof Action>;

export const Limits = z.object({
  budgetUsd: z.number().positive(), // the most this strategy can ever have at work
  maxPerTradeUsd: z.number().positive(),
  maxLeverage: z.number().positive().max(1000),
  dailyLossUsd: z.number().positive().optional(),
  expiresAt: z.string().datetime().optional(),
  maxRuns: z.number().int().positive().default(1), // how many times the action set may fire; with branches (`when`), how many times each action may
});
export type Limits = z.infer<typeof Limits>;

export const StrategyDraft = z
  .object({
    name: z.string().min(1).max(80),
    thesis: z.string().min(1), // the user's own words
    signals: z.array(Signal).min(1).max(8),
    triggers: z.array(Trigger).min(1).max(8),
    actions: z.array(Action).max(6), // at least one, unless this is a watch (checked below)
    limits: Limits,
    watch: z
      .boolean()
      .optional()
      .describe("leave out. Set only by the watch tool: a watch has one signal, one trigger and no actions, runs in alerts mode only and never trades"),
    checkEverySecs: z.number().int().min(15).max(3600).default(30),
    citedIdeas: z.array(z.object({ ideaId: z.string(), w: z.number().min(0).max(1) })).default([]),
  })
  .superRefine((s, ctx) => {
    const ids = new Set(s.signals.map((x) => x.id));
    for (const t of s.triggers) {
      if (!ids.has(t.signal)) ctx.addIssue({ code: "custom", message: `trigger ${t.id} watches unknown signal ${t.signal}` });
      if (isSentimentOp(t.op)) {
        // value, when given, is how many newly matching items must read that way (default 1)
        const sig = s.signals.find((x) => x.id === t.signal);
        if (sig && !(SENTIMENT_SIGNALS as readonly string[]).includes(sig.kind)) ctx.addIssue({ code: "custom", message: `trigger ${t.id} reads sentiment, which needs a news or x_posts signal, not ${sig.kind}` });
        continue;
      }
      if (t.op !== "event" && t.value === undefined) ctx.addIssue({ code: "custom", message: `trigger ${t.id} needs a value` });
      if (t.op.startsWith("change_pct") && !t.windowSecs) ctx.addIssue({ code: "custom", message: `trigger ${t.id} needs windowSecs` });
    }
    for (const a of s.actions) {
      if (a.venue === "hyperliquid" && a.kind === "open" && !a.side) ctx.addIssue({ code: "custom", message: `action ${a.id} needs long or short` });
      if (a.leverage && a.leverage > s.limits.maxLeverage) ctx.addIssue({ code: "custom", message: `action ${a.id} leverage ${a.leverage} above the limit ${s.limits.maxLeverage}` });
      if ("usd" in a.size && a.size.usd > s.limits.maxPerTradeUsd) ctx.addIssue({ code: "custom", message: `action ${a.id} size above maxPerTradeUsd` });
    }
    // a watch only tells the user when its one trigger holds: it has no actions, so it can never trade
    if (s.watch) {
      if (s.actions.length > 0) ctx.addIssue({ code: "custom", path: ["actions"], message: "a watch has no actions: it only alerts" });
      if (s.signals.length !== 1) ctx.addIssue({ code: "custom", path: ["signals"], message: "a watch has exactly one signal" });
      if (s.triggers.length !== 1) ctx.addIssue({ code: "custom", path: ["triggers"], message: "a watch has exactly one trigger" });
      return;
    }
    if (s.actions.length === 0) ctx.addIssue({ code: "custom", path: ["actions"], message: "a strategy needs at least one action" });
    // branches: an action may wait on some of the triggers only. Every id must be a trigger, and no trigger may be left without an action.
    const triggerIds = new Set(s.triggers.map((t) => t.id));
    const waitedOn = new Set<string>();
    for (const a of s.actions) {
      for (const id of a.when ?? triggerIds) {
        waitedOn.add(id);
        if (!triggerIds.has(id)) ctx.addIssue({ code: "custom", message: `action ${a.id} waits on unknown trigger ${id}` });
      }
    }
    for (const t of s.triggers) {
      if (!waitedOn.has(t.id)) ctx.addIssue({ code: "custom", message: `trigger ${t.id} leads to no action: name it in an action's when, or remove it` });
    }
    const w = s.citedIdeas.reduce((a, c) => a + c.w, 0);
    if (w > 1.000001) ctx.addIssue({ code: "custom", message: "cited idea weights sum above 1" });
  });
export type StrategyDraft = z.infer<typeof StrategyDraft>;

export const StrategyMode = z.enum(["practice", "alerts", "live"]);
export type StrategyMode = z.infer<typeof StrategyMode>;

/** Does this draft branch, that is, does any action name the triggers it waits on? Without branches every action waits on every trigger. */
export function hasBranches(draft: { actions: { when?: string[] }[] }): boolean {
  return draft.actions.some((a) => Array.isArray(a.when) && a.when.length > 0);
}
