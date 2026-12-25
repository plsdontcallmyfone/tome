import type { SignalKind, SignalParamsOf } from "@tome/core";
import type { ReadCtx } from "../deps.ts";

/**
 * One thing behind a count: a headline or a post. `at` is an ISO time.
 * - id: the source's own id (the headline's link, the post id); the sentiment cache is keyed by it.
 * - source: the reader kind it came from ("news", "x"); handle, name, avatar only when the source gives them.
 * - match: true for the items the signal counted this check (new since the last check, or inside the window),
 *   and, on a signal with a sentiment trigger, only those Claude read that way.
 * - sentiment: Claude's reading for the trigger's subject; absent when not classified (past the daily cap,
 *   no classifier, or the call failed: never guessed).
 */
export interface Item {
  title: string; by?: string; url?: string; at: string;
  id?: string; source?: "x" | "news" | (string & {}); handle?: string; name?: string; avatar?: string;
  match?: boolean; sentiment?: "positive" | "negative" | "neutral";
}
/** What a reading was made of, for the cards: the newest items, the market's question, the index label. */
export interface Detail { items?: Item[]; question?: string; url?: string; label?: string }

export type Reading =
  | { ok: true; value: number; unit: string; at: number; source: string; detail?: Detail }
  | { ok: false; reason: string };

export interface Reader<K extends SignalKind = SignalKind> {
  kind: K;
  /** false: declared in the schema but there is no source for it yet; `note` says why */
  wired: boolean;
  /** the params in one plain line, for the chat prompt */
  params: string;
  /** what the number is, where it comes from and what it costs */
  note: string;
  read(p: SignalParamsOf<K>, ctx: ReadCtx): Promise<Reading>;
}

export const ok = (ctx: ReadCtx, value: number, unit: string, source: string, detail?: Detail): Reading =>
  ({ ok: true, value, unit, at: ctx.deps.now(), source, ...(detail ? { detail } : {}) });
export const no = (reason: string): Reading => ({ ok: false, reason });
