import type { SignalKind, SignalParamsOf } from "@tome/core";
import type { ReadCtx } from "../deps.ts";

export type Reading =
  | { ok: true; value: number; unit: string; at: number; source: string }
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

export const ok = (ctx: ReadCtx, value: number, unit: string, source: string): Reading => ({ ok: true, value, unit, at: ctx.deps.now(), source });
export const no = (reason: string): Reading => ({ ok: false, reason });
