// Reads the current value of a Signal through the reader registry. Each kind either returns a real
// number from a live source or says plainly why it cannot; the engine never invents a value.
import { SignalParams, type Signal, type SignalKind } from "@tome/core";
import { NotReady } from "./cache.ts";
import { realDeps, type Deps, type ReadCtx } from "./deps.ts";
import { calendar } from "./readers/calendar.ts";
import { funding, indicator, market, openInterest, price } from "./readers/market.ts";
import { news } from "./readers/news.ts";
import { fearGreed, forecast, liquidations, polymarket, time } from "./readers/simple.ts";
import type { Reader, Reading } from "./readers/types.ts";
import { wallet } from "./readers/wallet.ts";
import { xMentions, xPosts } from "./readers/x.ts";

export type { Reading, Item, Detail } from "./readers/types.ts";
export { market };

/** One reader per signal kind. Adding a kind to SignalKind without a reader here is a type error. */
export const READERS: { [K in SignalKind]: Reader<K> } = {
  price, funding, open_interest: openInterest, indicator, fear_greed: fearGreed, polymarket, forecast, time,
  calendar, news, x_posts: xPosts, x_mentions: xMentions, wallet, liquidations,
};

export interface ReadOptions {
  /** the strategy asking: "new since the last check" is counted per strategy. Leave out for one-off reads (they change no state). */
  strategyId?: string;
  /** how long to wait on a slow source before answering "not ready" (default 5 s, so an engine tick never stalls) */
  maxWaitMs?: number;
  deps?: Deps;
}

export async function readSignal(s: Signal, o: ReadOptions = {}): Promise<Reading> {
  const reader = READERS[s.kind] as Reader<any> | undefined;
  if (!reader) return { ok: false, reason: `${s.kind} signals are not wired yet` };
  const parsed = SignalParams[s.kind].safeParse(s.params ?? {});
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    return { ok: false, reason: `${s.kind} params: ${i?.path.join(".") || "params"} ${i?.message ?? "invalid"}` };
  }
  const ctx: ReadCtx = { scope: o.strategyId, signalId: s.id, deps: o.deps ?? realDeps, maxWaitMs: o.maxWaitMs ?? 5_000 };
  try {
    const r = await reader.read(parsed.data, ctx);
    if (r.ok && !Number.isFinite(r.value)) return { ok: false, reason: `${s.kind} source returned no number` };
    return r;
  } catch (e) {
    if (e instanceof NotReady) return { ok: false, reason: `${s.kind}: ${e.message}` };
    return { ok: false, reason: (e as Error).message };
  }
}

/** What the chat model may build strategies on today, straight from the registry (so the prompt cannot drift). */
export function wiredSignals(): { kind: SignalKind; wired: boolean; params: string; note: string }[] {
  return (Object.values(READERS) as Reader[]).map((r) => ({ kind: r.kind, wired: r.wired, params: r.params, note: r.note }));
}

/** The same list as prompt text: one line per kind, unwired kinds marked. */
export function wiredSignalsText(): string {
  return wiredSignals().map((r) => `- ${r.kind} ${r.params}${r.wired ? "" : " [not wired]"}: ${r.note}`).join("\n");
}
