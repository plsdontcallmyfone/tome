// Hyperliquid market data for signals: mids, funding, open interest, mark, 24h volume and change.
// Read-only and public. Market data comes from MAINNET by default (the real market, used for triggers
// and practice fills) even while live orders go to testnet; set TOME_HL_DATA_NETWORK=testnet to change.
// Mids come from the websocket when startLive() was called and it is connected and fresh; everything
// else (and mids otherwise) comes from REST snapshots.
import { HlWs, InfoClient, type Network } from "@tome/hl";
import { cached } from "./cache.ts";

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
  /** how long one candle request is reused (set from signals.candles_ttl_secs by the readers) */
  candleTtlMs = 20_000;

  private dexes: { at: number; names: string[] } | null = null;
  private ws: HlWs | null = null;

  /** Start the live mids feed (one socket, every dex). Long-running services call this once; tests and scripts need not. */
  startLive(log?: (s: string) => void): HlWs {
    if (this.ws) return this.ws;
    const ws = (this.ws = HlWs.forNetwork(this.network, { log }));
    ws.start();
    ws.subscribeMids();
    void this.dexNames().then((names) => { for (const n of names) if (n) ws.subscribeMids(n); }).catch(() => {});
    return ws;
  }
  stopLive() { this.ws?.stop(); this.ws = null; }
  /** true when mids are coming from the websocket right now */
  get live() { return Boolean(this.ws?.mids()); }

  /**
   * A mid for right now without waiting on the network: the live feed when it is on and fresh, else the
   * last snapshot when it is younger than `maxAgeMs`, else null (the caller then does a fresh read).
   * The approve path of a trade request uses it, so an approved order never waits on a REST call.
   */
  midNow(coin: string, maxAgeMs = this.ttlMs): number | null {
    if (this.ws) {
      for (const dex of this.dexes?.names ?? [""]) {
        const v = Number(this.ws.mids(dex)?.[coin]);
        if (Number.isFinite(v) && v > 0) return v;
      }
    }
    if (this.snap && Date.now() - this.snap.at < maxAgeMs) {
      const c = this.snap.ctx.get(coin);
      if (c) return c.mid ?? c.mark;
    }
    return null;
  }

  /** "" is the main perp exchange; the rest are HIP-3 builder-deployed exchanges (stocks, commodities, forex). */
  async dexNames(): Promise<string[]> {
    if (this.dexes && Date.now() - this.dexes.at < 3600e3) return this.dexes.names;
    const d: any[] = await this.info.post({ type: "perpDexs" });
    this.dexes = { at: Date.now(), names: d.map((x) => (x ? String(x.name) : "")) };
    return this.dexes.names;
  }

  async perps(): Promise<Map<string, PerpCtx>> {
    const ctx = await this.snapshot();
    if (this.ws) {
      // fresher mids from the socket, when it has them; a stale or closed socket changes nothing
      for (const dex of this.dexes?.names ?? [""]) {
        const mids = this.ws.mids(dex);
        if (!mids) continue;
        for (const [coin, px] of Object.entries(mids)) {
          const c = ctx.get(coin);
          const v = Number(px);
          if (c && Number.isFinite(v)) c.mid = v;
        }
      }
    }
    return ctx;
  }

  private async snapshot(): Promise<Map<string, PerpCtx>> {
    if (this.snap && Date.now() - this.snap.at < this.ttlMs) return this.snap.ctx;
    const names = await this.dexNames().catch(() => [""]);
    const [mids, ...metas] = await Promise.all([
      this.info.allMids(),
      ...names.map((dex) => this.info.post({ type: "metaAndAssetCtxs", ...(dex ? { dex } : {}) }).catch(() => null)),
    ]);
    const out = new Map<string, PerpCtx>();
    for (const mc of metas) {
      if (!mc) continue;
      const [meta, ctxs] = mc as [any, any[]];
      (meta.universe as any[]).forEach((u, i) => this.add(out, u, ctxs[i], mids));
    }
    this.snap = { at: Date.now(), ctx: out };
    return out;
  }

  private add(out: Map<string, PerpCtx>, u: any, c: any, mids: Record<string, string>) {
      if (!c || u.isDelisted) return;
      const mark = Number(c.markPx);
      const prev = Number(c.prevDayPx);
      const mid = mids[u.name] !== undefined ? Number(mids[u.name]) : c.midPx ? Number(c.midPx) : null;
      out.set(u.name, {
        coin: u.name,
        mark,
        mid,
        oracle: Number(c.oraclePx),
        fundingHourly: Number(c.funding),
        openInterestUsd: Number(c.openInterest) * mark,
        dayVolumeUsd: Number(c.dayNtlVlm),
        prevDayPx: prev,
        change24hPct: prev > 0 ? ((mark - prev) / prev) * 100 : 0,
        maxLeverage: Number(u.maxLeverage),
        szDecimals: Number(u.szDecimals),
      });
  }

  /** Exact name first ("ETH", "xyz:NVDA"); a bare ticker like "NVDA" resolves to the most traded
   *  HIP-3 market of that ticker when the main exchange has none. */
  async perp(coin: string): Promise<PerpCtx> {
    const all = await this.perps();
    const hit = all.get(coin) ?? all.get(coin.toUpperCase()) ?? (coin.includes(":") ? all.get(coin.split(":")[0] + ":" + coin.split(":")[1]!.toUpperCase()) : undefined);
    if (hit) return hit;
    const t = coin.toUpperCase();
    const alts = [...all.values()].filter((c) => c.coin.split(":")[1] === t).sort((a, b) => b.dayVolumeUsd - a.dayVolumeUsd);
    if (alts[0]) return alts[0];
    throw new Error(`no Hyperliquid perp "${coin}" on ${this.network}`);
  }

  /** Candle closes for indicators and change windows. interval e.g. "1m","15m","1h","4h","1d". */
  async candles(coin: string, interval: string, lookbackMs: number): Promise<{ t: number; o: number; h: number; l: number; c: number; v: number }[]> {
    // many strategies ask for the same candles on the same tick: one request serves them for candleTtlMs
    return cached(`hl:${this.network}:candles:${coin}:${interval}:${lookbackMs}`, this.candleTtlMs, async () => {
      const end = Date.now();
      const rows: any[] = await this.info.post({ type: "candleSnapshot", req: { coin, interval, startTime: end - lookbackMs, endTime: end } });
      return rows.map((r) => ({ t: r.t, o: +r.o, h: +r.h, l: +r.l, c: +r.c, v: +r.v }));
    });
  }
}
