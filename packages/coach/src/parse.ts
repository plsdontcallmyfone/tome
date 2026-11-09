// Venue payloads -> coach data. Hyperliquid reports numbers as decimal strings.
import type { Account, Fill, Order } from "./types.ts";

export function fillFromHl(f: { coin: string; px: string; sz: string; side: "B" | "A"; time: number; startPosition: string; dir: string; closedPnl: string; fee: string; tid: number; oid?: number }): Fill {
  return { coin: f.coin, px: +f.px, sz: +f.sz, side: f.side, time: f.time, startPosition: +f.startPosition, dir: f.dir, closedPnl: +f.closedPnl, fee: +f.fee, tid: f.tid, oid: f.oid };
}

export function orderFromHl(o: { coin: string; side: "B" | "A"; limitPx: string; sz: string; origSz?: string; oid: number; timestamp: number; isTrigger: boolean; triggerPx: string; isPositionTpsl: boolean; reduceOnly: boolean; orderType: string }, status = "open", statusAt?: number): Order {
  return {
    oid: o.oid, coin: o.coin, side: o.side, orderType: o.orderType, isTrigger: o.isTrigger, triggerPx: +o.triggerPx, limitPx: +o.limitPx,
    sz: +(o.origSz ?? o.sz), reduceOnly: o.reduceOnly, isTpsl: o.isPositionTpsl, placedAt: o.timestamp, status, statusAt,
  };
}

/** clearinghouseState + mids -> Account. Mark is the mid when known, else positionValue / size. */
export function accountFromHl(ch: any, mids: Record<string, string | number> = {}): Account {
  const equity = +(ch?.marginSummary?.accountValue ?? 0);
  const positions = (ch?.assetPositions ?? []).map((ap: any) => {
    const p = ap.position;
    const szi = +p.szi;
    const pv = Math.abs(+p.positionValue);
    const mid = mids[p.coin];
    return { coin: p.coin, szi, leverage: +(p.leverage?.value ?? 0), entryPx: +p.entryPx, positionValue: pv, unrealizedPnl: +p.unrealizedPnl, markPx: mid !== undefined ? +mid : szi ? pv / Math.abs(szi) : 0 };
  }).filter((p: any) => p.szi !== 0);
  return { equity, positions };
}
