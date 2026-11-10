// User-owned agents (docs/BACKEND.md B5). Every route is scoped to the caller: an agent belongs to one
// user and trades only that user's accounts. The work is in @tome/agents.
import { ideaPoolAllowed } from "@tome/settle";
import http from "node:http";
import { z } from "zod";
import {
  listAgents, getAgent, createAgent, updateAgent, startAgent, stopAgent, deleteAgent, tickNow, agentDefaults,
  type Notify, type TickDeps,
} from "@tome/agents";
import { hlStatus } from "./hl.ts";
import { solStatus } from "./sol.ts";
import { recordUsage, usageToday } from "./ops.ts";

type Json = (res: http.ServerResponse, code: number, body: unknown) => void;

/** What the agent service needs from the API: is the venue ready for live trading, and the model spend ledger. */
export function agentDeps(): TickDeps {
  return {
    ready: async (userId, venue) => {
      if (venue === "solana") { const s: any = await solStatus(userId); return { ready: Boolean(s.ready), why: s.why }; }
      const s = await hlStatus(userId);
      return { ready: Boolean(s.ready), why: s.ready ? undefined : ((s as any).why ?? "Add a Hyperliquid key to your device vault and switch it on first.") };
    },
    recordUsage: (userId, model, purpose, usage) => recordUsage(userId, model, purpose, usage),
    usageToday,
    ideaPool: ideaPoolAllowed,
  };
}

export function agentRoutes(json: Json, body: (req: http.IncomingMessage) => Promise<any>, notify: Notify) {
  type H = (req: http.IncomingMessage, res: http.ServerResponse, c: { userId: string }, m: RegExpMatchArray) => Promise<void>;
  const deps = agentDeps();
  // refusals from the service are plain sentences for the owner: 400, not 500
  const guard = (h: H): H => async (req, res, c, m) => {
    try { await h(req, res, c, m); }
    catch (e) {
      if (e instanceof z.ZodError) return json(res, 400, { error: e.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ") });
      json(res, (e as Error).message === "no such agent" ? 404 : 400, { error: (e as Error).message });
    }
  };
  const ID = "([0-9a-f-]{36})";
  const r: [string, RegExp, H][] = [
    ["GET", /^\/api\/agents$/, guard(async (_q, res, c) => { json(res, 200, { agents: await listAgents(c.userId), defaults: await agentDefaults() }); })],
    ["POST", /^\/api\/agents$/, guard(async (req, res, c) => { json(res, 200, { id: (await createAgent(c.userId, await body(req))).id }); })],
    ["GET", new RegExp(`^/api/agents/${ID}$`), guard(async (req, res, c, m) => {
      const url = new URL(req.url ?? "/", "http://x");
      const a = await getAgent(c.userId, m[1]!, { ticks: Number(url.searchParams.get("ticks") ?? 30) });
      if (!a) return json(res, 404, { error: "no such agent" });
      json(res, 200, a);
    })],
    ["POST", new RegExp(`^/api/agents/${ID}$`), guard(async (req, res, c, m) => { json(res, 200, { id: (await updateAgent(c.userId, m[1]!, await body(req))).id }); })],
    ["POST", new RegExp(`^/api/agents/${ID}/start$`), guard(async (_q, res, c, m) => { json(res, 200, { status: (await startAgent(c.userId, m[1]!, deps)).status }); })],
    ["POST", new RegExp(`^/api/agents/${ID}/stop$`), guard(async (req, res, c, m) => {
      const b = z.object({ close: z.boolean().optional() }).parse(await body(req));
      const out = await stopAgent(c.userId, m[1]!, { close: b.close ?? false, reason: "stopped by you", notify });
      json(res, 200, { status: out.agent.status, closed: out.closed });
    })],
    ["POST", new RegExp(`^/api/agents/${ID}/tick$`), guard(async (_q, res, c, m) => { json(res, 200, await tickNow(c.userId, m[1]!, notify, deps)); })],
    ["POST", new RegExp(`^/api/agents/${ID}/delete$`), guard(async (_q, res, c, m) => { json(res, 200, await deleteAgent(c.userId, m[1]!)); })],
  ];
  return r;
}
