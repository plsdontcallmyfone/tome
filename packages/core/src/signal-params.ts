// Parameters of each signal kind. Signal.params stays a loose record in drafts (the model writes it);
// the signal readers parse it with these before reading, so a bad param is a plain reason, not a crash.
import { z } from "zod";
import type { SignalKind } from "./strategy";

const market = z.string().min(1).describe("Hyperliquid coin, e.g. ETH or xyz:NVDA");
/** "new": items that appeared since this strategy's last check (0 on the first check). "window": items inside the last windowMins. */
const count = (d: "new" | "window") => z.enum(["new", "window"]).default(d);
const windowMins = z.coerce.number().positive().max(7 * 24 * 60).default(60);

export const SignalParams = {
  price: z.object({
    venue: z.enum(["hyperliquid", "solana"]).default("hyperliquid"),
    market: z.string().min(1).describe("Hyperliquid coin, or a Solana mint address (SOL works as a name)"),
  }),
  funding: z.object({ market }),
  open_interest: z.object({ market }),
  liquidations: z.object({ market: z.string().optional(), side: z.enum(["long", "short"]).optional(), window: z.unknown().optional() }),
  x_posts: z.object({
    handle: z.string().min(1).describe("X account without the @"),
    about: z.string().optional().describe("only posts containing these words"),
    count: count("new"),
    windowMins,
  }),
  x_mentions: z.object({ query: z.string().min(2).describe("words or a cashtag to search X for"), count: count("window"), windowMins }),
  news: z.object({ query: z.string().min(2).describe("words that must all appear in the headline or summary"), count: count("window"), windowMins }),
  polymarket: z.object({ market: z.string().min(1).describe("Polymarket market slug") }),
  wallet: z.object({
    address: z.string().min(32).max(44),
    chain: z.enum(["solana", "solana-devnet"]).default("solana"),
    metric: z.enum(["txs", "sol_balance", "token_balance"]).default("txs").describe("txs: new transactions since the last check; balances in whole units"),
    mint: z.string().optional().describe("token mint, for token_balance"),
  }),
  calendar: z.object({
    event: z.string().min(1).describe("FOMC or CPI"),
    metric: z.enum(["minutes_to", "minutes_since", "released"]).default("minutes_to").describe("released: 1 when a release happened since the last check"),
  }),
  forecast: z.object({ question: z.string().min(4).describe("what to look up on Polymarket; the most traded open market that matches is used") }),
  indicator: z.object({
    market,
    name: z.enum(["rsi", "sma", "ema", "macd", "bbands", "atr"]),
    period: z.coerce.number().int().min(2).max(400).default(14),
    timeframe: z.enum(["1m", "5m", "15m", "1h", "4h", "1d"]).default("1h"),
    output: z.string().optional().describe("macd: macd | signal | hist (default hist). bbands: upper | middle | lower | pctb (default pctb)"),
    fast: z.coerce.number().int().min(2).max(200).optional(),
    slow: z.coerce.number().int().min(3).max(400).optional(),
    signal: z.coerce.number().int().min(2).max(200).optional(),
    mult: z.coerce.number().positive().max(10).optional().describe("bbands width in standard deviations, default 2"),
  }),
  fear_greed: z.object({}),
  time: z.object({ cron: z.string().optional() }),
} satisfies Record<SignalKind, z.ZodTypeAny>;

export type SignalParamsOf<K extends SignalKind> = z.infer<(typeof SignalParams)[K]>;
