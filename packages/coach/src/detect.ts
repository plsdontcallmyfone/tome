// The coach's detectors. Pure: everything they need arrives in DetectCtx, every threshold comes from
// the user's rules or the config defaults, and every flag carries the numbers it was decided on.
import type { Account, CalEvent, Flag, FlagKind, Order, Plan, Position, Severity, Trip } from "./types.ts";
import { threshold, type CoachConfig, type Rules } from "./rules.ts";

export interface DetectCtx {
  now: number;
  rules: Rules;
  cfg: CoachConfig;
  account: Account | null;
  trips: Trip[];
  openOrders: Order[];          // live orders now (frontendOpenOrders)
  orders: Order[];              // order history (historicalOrders)
  plans: Plan[];
  events: CalEvent[];           // scheduled FOMC / CPI times
  dailyVolPct: Record<string, number>;
  /** % move of the coin over the chasing lookback before each trip's open, by trip key. */
  moveBeforeEntry: Record<string, number>;
  /** current hourly funding rate per coin (fraction, e.g. 0.0000125) */
  fundingHourly: Record<string, number>;
}

const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000;
const r2 = (x: number) => Math.round(x * 100) / 100;
const r4 = (x: number) => Math.round(x * 1e4) / 1e4;
const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10);

function sev(cfg: CoachConfig, actual: number, limit: number): Severity {
  return limit > 0 && actual >= limit * cfg.highSeverityMult ? "high" : "warn";
}

/** A protective stop for a position on `side`: a reduce-only (or TP/SL) trigger of a Stop type on the closing side. */
export function isStopFor(o: Order, side: "long" | "short"): boolean {
  return o.isTrigger && (o.reduceOnly || o.isTpsl) && /stop/i.test(o.orderType) && o.side === (side === "long" ? "A" : "B");
}

