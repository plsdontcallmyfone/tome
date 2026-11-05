// Hyperliquid market data for signals: mids, funding, open interest, mark, 24h volume and change.
// Read-only and public. Market data comes from MAINNET by default (the real market, used for triggers
// and practice fills) even while live orders go to testnet; set TOME_HL_DATA_NETWORK=testnet to change.
import { InfoClient, type Network } from "@tome/hl";

export interface PerpCtx {
  coin: string;
  mark: number;
  mid: number | null;
  oracle: number;
  fundingHourly: number; // fraction per hour, e.g. 0.0000125 = 0.00125%/h
  openInterestUsd: number;
  dayVolumeUsd: number;
  prevDayPx: number;
  change24hPct: number;
  maxLeverage: number;
  szDecimals: number;
}

export class HlMarket {
  private snap: { at: number; ctx: Map<string, PerpCtx> } | null = null;
  readonly info: InfoClient;
  constructor(readonly network: Network = (process.env.TOME_HL_DATA_NETWORK as Network) ?? "mainnet", readonly ttlMs = 5_000) {
    this.info = InfoClient.forNetwork(network);
  }

  async perps(): Promise<Map<string, PerpCtx>> {
    if (this.snap && Date.now() - this.snap.at < this.ttlMs) return this.snap.ctx;
    const [[meta, ctxs], mids] = await Promise.all([this.info.metaAndAssetCtxs(), this.info.allMids()]);
    const out = new Map<string, PerpCtx>();
    (meta.universe as any[]).forEach((u, i) => {
      const c = ctxs[i];
      if (!c || u.isDelisted) return;
      const mark = Number(c.markPx);
      const prev = Number(c.prevDayPx);
      out.set(u.name, {
        coin: u.name,
        mark,
        mid: mids[u.name] !== undefined ? Number(mids[u.name]) : null,
        oracle: Number(c.oraclePx),
        fundingHourly: Number(c.funding),
        openInterestUsd: Number(c.openInterest) * mark,
        dayVolumeUsd: Number(c.dayNtlVlm),
        prevDayPx: prev,
        change24hPct: prev > 0 ? ((mark - prev) / prev) * 100 : 0,
        maxLeverage: Number(u.maxLeverage),
        szDecimals: Number(u.szDecimals),
      });
    });
    this.snap = { at: Date.now(), ctx: out };
    return out;
  }

  async perp(coin: string): Promise<PerpCtx> {
    const p = (await this.perps()).get(coin.toUpperCase()) ?? (await this.perps()).get(coin);
    if (!p) throw new Error(`no Hyperliquid perp "${coin}" on ${this.network}`);
    return p;
  }

  /** Candle closes for indicators and change windows. interval e.g. "1m","15m","1h","4h","1d". */
  async candles(coin: string, interval: string, lookbackMs: number): Promise<{ t: number; o: number; h: number; l: number; c: number; v: number }[]> {
    const end = Date.now();
    const rows: any[] = await this.info.post({ type: "candleSnapshot", req: { coin, interval, startTime: end - lookbackMs, endTime: end } });
    return rows.map((r) => ({ t: r.t, o: +r.o, h: +r.h, l: +r.l, c: +r.c, v: +r.v }));
  }
}
