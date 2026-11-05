// Tools the chat model can call. Every figure the model shows comes from one of these (no invented
// numbers); every strategy it proposes goes through StrategyDraft validation before the user sees it.
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { StrategyDraft, Signal } from "@tome/core";
import { one } from "@tome/db";
import { market, readSignal } from "@tome/signals";

export type Card = { kind: string; data: unknown };
export interface ToolCtx { userId: string; chatId: string }
export interface ToolOutput { result: unknown; card?: Card; isError?: boolean }

const QuoteInput = z.object({ markets: z.array(z.string()).min(1).max(12) });
const SignalInput = z.object({ signal: Signal });
const ExpressInput = z.object({
  thesis: z.string(),
  direction: z.enum(["long", "short"]),
  candidates: z.array(z.string()).min(1).max(10).describe("Hyperliquid perp coins that could express the thesis, e.g. ETH, SOL, xyz:NVDA"),
  horizonHours: z.number().positive().describe("how long the thesis needs to play out"),
  moveIfRightPct: z.number().positive().describe("the user's or your stated expected move of the main asset if right"),
});

function schema(z_: z.ZodTypeAny): Anthropic.Tool.InputSchema {
  const s = zodToJsonSchema(z_, { target: "jsonSchema7", $refStrategy: "none" }) as any;
  delete s.$schema;
  return s;
}

export const TOOL_DEFS: Anthropic.Beta.BetaTool[] = [
  {
    name: "market_quote",
    description: "Live Hyperliquid perp data for markets: price, 24h change, hourly funding, open interest, 24h volume, max leverage. Use before quoting any number.",
    input_schema: schema(QuoteInput),
    eager_input_streaming: true,
  },
  {
    name: "read_signal",
    description: "Read the current value of one signal exactly as the engine would (price, funding, open_interest, indicator rsi/sma, fear_greed, polymarket). Says plainly when a signal kind is not wired yet.",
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
    name: "draft_strategy",
    description:
      "Turn the user's idea into a strategy: signals to watch, triggers that must ALL be true, actions, and limits. It is validated and saved as a draft the user reads and starts themselves; nothing trades from chat. On a validation error, fix the draft and call again.",
    input_schema: schema(StrategyDraft),
    eager_input_streaming: true,
  },
];

export async function runTool(name: string, input: unknown, ctx: ToolCtx): Promise<ToolOutput> {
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
      const r = await readSignal(p.data.signal);
      return { result: r, card: { kind: "signal", data: { signal: p.data.signal, reading: r } } };
    }
    case "rank_expressions": {
      const p = ExpressInput.safeParse(input);
      if (!p.success) return { result: { error: p.error.issues }, isError: true };
      const ranked = await rankExpressions(p.data);
      return { result: ranked, card: { kind: "expressions", data: ranked } };
    }
    case "draft_strategy": {
      const p = StrategyDraft.safeParse(input);
      if (!p.success) return { result: { error: "invalid strategy", issues: p.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) }, isError: true };
      for (const a of p.data.actions) {
        if (a.venue !== "hyperliquid") continue;
        const c = await market.perp(a.market).catch(() => null);
        if (!c) return { result: { error: `${a.market} is not a Hyperliquid perp` }, isError: true };
        if ((a.leverage ?? 1) > c.maxLeverage) return { result: { error: `${a.market} allows at most ${c.maxLeverage}x` }, isError: true };
      }
      const row = await one<{ id: string }>("insert into strategies (user_id, chat_id, draft, mode, status) values ($1,$2,$3,'practice','draft') returning id", [ctx.userId, ctx.chatId, JSON.stringify(p.data)]);
      return { result: { saved: true, strategyId: row!.id, note: "Saved as a draft. The user reviews it and chooses practice, alerts or live." }, card: { kind: "strategy", data: { id: row!.id, draft: p.data } } };
    }
  }
  return { result: { error: `unknown tool ${name}` }, isError: true };
}

/**
 * M1 expression ranking from live Hyperliquid data. Expected move of each candidate is scaled by its
 * realized 30-day volatility relative to the first candidate (a beta proxy until the event-study table
 * exists, M3); risk is one daily volatility move; carry is funding over the horizon.
 */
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
  const rows = x.candidates.map((m) => {
    const c = all.get(m.toUpperCase()) ?? all.get(m);
    if (!c) return { market: m, error: "not listed" };
    const vol = vols[c.coin];
    if (!Number.isFinite(vol) || !base) return { market: c.coin, error: "not enough price history" };
    const beta = vol! / base;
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
    };
  });
  const ok = rows.filter((r: any) => !r.error && r.liquid).sort((a: any, b: any) => b.rewardToRisk - a.rewardToRisk);
  return {
    method: "Move if right scales your expected move by how much each market usually moves (30-day volatility). Risk is a typical move over the horizon. Carry cost is the funding you pay over the horizon; green means you get paid. Betas from real catalyst history replace the volatility scaling in a later release.",
    pick: ok[0]?.market ?? null,
    rows,
  };
}
