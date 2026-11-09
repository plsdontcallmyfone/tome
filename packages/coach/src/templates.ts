// The live lines the coach says. Every number comes from the flag's evidence; nothing is estimated.
import type { Flag } from "./types.ts";
import type { Check } from "./check.ts";

const n = (x: unknown) => (typeof x === "number" ? (Math.abs(x) >= 1000 ? x.toLocaleString("en-US", { maximumFractionDigits: 0 }) : String(x)) : String(x));
const usd = (x: unknown) => `$${n(typeof x === "number" ? Math.abs(x) : x)}`;
const whose = (f: { rule: string | null }) => (f.rule ? "your rule" : "tome's default");

export function line(f: Flag): string {
  const e = f.evidence;
  const c = f.coin ?? "";
  switch (f.kind) {
    case "overleveraged":
      return `${c} is at ${n(e.leverage)}x (${n(e.effective)}x of your equity); ${whose(f)} is ${n(e.limit)}x.`;
    case "no_stop":
      return `${c} has been open ${n(e.minutesOpen)} minutes with no stop on the venue (${whose(f)}: within ${n(e.graceMin)}).`;
    case "risk_per_trade":
      return e.hasStop
        ? `If the ${c} stop at ${n(e.stopPx)} hits you lose ${usd(e.riskUsd)}, ${n(e.riskPct)}% of equity; ${whose(f)} is ${n(e.limitPct)}%.`
        : `${c} has no stop, so all ${usd(e.riskUsd)} is at risk, ${n(e.riskPct)}% of equity; ${whose(f)} is ${n(e.limitPct)}%.`;
    case "stop_moved":
      return `You moved the ${c} stop from ${n(e.fromPx)} to ${n(e.toPx)}, ${n(e.widenPct)}% further away, while down ${usd(e.unrealizedUsd)}.`;
    case "revenge":
      return `${n(e.minutesAfterLoss)} minutes after a ${usd(e.lossUsd)} loss you opened ${c} at ${usd(e.sizeUsd)}, ${n(e.mult)}x your usual size.`;
    case "tilt":
      return e.reason === "daily_loss"
        ? `You are down ${usd(e.lossTodayUsd)} today, past your ${usd(e.limitUsd)} daily limit, and opened ${c}.`
        : `That is a new trade ${n(e.minutesSinceLastLoss)} minutes after ${n(e.lossesInARow)} losses in a row (${whose(f)}: pause ${n(e.coolOffMin)} minutes after ${n(e.coolOffLosses)}).`;
    case "overtrading":
      return `${n(e.trades)} trades on ${e.day}; ${whose(f)} is ${n(e.limit)}${e.baselinePerDay !== undefined ? `, and your usual is ${n(e.baselinePerDay)} a day` : ""}.`;
    case "cutting_winners":
      return e.reason === "disposition"
        ? `Over ${n(e.trips)} recent trades you held losers ${n(e.avgHoldLosersH)}h on average and winners ${n(e.avgHoldWinnersH)}h, ${n(e.ratio)}x longer.`
        : `You closed ${c} at ${n(e.exitPx)}, ${n(e.shareOfMoveTakenPct)}% of the way to your own target ${n(e.targetPx)} (${e.plan}).`;
    case "holding_losers":
      return e.reason === "max_hold"
        ? `${c} has been losing for ${n(e.hoursOpen)}h; your rule is to close after ${n(e.limitH)}h.`
        : `${c} is at ${n(e.markPx)}, past your own invalidation ${n(e.invalidationPx)} (${e.plan}), and still open.`;
    case "averaging_down":
      return Number(e.losingAdds) > 1
        ? `You added to a losing ${c} ${e.side} ${n(e.losingAdds)} times, first ${n(e.addSize)} at ${n(e.addPx)}.`
        : `You added ${n(e.addSize)} ${c} at ${n(e.addPx)} to a ${e.side} that was losing.`;
    case "against_plan":
      return e.reason === "off_list"
        ? `${c} is not on your list of markets (${e.allowed}).`
        : `You are ${e.side} ${c}, but your ${e.source} "${e.plan}" says ${e.planDirection}.`;
    case "event_risk":
      return `You ${e.action} ${c} ${n(e.minutesBefore)} minutes before ${e.event} (${whose(f)}: nothing new within ${n(e.windowMin)}).`;
    case "concentration":
      return e.reason === "group"
        ? `${e.coins} ${e.side} together are ${n(e.pctOfEquity)}% of equity; ${whose(f)} is ${n(e.limitPct)}%.`
        : `${c} alone is ${n(e.pctOfEquity)}% of equity; ${whose(f)} is ${n(e.limitPct)}%.`;
    case "chasing":
      return `${c} moved ${n(e.movePct)}% in the ${n(e.lookbackMin)} minutes before you entered, more than its ${n(e.dailyVolPct)}% daily volatility.`;
    case "funding_bleed":
      return `${c} pays ${n(e.dailyPct)}% a day in funding, about ${usd(e.costPerDayUsd)} a day, ${n(e.hoursHeld)}h in.`;
  }
}

