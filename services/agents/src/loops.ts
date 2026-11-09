// The agent loop: every few seconds, pick the running agents that are due and run one tick each.
// One tick at a time per process; an agent is claimed before it runs so it can never tick twice at once.
import { q, one } from "@tome/db";
import { tickAgent, type Notify, type TickDeps, type TickResult } from "./tick.ts";
import { agentOf, type AgentRow } from "./store.ts";

export async function dueAgents(): Promise<AgentRow[]> {
  return q<AgentRow>(
    `select * from agents where status = 'running' and deleted_at is null
        and (last_tick_at is null or last_tick_at + make_interval(secs => tick_secs) <= now())
      order by last_tick_at nulls first limit 20`,
  );
}

/** Tick every due agent once. Returns what happened, for tests and logs. */
export async function runDue(notify: Notify, deps: TickDeps = {}): Promise<TickResult[]> {
  const out: TickResult[] = [];
  for (const a of await dueAgents()) {
    // claim: only one runner gets an agent whose last_tick_at has not moved
    const claimed = await one("update agents set last_tick_at = now() where id = $1 and status = 'running' and last_tick_at is not distinct from $2 returning id", [a.id, a.last_tick_at]);
    if (!claimed) continue;
    out.push(await tickAgent(a, notify, deps));
  }
  return out;
}

/** The owner asks an agent to think now (it still honours the spend cap and the daily call budget). */
export async function tickNow(userId: string, id: string, notify: Notify, deps: TickDeps = {}): Promise<TickResult> {
  const a = await agentOf(userId, id);
  if (!a) throw new Error("no such agent");
  if (a.status !== "running") throw new Error("Start the agent first.");
  return tickAgent(a, notify, deps);
}

export function startAgentLoops(notify: Notify, deps: TickDeps = {}, log: (s: string) => void = (s) => console.log(`[agents] ${s}`), everyMs = 5000) {
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      for (const r of await runDue(notify, deps)) if (r.outcome !== "none" && r.outcome !== "skipped") log(`${r.outcome}: ${r.detail.slice(0, 160)}`);
    } catch (e) {
      log(`loop error: ${(e as Error).message}`);
    } finally {
      busy = false;
    }
  }, everyMs);
  return () => clearInterval(timer);
}
