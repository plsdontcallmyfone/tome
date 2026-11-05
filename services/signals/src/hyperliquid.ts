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

  private dexes: { at: number; names: string[] } | null = null;

  /** "" is the main perp exchange; the rest are HIP-3 builder-deployed exchanges (stocks, commodities, forex). */
  async dexNames(): Promise<string[]> {
    if (this.dexes && Date.now() - this.dexes.at < 3600e3) return this.dexes.names;
    const d: any[] = await this.info.post({ type: "perpDexs" });
    this.dexes = { at: Date.now(), names: d.map((x) => (x ? String(x.name) : "")) };
    return this.dexes.names;
  }

  async perps(): Promise<Map<string, PerpCtx>> {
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
    const end = Date.now();
    const rows: any[] = await this.info.post({ type: "candleSnapshot", req: { coin, interval, startTime: end - lookbackMs, endTime: end } });
    return rows.map((r) => ({ t: r.t, o: +r.o, h: +r.h, l: +r.l, c: +r.c, v: +r.v }));
  }
}
