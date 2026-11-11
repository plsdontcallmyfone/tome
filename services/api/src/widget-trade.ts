// Chat widgets, trade side (follow-up plan, parts D and F). This file owns its own tools and routes;
// tools.ts and server.ts only spread them in, so two sessions can work without touching the same file.
import type http from "node:http";
import type Anthropic from "@anthropic-ai/sdk";
import type { ToolCtx, ToolOutput } from "./tools.ts";

type Json = (res: http.ServerResponse, code: number, body: unknown) => void;
type Body = (req: http.IncomingMessage, max?: number) => Promise<any>;
type Caller = { userId: string };
type Handler = (req: http.IncomingMessage, res: http.ServerResponse, c: Caller, m: RegExpMatchArray) => Promise<void>;

/** Tool definitions the model sees. */
export const tradeToolDefs: Anthropic.Beta.BetaTool[] = [];

/** Runs one of this file's tools; null when the name is not ours. */
export async function runTradeTool(name: string, input: unknown, ctx: ToolCtx): Promise<ToolOutput | null> {
  void name; void input; void ctx;
  return null;
}

export function tradeWidgetRoutes(json: Json, body: Body, notify: (userId: string, ev: any) => void): [string, RegExp, Handler][] {
  void json; void body; void notify;
  return [];
}
