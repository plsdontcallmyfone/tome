// A user-owned agent. It belongs to one user and trades only that user's accounts. The model proposes a
// decision (AgentDecision); deterministic checks and the executor decide whether and how it trades.
import { z } from "zod";
import { Venue } from "./strategy";

/** Risk the owner allows, all as percent of the agent's budget. */
export const AgentRisk = z.object({
  perTradePct: z.number().positive().max(100).describe("most of the budget one trade may lose at its stop"),
  dailyLossPct: z.number().positive().max(100).describe("loss in a UTC day that halts the agent"),
  maxDrawdownPct: z.number().positive().max(100).describe("fall from the agent's best equity that halts it"),
});
export type AgentRisk = z.infer<typeof AgentRisk>;

export const AgentMode = z.enum(["practice", "live"]);
export type AgentMode = z.infer<typeof AgentMode>;

/** What the owner sets. Risk fields left out take the defaults from config (agents.default_*). */
export const AgentSpec = z.object({
  name: z.string().min(1).max(60),
  brief: z.string().min(10).max(2000).describe("the owner's instructions in plain words"),
  markets: z.array(z.string().min(1).max(64)).min(1).max(12),
  venue: Venue.default("hyperliquid"),
  mode: AgentMode.default("practice"),
  budgetUsd: z.number().positive().max(10_000_000),
  maxLeverage: z.number().min(1).max(50).default(3),
  risk: AgentRisk.partial().default({}),
  tickSecs: z.number().int().positive().optional(),
  useIdeaPool: z.boolean().default(true),
  royaltyBps: z.number().int().min(0).max(5000).optional(),
});
export type AgentSpec = z.infer<typeof AgentSpec>;

export const AgentCite = z.object({ ideaId: z.string(), w: z.number().min(0).max(1) });
export type AgentCite = z.infer<typeof AgentCite>;

/** The model's answer for one tick. Everything in it is re-checked before anything trades. */
export const AgentDecision = z.object({
  action: z.enum(["none", "open", "close"]),
  market: z.string().optional(),
  side: z.enum(["long", "short"]).optional(),
  sizePctOfBudget: z.number().nonnegative().max(100).optional(),
  leverage: z.number().positive().max(1000).optional(),
  stopPct: z.number().positive().max(100).optional(),
  targetPct: z.number().positive().optional(),
  thesis: z.string().max(1200),
  cites: z.array(AgentCite).max(6).default([]),
});
export type AgentDecision = z.infer<typeof AgentDecision>;