export function checkLine(c: Check): string {
  const e = c.evidence;
  const w = c.yours ? "your rule" : "tome's default";
  if (c.ok) return passLine(c, w);
  switch (c.rule) {
    case "maxLeverage": return `${n(e.leverage)}x is above ${w} of ${n(e.limit)}x.`;
    case "maxRiskPctAtStop": return e.hasStop ? `Risk at your stop is ${n(e.riskPct)}% of equity (${usd(e.riskUsd)}); ${w} is ${n(e.limitPct)}%.` : `No stop, so ${usd(e.riskUsd)} is at risk, ${n(e.riskPct)}% of equity; ${w} is ${n(e.limitPct)}%.`;
    case "maxPositionPctEquity": return `This makes the position ${n(e.pctOfEquity)}% of equity; ${w} is ${n(e.limitPct)}%.`;
    case "stopRequired": return "No stop set on this order.";
    case "allowedMarkets": return `${e.coin} is not on your list (${e.allowed}).`;
    case "eventBlackoutMin": return `${e.event} is in ${n(e.minutesBefore)} minutes (${w}: nothing new within ${n(e.windowMin)}).`;
    case "dailyLossLimitUsd": return `You are down ${usd(e.lossTodayUsd)} today; your daily limit is ${usd(e.limitUsd)}.`;
    case "maxTradesPerDay": return `This would be trade ${n(Number(e.tradesToday) + 1)} today; ${w} is ${n(e.limit)}.`;
    case "coolOff": return `${n(e.lossesInARow)} losses in a row, the last ${n(e.minutesSinceLastLoss)} minutes ago (${w}: pause ${n(e.coolOffMin)} minutes).`;
    default: return c.rule;
  }
}

/** The line for a check that passed: what was checked, never the failure wording. */
function passLine(c: Check, w: string): string {
  const e = c.evidence;
  switch (c.rule) {
    case "maxLeverage": return `${n(e.leverage)}x is within ${w} of ${n(e.limit)}x.`;
    case "maxRiskPctAtStop": return `Risk at the stop is ${n(e.riskPct)}% of equity; ${w} is ${n(e.limitPct)}%.`;
    case "maxPositionPctEquity": return `The position would be ${n(e.pctOfEquity)}% of equity; ${w} is ${n(e.limitPct)}%.`;
    case "stopRequired": return "A stop is set.";
    case "allowedMarkets": return `${e.coin} is on your list.`;
    case "eventBlackoutMin": return `No FOMC or CPI in the next ${n(e.windowMin)} minutes.`;
    case "dailyLossLimitUsd": return `Down ${usd(e.lossTodayUsd)} today; your daily limit is ${usd(e.limitUsd)}.`;
    case "maxTradesPerDay": return `This would be trade ${n(Number(e.tradesToday) + 1)} today; ${w} is ${n(e.limit)}.`;
    case "coolOff": return Number(e.lossesInARow) > 0 ? `${n(e.lossesInARow)} losses in a row; ${w} pauses after ${n(e.coolOffLosses)}.` : "No losing streak right now.";
    default: return c.rule;
  }
}
