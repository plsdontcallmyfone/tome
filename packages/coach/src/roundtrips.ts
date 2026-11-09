// Fills -> round trips. A trip runs from a flat position to flat again on one coin; adds, partial
// closes and flips are handled. Average cost on adds; pnl on closes is (exit - avg) x qty x direction.
import type { Fill, Trip } from "./types.ts";

const EPS = 1e-9;
const sign = (x: number) => (x > EPS ? 1 : x < -EPS ? -1 : 0);
const round8 = (x: number) => Math.round(x * 1e8) / 1e8;

interface State { pos: number; trip: Trip | null; exitNotional: number; closedQty: number }

function newTrip(f: Fill, side: "long" | "short", qty: number, partial: boolean): Trip {
  return {
    key: `${f.coin}:${f.tid}`, coin: f.coin, side, openedAt: f.time, closedAt: null, entryPx: f.px, exitPx: null,
    size: qty, maxSize: qty, openNotional: f.px * qty, pnl: 0, hlClosedPnl: 0, fees: 0, adds: 0, addsLosing: 0,
    addEvents: [], partial, tids: [],
  };
}

/** Rebuild round trips from fills (any order). Trips still open have closedAt null. */
export function roundtrips(fills: Fill[]): Trip[] {
  const sorted = [...fills].sort((a, b) => a.time - b.time || a.tid - b.tid);
  const states = new Map<string, State>();
  const out: Trip[] = [];

  const close = (st: State, f: Fill) => {
    const t = st.trip!;
    t.closedAt = f.time;
    t.size = 0;
    t.exitPx = st.closedQty > 0 ? st.exitNotional / st.closedQty : null;
    t.pnl = round8(t.pnl);
    st.trip = null;
    st.exitNotional = 0;
    st.closedQty = 0;
  };

  for (const f of sorted) {
    let st = states.get(f.coin);
    if (!st) {
      // first fill tome has on this coin: trust the venue's starting position
      st = { pos: f.startPosition, trip: null, exitNotional: 0, closedQty: 0 };
      states.set(f.coin, st);
      if (sign(st.pos) !== 0) {
        // a position opened before our window: entry unknown until a close tells us (see below)
        const t = newTrip(f, st.pos > 0 ? "long" : "short", Math.abs(st.pos), true);
        t.entryPx = NaN;
        t.openNotional = NaN;
        st.trip = t;
        out.push(t);
      }
    } else if (Math.abs(st.pos - f.startPosition) > Math.max(EPS, Math.abs(f.startPosition) * 1e-6)) {
      // fills missing between ours and the venue's view: end the current trip as partial and resync
      if (st.trip) { st.trip.partial = true; close(st, f); }
      st.pos = f.startPosition;
      if (sign(st.pos) !== 0) {
        const t = newTrip(f, st.pos > 0 ? "long" : "short", Math.abs(st.pos), true);
        t.key = `${f.coin}:${f.tid}:resync`;
        t.entryPx = NaN;
        t.openNotional = NaN;
        st.trip = t;
        out.push(t);
      }
    }

    const d = f.side === "B" ? f.sz : -f.sz;
    const pos0 = st.pos;
    const pos1 = round8(pos0 + d);

    if (sign(pos0) === 0) {
      const t = newTrip(f, d > 0 ? "long" : "short", Math.abs(d), false);
      t.tids.push(f.tid);
      t.fees += f.fee;
      t.hlClosedPnl += f.closedPnl;
      st.trip = t;
      out.push(t);
    } else if (sign(d) === sign(pos0)) {
      const t = st.trip!;
      if (Number.isNaN(t.entryPx)) t.entryPx = f.px; // partial trip: best we know
      const losing = pos0 > 0 ? f.px < t.entryPx : f.px > t.entryPx;
      t.entryPx = (t.entryPx * Math.abs(pos0) + f.px * Math.abs(d)) / Math.abs(pos1);
      t.adds++;
      if (losing) t.addsLosing++;
      t.addEvents.push({ time: f.time, px: f.px, sz: Math.abs(d), tid: f.tid, losing });
      t.size = Math.abs(pos1);
      t.maxSize = Math.max(t.maxSize, t.size);
      t.tids.push(f.tid);
      t.fees += f.fee;
      t.hlClosedPnl += f.closedPnl;
    } else {
      const t = st.trip!;
      const closeQty = Math.min(Math.abs(d), Math.abs(pos0));
      const dirn = pos0 > 0 ? 1 : -1;
      if (Number.isNaN(t.entryPx)) {
        // partial trip: recover the average entry from the venue's own pnl on this close
        t.entryPx = f.closedPnl !== 0 || closeQty === 0 ? f.px - f.closedPnl / (closeQty * dirn) : f.px;
        t.openNotional = t.entryPx * Math.abs(pos0);
      }
      t.pnl += (f.px - t.entryPx) * closeQty * dirn;
      st.exitNotional += f.px * closeQty;
      st.closedQty += closeQty;
      t.tids.push(f.tid);
      const flipQty = Math.abs(d) - closeQty;
      // the venue books the whole fill's pnl on the close; fees are split by quantity on a flip
      t.hlClosedPnl += f.closedPnl;
      t.fees += f.fee * (closeQty / Math.abs(d));
      t.size = Math.abs(pos1);
      if (sign(pos1) === 0 || flipQty > EPS) close(st, f);
      if (flipQty > EPS) {
        const n = newTrip(f, d > 0 ? "long" : "short", flipQty, false);
        n.key = `${f.coin}:${f.tid}:flip`;
        n.tids.push(f.tid);
        n.fees += f.fee * (flipQty / Math.abs(d));
        st.trip = n;
        out.push(n);
      }
    }
    st.pos = pos1;
  }
  for (const t of out) { t.pnl = round8(t.pnl); t.hlClosedPnl = round8(t.hlClosedPnl); t.fees = round8(t.fees); }
  return out;
}

export const isClosed = (t: Trip) => t.closedAt !== null;
export const holdMinutes = (t: Trip, now: number) => ((t.closedAt ?? now) - t.openedAt) / 60_000;
