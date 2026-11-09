// Plain data the coach works on. Numbers are parsed from the venue's decimal strings.

export interface Fill {
  coin: string;
  px: number;
  sz: number;
  side: "B" | "A";          // B buys, A sells
  time: number;             // ms
  startPosition: number;    // signed position before this fill, as the venue reports it
  dir: string;
  closedPnl: number;        // the venue's realised pnl on this fill (before fees)
  fee: number;
  tid: number;
  oid?: number;
}

export interface Order {
  oid: number;
  coin: string;
  side: "B" | "A";
  orderType: string;        // Limit, Market, Stop Market, Stop Limit, Take Profit Market, ...
  isTrigger: boolean;
  triggerPx: number;
  limitPx: number;
  sz: number;
  reduceOnly: boolean;
  isTpsl: boolean;
  placedAt: number;
  status: string;           // open, filled, canceled, triggered, rejected, ...
  statusAt?: number;
}

export interface AddEvent { time: number; px: number; sz: number; tid: number; losing: boolean }

export interface Trip {
  key: string;              // coin:first tid
  coin: string;
  side: "long" | "short";
  openedAt: number;
  closedAt: number | null;
  entryPx: number;          // average cost
  exitPx: number | null;    // average exit over closing fills
  size: number;             // current absolute size (0 when closed)
  maxSize: number;
  openNotional: number;     // entry px x size of the opening fill(s) at open
  pnl: number;              // computed from fills at average cost, before fees
  hlClosedPnl: number;      // sum of the venue's closedPnl over the same fills
  fees: number;
  adds: number;
  addsLosing: number;
  addEvents: AddEvent[];
  partial: boolean;         // position existed before the first fill tome has
  tids: number[];
}

export interface Position {
  coin: string;
  szi: number;              // signed size
  leverage: number;
  entryPx: number;
  positionValue: number;    // notional at mark
  unrealizedPnl: number;
  markPx: number;
}

export interface Account { equity: number; positions: Position[] }

/** Something the user said they would do: a saved idea or a strategy on a market. */
export interface Plan {
  id: string;
  source: "idea" | "strategy";
  title?: string;
  coin: string;
  direction: "long" | "short";
  createdAt?: number;
  invalidationPx?: number;
  targetPx?: number;
}

export interface CalEvent { at: number; name: string }

export type Severity = "info" | "warn" | "high";

export interface Flag {
  kind: FlagKind;
  severity: Severity;
  key: string;              // one flag per behaviour instance (dedupe)
  at: number;               // when the behaviour happened
  coin?: string;
  tripKey?: string;
  rule: string | null;      // the user's rule it checks, or null when a tome default was used
  evidence: Record<string, number | string | boolean>;
}

export type FlagKind =
  | "overleveraged" | "no_stop" | "stop_moved" | "risk_per_trade" | "revenge" | "tilt" | "overtrading"
  | "cutting_winners" | "holding_losers" | "averaging_down" | "against_plan" | "event_risk"
  | "concentration" | "chasing" | "funding_bleed";
