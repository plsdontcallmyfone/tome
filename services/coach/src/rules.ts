// "Teach tome your rules": rules proposed in chat are shown as a card and saved only when the user
// confirms; rules can also be seeded once from limits the user already gave their strategies.
import { z } from "zod";
import { q, one } from "@tome/db";
import { Rules, mergeRules, RULE_LABELS, type RuleChange } from "@tome/coach";
import { coachConfig, rulesFor } from "./sync.ts";
import { setRules } from "./api.ts";

/** Input of the set_rules chat tool: the rules to set, or null to remove one. Unlisted rules stay as they are. */
export const SetRulesInput = z.object({
  rules: z.object({
    maxLeverage: z.number().positive().nullable().optional().describe("highest leverage"),
    maxRiskPctAtStop: z.number().positive().nullable().optional().describe("most of equity lost if the stop is hit, in %"),
    stopRequiredWithinMin: z.number().nonnegative().nullable().optional().describe("minutes after opening by which a stop must be set"),
    maxPositionPctEquity: z.number().positive().nullable().optional().describe("largest single position as % of equity"),
    dailyLossLimitUsd: z.number().positive().nullable().optional(),
    maxTradesPerDay: z.number().int().positive().nullable().optional(),
    coolOffAfterLosses: z.number().int().positive().nullable().optional().describe("losses in a row that start a pause"),
    coolOffMinutes: z.number().positive().nullable().optional(),
    allowedMarkets: z.array(z.string()).nullable().optional().describe("only trade these Hyperliquid coins"),
    eventBlackoutMin: z.number().nonnegative().nullable().optional().describe("no new positions this many minutes before FOMC or CPI"),
    minHoldMin: z.number().nonnegative().nullable().optional(),
    maxHoldHoursLosing: z.number().positive().nullable().optional(),
  }).describe("only the rules the user stated, with the numbers they gave; null removes a rule"),
  note: z.string().max(200).optional().describe("one short line on why, in the user's words"),
});
export type SetRulesInput = z.infer<typeof SetRulesInput>;

export interface RuleRow { rule: string; label: string; unit: string; from: unknown; to: unknown }
const rowOf = (c: RuleChange): RuleRow => ({ rule: c.rule, label: RULE_LABELS[c.rule].label, unit: RULE_LABELS[c.rule].unit, from: c.from, to: c.to });

/** Rule defaults tome uses when the user has not set that rule (admin-editable config). */
export async function ruleDefaults(): Promise<Record<string, number>> {
  const c = await coachConfig();
  return {
    maxLeverage: c.defaultMaxLeverage, maxRiskPctAtStop: c.defaultMaxRiskPct, stopRequiredWithinMin: c.defaultStopGraceMin,
    maxPositionPctEquity: c.defaultMaxPositionPct, maxTradesPerDay: c.defaultMaxTradesPerDay, coolOffAfterLosses: c.defaultCoolOffLosses,
    coolOffMinutes: c.defaultCoolOffMin, eventBlackoutMin: c.defaultEventWindowMin,
  };
}

/** set_rules chat tool: store a pending proposal and return what the confirm card shows. Saves nothing. */
export async function proposeRules(userId: string, input: unknown) {
  const p = SetRulesInput.parse(input);
  const current = await rulesFor(userId);
  const { merged, changes } = mergeRules(current, p.rules as Record<string, unknown>);
  if (changes.length === 0) return { proposalId: null, changes: [] as RuleRow[], current, proposed: merged, note: "These are already your rules; nothing would change." };
  const row = await one<{ id: string }>("insert into rule_proposals (user_id, rules, note) values ($1,$2,$3) returning id", [userId, JSON.stringify(p.rules), p.note ?? null]);
  return { proposalId: row!.id, changes: changes.map(rowOf), current, proposed: merged, note: "Not saved yet: the user confirms on the card." };
}

/** The user pressed Confirm on the card: merge the proposal onto the rules as they are now and save. */
export async function confirmRules(userId: string, proposalId: string) {
  const pr = await one<{ rules: Record<string, unknown>; status: string }>("select rules, status from rule_proposals where id = $1 and user_id = $2", [proposalId, userId]);
  if (!pr) throw new Error("no such proposal");
  if (pr.status !== "pending") throw new Error(`this proposal was already ${pr.status}`);
  const { merged, changes } = mergeRules(await rulesFor(userId), pr.rules);
  const claimed = await one("update rule_proposals set status = 'confirmed', decided_at = now() where id = $1 and status = 'pending' returning id", [proposalId]);
  if (!claimed) throw new Error("this proposal was already decided");
  const rules = await setRules(userId, merged, "user");
  return { rules, changes: changes.map(rowOf) };
}

export async function dismissRules(userId: string, proposalId: string) {
  await q("update rule_proposals set status = 'dismissed', decided_at = now() where id = $1 and user_id = $2 and status = 'pending'", [proposalId, userId]);
  return { ok: true };
}

export async function getProposal(userId: string, proposalId: string) {
  return one<{ id: string; rules: unknown; note: string | null; status: string; created_at: Date }>("select id, rules, note, status, created_at from rule_proposals where id = $1 and user_id = $2", [proposalId, userId]);
}

/**
 * Rules from what the user already told tome: the tightest limits across their strategies (highest
 * leverage, daily loss). Saved only when the user has no rules yet (source "seeded"); never overwrites.
 */
export async function seedRulesFromStrategies(userId: string): Promise<{ seeded: boolean; rules: Rules; from: number }> {
  const existing = await one<{ rules: unknown }>("select rules from user_rules where user_id = $1", [userId]);
  if (existing) return { seeded: false, rules: await rulesFor(userId), from: 0 };
  const strats = await q<{ limits: any }>("select draft->'limits' as limits from strategies where user_id = $1 and status in ('running','stopped','done')", [userId]);
  const lev = strats.map((s) => Number(s.limits?.maxLeverage)).filter((x) => Number.isFinite(x) && x > 0);
  const loss = strats.map((s) => Number(s.limits?.dailyLossUsd)).filter((x) => Number.isFinite(x) && x > 0);
  const rules: Rules = {};
  if (lev.length) rules.maxLeverage = Math.min(...lev);
  if (loss.length) rules.dailyLossLimitUsd = Math.min(...loss);
  if (Object.keys(rules).length === 0) return { seeded: false, rules: {}, from: strats.length };
  return { seeded: true, rules: await setRules(userId, rules, "seeded"), from: strats.length };
}
