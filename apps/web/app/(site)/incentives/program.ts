// The incentives program as the API reports it (GET /api/incentives, public). Read on the server when the page
// is served; null when the API cannot be reached, and the page then says the state is not available.
import { runtimeConfig } from "@/lib/runtime";

export interface ProgramState {
  pool: { amount: number; currency: string | null } | null;
  weights: Record<string, number>;
  week: { start: string; end: string; contributors: number };
  capture: { enabled: boolean };
}

export async function programState(): Promise<ProgramState | null> {
  try {
    const r = await fetch(`${runtimeConfig().apiBase}/api/incentives`, { cache: "no-store", signal: AbortSignal.timeout(4000) });
    if (!r.ok) return null;
    const j = (await r.json()) as ProgramState;
    return j && j.week && j.weights ? j : null;
  } catch {
    return null;
  }
}

const hour = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" });

/** "Dec 21 to Dec 28" and "Starts Mon, 12:00 AM UTC" */
export function weekLabel(w: ProgramState["week"]): { range: string; starts: string } {
  const md = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const wd = new Date(w.start).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
  return { range: `${md(w.start)} to ${md(w.end)}`, starts: `Starts ${wd}s, ${hour(w.start)} UTC` };
}

export const KIND_NAMES: Record<string, string> = {
  activity: "Companion activity",
  idea: "Ideas",
  trade: "Trades",
  decision: "Decisions",
  feedback: "Feedback",
};

export interface LeaderRow { rank: number; username: string; x: string | null; points: number; payoutUsd: number; you?: true }
export interface Leaderboard {
  scope: "current" | "all";
  week: { start: string; end: string } | null;
  rows: LeaderRow[];
  people: number;
  totalPoints: number;
  paidUsd: number;
}

/** The public leaderboard (GET /api/incentives/leaderboard), or null when the API cannot be reached. */
export async function leaderboard(scope: "current" | "all"): Promise<Leaderboard | null> {
  try {
    const r = await fetch(`${runtimeConfig().apiBase}/api/incentives/leaderboard?week=${scope}`, { cache: "no-store", signal: AbortSignal.timeout(4000) });
    if (!r.ok) return null;
    const j = (await r.json()) as Leaderboard;
    return j && Array.isArray(j.rows) ? j : null;
  } catch {
    return null;
  }
}