function openTripFor(trips: Trip[], coin: string): Trip | undefined {
  return trips.find((t) => t.coin === coin && t.closedAt === null);
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

type Push = (f: Omit<Flag, "severity"> & { severity?: Severity }) => void;

export function detect(ctx: DetectCtx): Flag[] {
  const out: Flag[] = [];
  const keys = new Set<string>();
  const push: Push = (f) => {
    if (keys.has(f.key)) return;
    keys.add(f.key);
    out.push({ severity: "warn", ...f } as Flag);
  };
  const { cfg, rules } = ctx;
  const trips = [...ctx.trips].sort((a, b) => a.openedAt - b.openedAt);
  const closed = trips.filter((t) => t.closedAt !== null && !t.partial);
  const positions = ctx.account?.positions ?? [];
  const equity = ctx.account?.equity ?? 0;
  const posFor = (coin: string) => positions.find((p) => p.coin === coin);

  // 1 overleveraged
  {
    const lim = threshold(rules, "maxLeverage", cfg.defaultMaxLeverage);
    for (const p of positions) {
      const eff = equity > 0 ? p.positionValue / equity : 0;
      const lev = Math.max(p.leverage, eff);
      if (lev > lim.value) {
        const t = openTripFor(trips, p.coin);
        push({ kind: "overleveraged", key: `overleveraged:${t?.key ?? p.coin}`, at: t?.openedAt ?? ctx.now, coin: p.coin, tripKey: t?.key, rule: lim.rule,
          severity: sev(cfg, lev, lim.value), evidence: { leverage: p.leverage, effective: r2(eff), limit: lim.value } });
      }
    }
  }

  // 2 no stop, 4 risk per trade
  {
    const grace = threshold(rules, "stopRequiredWithinMin", cfg.defaultStopGraceMin);
    const risk = threshold(rules, "maxRiskPctAtStop", cfg.defaultMaxRiskPct);
    for (const p of positions) {
      const t = openTripFor(trips, p.coin);
      const side = p.szi > 0 ? "long" : "short";
      const stops = ctx.openOrders.filter((o) => o.coin === p.coin && isStopFor(o, side));
      const ageMin = t ? (ctx.now - t.openedAt) / MIN : Infinity;
      if (stops.length === 0 && ageMin > grace.value) {
        push({ kind: "no_stop", key: `no_stop:${t?.key ?? p.coin}`, at: (t?.openedAt ?? ctx.now) + grace.value * MIN, coin: p.coin, tripKey: t?.key, rule: grace.rule,
          evidence: { minutesOpen: Math.round(ageMin === Infinity ? 0 : ageMin), graceMin: grace.value, positionUsd: r2(p.positionValue) } });
      }
      if (equity <= 0) continue;
      // the stop nearest to price is the one that would fire first
      const stop = stops.sort((a, b) => (side === "long" ? b.triggerPx - a.triggerPx : a.triggerPx - b.triggerPx))[0];
      const atRisk = stop ? Math.max(0, (side === "long" ? p.entryPx - stop.triggerPx : stop.triggerPx - p.entryPx)) * Math.abs(p.szi) : p.positionValue;
      const pct = (atRisk / equity) * 100;
      if (pct > risk.value) {
        push({ kind: "risk_per_trade", key: `risk:${t?.key ?? p.coin}:${stop?.oid ?? "none"}`, at: stop?.placedAt ?? t?.openedAt ?? ctx.now, coin: p.coin, tripKey: t?.key, rule: risk.rule,
          severity: sev(cfg, pct, risk.value), evidence: { riskPct: r2(pct), limitPct: risk.value, riskUsd: r2(atRisk), equityUsd: r2(equity), hasStop: Boolean(stop), ...(stop ? { stopPx: stop.triggerPx } : {}) } });
      }
    }
  }

  // 3 stop moved away while losing
  {
    const all = [...ctx.orders, ...ctx.openOrders];
    for (const p of positions) {
      const t = openTripFor(trips, p.coin);
      if (!t || p.unrealizedPnl >= 0) continue;
      const side = t.side;
      const stops = all.filter((o) => o.coin === p.coin && o.placedAt >= t.openedAt && isStopFor(o, side))
        .sort((a, b) => a.placedAt - b.placedAt);
      const byOid = new Map(stops.map((o) => [o.oid, o]));
      const seq = [...byOid.values()];
      for (let i = 1; i < seq.length; i++) {
        const a = seq[i - 1]!, b = seq[i]!;
        if (a.status === "filled" || a.status === "triggered") continue;
        const farther = side === "long" ? b.triggerPx < a.triggerPx : b.triggerPx > a.triggerPx;
        const widen = (Math.abs(b.triggerPx - a.triggerPx) / a.triggerPx) * 100;
        if (farther && widen >= cfg.stopWidenMinPct) {
          push({ kind: "stop_moved", key: `stop_moved:${b.oid}`, at: b.placedAt, coin: p.coin, tripKey: t.key, rule: null,
            evidence: { fromPx: a.triggerPx, toPx: b.triggerPx, widenPct: r2(widen), unrealizedUsd: r2(p.unrealizedPnl) } });
        }
      }
    }
  }

  // 5 revenge trade, 6 tilt (loss streak cool-off and daily loss limit)
  {
    const sizes: number[] = [];
    const coolN = threshold(rules, "coolOffAfterLosses", cfg.defaultCoolOffLosses);
    const coolMin = threshold(rules, "coolOffMinutes", cfg.defaultCoolOffMin);
    for (const t of trips) {
      if (t.partial || Number.isNaN(t.openNotional)) continue;
      const before = closed.filter((c) => c.closedAt! <= t.openedAt).sort((a, b) => b.closedAt! - a.closedAt!);
      const lastLoss = before.find((c) => c.pnl - c.fees < 0);
      if (lastLoss && sizes.length >= 3 && t.openedAt - lastLoss.closedAt! <= cfg.revengeWindowMin * MIN) {
        const med = median(sizes);
        if (med > 0 && t.openNotional >= cfg.revengeSizeMult * med) {
          push({ kind: "revenge", key: `revenge:${t.key}`, at: t.openedAt, coin: t.coin, tripKey: t.key, rule: null,
            evidence: { minutesAfterLoss: Math.round((t.openedAt - lastLoss.closedAt!) / MIN), lossUsd: r2(lastLoss.pnl - lastLoss.fees), sizeUsd: r2(t.openNotional), medianSizeUsd: r2(med), mult: r2(t.openNotional / med) } });
        }
      }
      let streak = 0;
      for (const c of before) { if (c.pnl - c.fees < 0) streak++; else break; }
      if (streak >= coolN.value && before[0] && t.openedAt - before[0].closedAt! < coolMin.value * MIN) {
        push({ kind: "tilt", key: `tilt:${t.key}`, at: t.openedAt, coin: t.coin, tripKey: t.key, rule: coolN.rule ?? coolMin.rule,
          evidence: { reason: "loss_streak", lossesInARow: streak, coolOffLosses: coolN.value, minutesSinceLastLoss: Math.round((t.openedAt - before[0].closedAt!) / MIN), coolOffMin: coolMin.value } });
      }
      if (rules.dailyLossLimitUsd !== undefined) {
        const d = dayOf(t.openedAt);
        const today = before.filter((c) => dayOf(c.closedAt!) === d).reduce((s, c) => s + c.pnl - c.fees, 0);
        if (today <= -rules.dailyLossLimitUsd) {
          push({ kind: "tilt", key: `daily_loss:${t.key}`, at: t.openedAt, coin: t.coin, tripKey: t.key, rule: "dailyLossLimitUsd",
            severity: sev(cfg, -today, rules.dailyLossLimitUsd), evidence: { reason: "daily_loss", lossTodayUsd: r2(-today), limitUsd: rules.dailyLossLimitUsd } });
        }
      }
      sizes.push(t.openNotional);
    }
  }

  // 7 overtrading
  {
    const lim = threshold(rules, "maxTradesPerDay", cfg.defaultMaxTradesPerDay);
    const perDay = new Map<string, number>();
    for (const t of trips) if (!t.partial) perDay.set(dayOf(t.openedAt), (perDay.get(dayOf(t.openedAt)) ?? 0) + 1);
    for (const [d, n] of perDay) {
      const start = Date.parse(`${d}T00:00:00Z`);
      const prior = [...perDay].filter(([dd]) => { const t = Date.parse(`${dd}T00:00:00Z`); return t < start && t >= start - 30 * DAY; });
      const baseline = prior.length >= cfg.overtradingMinDays ? prior.reduce((s, [, c]) => s + c, 0) / prior.length : null;
      const overRule = n > lim.value;
      const overBase = baseline !== null && n > cfg.overtradingBaselineMult * baseline;
      if (overRule || overBase) {
        push({ kind: "overtrading", key: `overtrading:${d}`, at: start, rule: overRule ? lim.rule : null,
          severity: overRule ? sev(cfg, n, lim.value) : "warn",
          evidence: { day: d, trades: n, limit: lim.value, ...(baseline !== null ? { baselinePerDay: r2(baseline) } : {}) } });
      }
    }
  }

  // 8 cutting winners: before your own target, and the hold-time gap between winners and losers
  {
    for (const t of closed) {
      if (t.pnl <= 0 || t.exitPx === null) continue;
      const plan = ctx.plans.find((p) => p.coin === t.coin && p.direction === t.side && p.targetPx !== undefined && (p.createdAt ?? 0) <= t.openedAt);
      if (!plan) continue;
      const before = t.side === "long" ? t.exitPx < plan.targetPx! : t.exitPx > plan.targetPx!;
      if (before) {
        const reached = Math.abs(t.exitPx - t.entryPx) / Math.abs(plan.targetPx! - t.entryPx);
        push({ kind: "cutting_winners", key: `cut_winner:${t.key}`, at: t.closedAt!, coin: t.coin, tripKey: t.key, rule: null,
          evidence: { reason: "before_target", exitPx: r4(t.exitPx), targetPx: plan.targetPx!, entryPx: r4(t.entryPx), shareOfMoveTakenPct: Math.round(reached * 100), plan: plan.title ?? plan.id } });
      }
    }
    const recent = closed.filter((t) => t.closedAt! >= ctx.now - 30 * DAY);
    const wins = recent.filter((t) => t.pnl - t.fees > 0), losses = recent.filter((t) => t.pnl - t.fees < 0);
    if (recent.length >= cfg.dispositionMinTrips && wins.length > 0 && losses.length > 0) {
      const hw = wins.reduce((s, t) => s + (t.closedAt! - t.openedAt), 0) / wins.length / HOUR;
      const hl = losses.reduce((s, t) => s + (t.closedAt! - t.openedAt), 0) / losses.length / HOUR;
      if (hw > 0 && hl >= cfg.dispositionRatio * hw) {
        const week = dayOf(ctx.now - ((new Date(ctx.now).getUTCDay() + 6) % 7) * DAY);
        push({ kind: "cutting_winners", key: `disposition:${week}`, at: ctx.now, rule: null,
          evidence: { reason: "disposition", avgHoldWinnersH: r2(hw), avgHoldLosersH: r2(hl), ratio: r2(hl / hw), trips: recent.length } });
      }
    }
  }

  // 9 holding losers past your own invalidation, or past your max hold
  for (const p of positions) {
    const t = openTripFor(trips, p.coin);
    const side = p.szi > 0 ? "long" : "short";
    for (const plan of ctx.plans) {
      if (plan.coin !== p.coin || plan.direction !== side || plan.invalidationPx === undefined) continue;
      const past = side === "long" ? p.markPx < plan.invalidationPx : p.markPx > plan.invalidationPx;
      if (past) push({ kind: "holding_losers", key: `holding_loser:${t?.key ?? p.coin}:${plan.id}`, at: ctx.now, coin: p.coin, tripKey: t?.key, rule: null,
        evidence: { reason: "past_invalidation", markPx: p.markPx, invalidationPx: plan.invalidationPx, unrealizedUsd: r2(p.unrealizedPnl), plan: plan.title ?? plan.id } });
    }
    if (rules.maxHoldHoursLosing !== undefined && t && p.unrealizedPnl < 0) {
      const h = (ctx.now - t.openedAt) / HOUR;
      if (h > rules.maxHoldHoursLosing) push({ kind: "holding_losers", key: `holding_long:${t.key}`, at: t.openedAt + rules.maxHoldHoursLosing * HOUR, coin: p.coin, tripKey: t.key, rule: "maxHoldHoursLosing",
        evidence: { reason: "max_hold", hoursOpen: r2(h), limitH: rules.maxHoldHoursLosing, unrealizedUsd: r2(p.unrealizedPnl) } });
    }
  }

  // 10 averaging down: one flag per trip, at the first add into a loss, with how many there were
  for (const t of trips) {
    const losing = t.addEvents.filter((a) => a.losing);
    const first = losing[0];
    if (!first) continue;
    push({ kind: "averaging_down", key: `avg_down:${t.key}`, at: first.time, coin: t.coin, tripKey: t.key, rule: null,
      evidence: { addPx: first.px, addSize: first.sz, side: t.side, losingAdds: losing.length } });
  }

  // 11 against your own plan, or outside your market list
  for (const t of trips) {
    if (t.closedAt !== null) continue;
    for (const plan of ctx.plans) {
      if (plan.coin === t.coin && plan.direction !== t.side && (plan.createdAt ?? 0) <= t.openedAt) {
        push({ kind: "against_plan", key: `against_plan:${t.key}:${plan.id}`, at: t.openedAt, coin: t.coin, tripKey: t.key, rule: null,
          evidence: { reason: "opposite", side: t.side, planDirection: plan.direction, plan: plan.title ?? plan.id, source: plan.source } });
      }
    }
    if (rules.allowedMarkets && !rules.allowedMarkets.includes(t.coin)) {
      push({ kind: "against_plan", key: `off_list:${t.key}`, at: t.openedAt, coin: t.coin, tripKey: t.key, rule: "allowedMarkets",
        evidence: { reason: "off_list", allowed: rules.allowedMarkets.join(", ") } });
    }
  }

  // 12 event risk: opening or adding shortly before a scheduled event
  {
    const win = threshold(rules, "eventBlackoutMin", cfg.defaultEventWindowMin);
    for (const t of trips) {
      if (t.partial) continue;
      const times = [{ time: t.openedAt, what: "opened" }, ...t.addEvents.map((a) => ({ time: a.time, what: "added" }))];
      for (const x of times) {
        const e = ctx.events.find((ev) => x.time <= ev.at && x.time >= ev.at - win.value * MIN);
        if (e) push({ kind: "event_risk", key: `event:${t.key}:${e.at}`, at: x.time, coin: t.coin, tripKey: t.key, rule: win.rule,
          evidence: { event: e.name, minutesBefore: Math.round((e.at - x.time) / MIN), windowMin: win.value, action: x.what } });
      }
    }
  }

  // 13 concentration: one market, or one direction across correlated coins
  if (equity > 0) {
    const lim = threshold(rules, "maxPositionPctEquity", cfg.defaultMaxPositionPct);
    for (const p of positions) {
      const pct = (p.positionValue / equity) * 100;
      const t = openTripFor(trips, p.coin);
      if (pct > lim.value) push({ kind: "concentration", key: `conc:${t?.key ?? p.coin}`, at: t?.openedAt ?? ctx.now, coin: p.coin, tripKey: t?.key, rule: lim.rule,
        severity: sev(cfg, pct, lim.value), evidence: { reason: "single", pctOfEquity: r2(pct), limitPct: lim.value, positionUsd: r2(p.positionValue) } });
    }
    for (const g of cfg.correlatedGroups) {
      for (const side of ["long", "short"] as const) {
        const ps = positions.filter((p) => g.includes(p.coin) && (p.szi > 0) === (side === "long"));
        if (ps.length < 2) continue;
        const pct = (ps.reduce((s, p) => s + p.positionValue, 0) / equity) * 100;
        if (pct > lim.value) push({ kind: "concentration", key: `conc_group:${g.join("+")}:${side}:${dayOf(ctx.now)}`, at: ctx.now, rule: lim.rule,
          severity: sev(cfg, pct, lim.value), evidence: { reason: "group", coins: ps.map((p) => p.coin).join(", "), side, pctOfEquity: r2(pct), limitPct: lim.value } });
      }
    }
  }

  // 14 chasing: entering after a move bigger than k x daily vol in the lookback
  for (const t of trips) {
    const mv = ctx.moveBeforeEntry[t.key], vol = ctx.dailyVolPct[t.coin];
    if (mv === undefined || vol === undefined || t.partial) continue;
    const withTrade = t.side === "long" ? mv > 0 : mv < 0;
    if (withTrade && Math.abs(mv) > cfg.chasingKVol * vol) {
      push({ kind: "chasing", key: `chasing:${t.key}`, at: t.openedAt, coin: t.coin, tripKey: t.key, rule: null,
        evidence: { movePct: r2(mv), lookbackMin: cfg.chasingLookbackMin, dailyVolPct: r2(vol), k: cfg.chasingKVol } });
    }
  }

  // 15 funding bleed
  for (const p of positions) {
    const rate = ctx.fundingHourly[p.coin];
    const t = openTripFor(trips, p.coin);
    if (rate === undefined || !t) continue;
    const pays = p.szi > 0 ? rate > 0 : rate < 0;
    const dailyPct = Math.abs(rate) * 24 * 100;
    const heldH = (ctx.now - t.openedAt) / HOUR;
    if (pays && dailyPct > cfg.fundingMaxDailyPct && heldH > cfg.fundingMinHours) {
      push({ kind: "funding_bleed", key: `funding:${t.key}`, at: ctx.now, coin: p.coin, tripKey: t.key, rule: null,
        evidence: { dailyPct: r4(dailyPct), limitDailyPct: cfg.fundingMaxDailyPct, hoursHeld: r2(heldH), costPerDayUsd: r2((dailyPct / 100) * p.positionValue) } });
    }
  }

  return out;
}

export const FLAG_KINDS: FlagKind[] = [
  "overleveraged", "no_stop", "stop_moved", "risk_per_trade", "revenge", "tilt", "overtrading", "cutting_winners",
  "holding_losers", "averaging_down", "against_plan", "event_risk", "concentration", "chasing", "funding_bleed",
];

export type { Position };
