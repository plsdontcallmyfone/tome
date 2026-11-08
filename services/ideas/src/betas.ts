// Catalyst betas: how much each market actually moves after each kind of scheduled event, measured on
// Hyperliquid 4-hour candles around real FOMC and CPI dates (data/catalysts/*.json, with sources).
// Compared with the same window on ordinary days, so "moves more on CPI" is a measured statement.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { q } from "@tome/db";
import { manifest } from "@tome/model";
import { market } from "@tome/signals";

const DATA = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../data/catalysts");
const BAR = 4 * 3600e3;

export interface Calendar { event: string; catalystType: string; source: string; releases: { at: string }[] }
export function calendars(): Calendar[] {
  return fs.readdirSync(DATA).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(fs.readFileSync(path.join(DATA, f), "utf8")));
}

export interface Candle { t: number; c: number; o: number }

/** Absolute % moves over `bars` bars from the open of the bar containing each event, and on all other bars. */
export function eventMoves(candles: Candle[], events: number[], bars: number) {
  const idxOf = new Map(candles.map((k, i) => [k.t, i]));
  const ev: number[] = [];
  const evBars = new Set<number>();
  for (const at of events) {
    const i = idxOf.get(Math.floor(at / BAR) * BAR);
    if (i === undefined || i + bars - 1 >= candles.length) continue;
    const start = candles[i]!.o, end = candles[i + bars - 1]!.c;
    ev.push(Math.abs(end / start - 1) * 100);
    for (let j = i - bars; j < i + bars; j++) evBars.add(j);
  }
  const base: number[] = [];
  for (let i = 0; i + bars - 1 < candles.length; i++) {
    if (evBars.has(i)) continue;
    base.push(Math.abs(candles[i + bars - 1]!.c / candles[i]!.o - 1) * 100);
  }
  return { ev, base };
}

const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / Math.max(a.length, 1);
const sd = (a: number[]) => { const m = mean(a); return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / Math.max(a.length - 1, 1)); };

export const DEFAULT_MARKETS = ["BTC", "ETH", "SOL", "HYPE", "xyz:SP500", "xyz:XYZ100", "xyz:GOLD", "xyz:NVDA", "xyz:MU", "xyz:CL"];

export async function rebuildBetas(markets = DEFAULT_MARKETS, log: (s: string) => void = console.log) {
  const cfg = manifest().betas;
  const version = `betas-${new Date().toISOString().slice(0, 10)}`;
  const now = Date.now();
  let rows = 0;
  for (const coin of markets) {
    let candles: Candle[];
    try { candles = await market.candles(coin, "4h", 5000 * BAR); } catch (e) { log(`${coin}: ${(e as Error).message}`); continue; }
    for (const cal of calendars()) {
      const events = cal.releases.map((r) => Date.parse(r.at)).filter((t) => t < now);
      for (const h of cfg.horizonsH) {
        const { ev, base } = eventMoves(candles, events, Math.max(1, Math.round(h / 4)));
        if (ev.length === 0) continue;
        await q(
          `insert into catalyst_betas (catalyst_type, market, horizon_h, move_mean, move_sd, base_mean, n, version, sources, updated_at)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,now())
           on conflict (catalyst_type, market, horizon_h) do update set move_mean = $4, move_sd = $5, base_mean = $6, n = $7, version = $8, sources = $9, updated_at = now()`,
          [cal.catalystType, coin, h, mean(ev).toFixed(4), sd(ev).toFixed(4), mean(base).toFixed(4), ev.length, version, JSON.stringify([cal.source])],
        );
        rows++;
        log(`${cal.event.padEnd(14)} ${coin.padEnd(11)} ${String(h).padStart(2)}h  n=${String(ev.length).padStart(2)}  event ${mean(ev).toFixed(2)}%  ordinary ${mean(base).toFixed(2)}%`);
      }
    }
  }
  return { version, rows };
}

export interface Beta { market: string; moveMean: number; baseMean: number; n: number }
/** Measured betas for a catalyst type, nearest horizon. */
export async function betasFor(catalystType: string, coins: string[], horizonHours: number): Promise<Map<string, Beta>> {
  const hs = manifest().betas.horizonsH;
  const h = hs.reduce((a, b) => (Math.abs(b - horizonHours) < Math.abs(a - horizonHours) ? b : a), hs[0]!);
  const rows = await q<{ market: string; move_mean: string; base_mean: string; n: number }>(
    "select market, move_mean, base_mean, n from catalyst_betas where catalyst_type = $1 and horizon_h = $2 and market = any($3)", [catalystType, h, coins]);
  return new Map(rows.map((r) => [r.market, { market: r.market, moveMean: Number(r.move_mean), baseMean: Number(r.base_mean), n: r.n }]));
}
