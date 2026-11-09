// A trader's profile from their closed round trips: what they win and lose, how long they hold each,
// and where (market, hour) it goes right or wrong. Every figure is computed from the trips given.
import type { Trip } from "./types.ts";

export interface Profile {
  trips: number;
  wins: number;
  winRate: number | null;
  avgWinUsd: number | null;
  avgLossUsd: number | null;
  payoff: number | null;            // avg win / avg loss
  netPnlUsd: number;
  feesUsd: number;
  avgHoldWinnersH: number | null;
  avgHoldLosersH: number | null;
  dispositionRatio: number | null;  // losers' hold / winners' hold
  avgOpenNotionalUsd: number | null;
  averagedDownShare: number | null; // share of trips with an add while losing
  byCoin: Record<string, { trips: number; netPnlUsd: number }>;
  byHourUtc: Record<string, { trips: number; netPnlUsd: number }>;
}

const r2 = (x: number) => Math.round(x * 100) / 100;
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export function profile(all: Trip[]): Profile {
  const trips = all.filter((t) => t.closedAt !== null && !t.partial);
  const net = (t: Trip) => t.pnl - t.fees;
  const wins = trips.filter((t) => net(t) > 0), losses = trips.filter((t) => net(t) < 0);
  const hold = (t: Trip) => (t.closedAt! - t.openedAt) / 3_600_000;
  const aw = avg(wins.map(net)), al = avg(losses.map((t) => -net(t)));
  const hw = avg(wins.map(hold)), hl = avg(losses.map(hold));
  const byCoin: Profile["byCoin"] = {}, byHourUtc: Profile["byHourUtc"] = {};
  for (const t of trips) {
    const c = (byCoin[t.coin] ??= { trips: 0, netPnlUsd: 0 });
    c.trips++; c.netPnlUsd = r2(c.netPnlUsd + net(t));
    const h = String(new Date(t.openedAt).getUTCHours());
    const b = (byHourUtc[h] ??= { trips: 0, netPnlUsd: 0 });
    b.trips++; b.netPnlUsd = r2(b.netPnlUsd + net(t));
  }
  return {
    trips: trips.length,
    wins: wins.length,
    winRate: trips.length ? r2(wins.length / trips.length) : null,
    avgWinUsd: aw === null ? null : r2(aw),
    avgLossUsd: al === null ? null : r2(al),
    payoff: aw !== null && al ? r2(aw / al) : null,
    netPnlUsd: r2(trips.reduce((s, t) => s + net(t), 0)),
    feesUsd: r2(trips.reduce((s, t) => s + t.fees, 0)),
    avgHoldWinnersH: hw === null ? null : r2(hw),
    avgHoldLosersH: hl === null ? null : r2(hl),
    dispositionRatio: hw && hl !== null ? r2(hl / hw) : null,
    avgOpenNotionalUsd: (() => { const a = avg(trips.map((t) => t.openNotional)); return a === null ? null : r2(a); })(),
    averagedDownShare: trips.length ? r2(trips.filter((t) => t.addsLosing > 0).length / trips.length) : null,
    byCoin,
    byHourUtc,
  };
}
