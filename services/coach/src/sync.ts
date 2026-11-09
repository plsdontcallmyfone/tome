// One sync of a linked venue account: pull fills, orders, open orders and the account from Hyperliquid
// (read-only; mainnet reads are fine, nothing is placed), rebuild round trips, run the detectors, store
// new flags, and tell the user about the ones that just happened.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { q, one, config } from "@tome/db";
import { InfoClient, type Network } from "@tome/hl";
import { market } from "@tome/signals";
import {
  roundtrips, detect, line, fillFromHl, orderFromHl, accountFromHl, Rules, CONFIG_KEYS,
  type CoachConfig, type Fill, type Order, type Plan, type CalEvent, type Trip, type Flag,
} from "@tome/coach";

export type Notify = (userId: string, event: Record<string, unknown>) => void;

export interface Linked { id: string; user_id: string; venue: string; network: Network; address: string; proven: boolean; synced_at: Date | null }

const DAY = 86_400_000;

export async function coachConfig(): Promise<CoachConfig> {
  const rows = await q<{ key: string; value: unknown }>("select key, value from config where key like 'coach.%'");
  const byKey = new Map(rows.map((r) => [r.key.slice("coach.".length), r.value]));
  const out: Record<string, unknown> = {};
  for (const [field, key] of Object.entries(CONFIG_KEYS)) {
    if (!byKey.has(key)) throw new Error(`config key "coach.${key}" is not set (run migration 0006)`);
    out[field] = byKey.get(key);
  }
  return out as unknown as CoachConfig;
}

export async function rulesFor(userId: string): Promise<Rules> {
  const r = await one<{ rules: unknown }>("select rules from user_rules where user_id = $1", [userId]);
  const p = Rules.safeParse(r?.rules ?? {});
  return p.success ? p.data : {};
}

const CAL = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../data/catalysts");
let calCache: CalEvent[] | null = null;
/** Scheduled FOMC and CPI times from data/catalysts (official schedules, sources in the files). */
export function calendarEvents(): CalEvent[] {
  if (calCache) return calCache;
  const names: Record<string, string> = { fomc_decision: "the FOMC decision", us_cpi: "the US CPI print" };
  calCache = fs.readdirSync(CAL).filter((f) => f.endsWith(".json")).flatMap((f) => {
    const c = JSON.parse(fs.readFileSync(path.join(CAL, f), "utf8")) as { event: string; releases: { at: string }[] };
    return c.releases.map((r) => ({ at: Date.parse(r.at), name: names[c.event] ?? c.event }));
  });
  return calCache;
}

/** The user's own stated directions: their saved ideas and their strategies, per Hyperliquid coin. */
export async function plansFor(userId: string): Promise<Plan[]> {
  const ideas = await q<{ id: string; title: string | null; body: any; created_at: Date }>(
    "select id, title, body, created_at from ideas where author_id = $1 and status in ('scoring','scored') and merged_into is null and created_at > now() - interval '90 days'", [userId]);
  const plans: Plan[] = [];
  for (const i of ideas) {
    if (i.body.direction !== "long" && i.body.direction !== "short") continue;
    for (const ins of i.body.instruments ?? []) {
      if (ins.venue !== "hyperliquid" && ins.venue !== "any") continue;
      plans.push({ id: i.id, source: "idea", title: i.title ?? undefined, coin: ins.symbol, direction: i.body.direction, createdAt: new Date(i.created_at).getTime(),
        invalidationPx: i.body.invalidationPrice, targetPx: i.body.targetPrice });
    }
  }
  const strats = await q<{ id: string; draft: any; created_at: Date }>("select id, draft, created_at from strategies where user_id = $1 and status = 'running'", [userId]);
  for (const s of strats) {
    for (const a of s.draft.actions ?? []) {
      if (a.venue === "hyperliquid" && a.kind === "open" && (a.side === "long" || a.side === "short")) {
        plans.push({ id: s.id, source: "strategy", title: s.draft.name ?? undefined, coin: a.market, direction: a.side, createdAt: new Date(s.created_at).getTime() });
      }
    }
  }
  return plans;
}

async function upsertFills(l: Linked, fills: any[]) {
  for (let i = 0; i < fills.length; i += 500) {
    const chunk = fills.slice(i, i + 500);
    const cols = ["venue", "network", "address", "tid", "oid", "coin", "side", "px", "sz", "time", "start_position", "dir", "closed_pnl", "fee", "hash", "crossed"];
    const params: unknown[] = [];
    const rows = chunk.map((f) => {
      const vals = [l.venue, l.network, l.address, f.tid, f.oid ?? null, f.coin, f.side, f.px, f.sz, new Date(f.time), f.startPosition, f.dir, f.closedPnl, f.fee, f.hash ?? null, f.crossed ?? null];
      const ph = vals.map((v) => { params.push(v); return `$${params.length}`; });
      return `(${ph.join(",")})`;
    });
    await q(`insert into venue_fills (${cols.join(",")}) values ${rows.join(",")} on conflict do nothing`, params);
  }
}

async function upsertOrders(l: Linked, all: { order: any; status: string; statusTimestamp: number }[]) {
  // an edited order keeps its oid and appears once per status; keep the latest
  const latest = new Map<number, (typeof all)[number]>();
  for (const h of all) { const p = latest.get(h.order.oid); if (!p || h.statusTimestamp >= p.statusTimestamp) latest.set(h.order.oid, h); }
  const hist = [...latest.values()];
  for (let i = 0; i < hist.length; i += 400) {
    const chunk = hist.slice(i, i + 400);
    const params: unknown[] = [];
    const rows = chunk.map(({ order: o, status, statusTimestamp }) => {
      const vals = [l.venue, l.network, l.address, o.oid, o.coin, o.side, o.orderType, o.isTrigger, o.triggerPx, o.limitPx, o.sz, o.origSz ?? o.sz, o.reduceOnly, o.isPositionTpsl, new Date(o.timestamp), status, new Date(statusTimestamp)];
      const ph = vals.map((v) => { params.push(v); return `$${params.length}`; });
      return `(${ph.join(",")})`;
    });
    await q(
      `insert into venue_orders (venue, network, address, oid, coin, side, order_type, is_trigger, trigger_px, limit_px, sz, orig_sz, reduce_only, is_tpsl, placed_at, status, status_at)
       values ${rows.join(",")}
       on conflict (venue, network, address, oid) do update set status = excluded.status, status_at = excluded.status_at`, params);
  }
}

const fillRow = (r: any): Fill => ({ coin: r.coin, px: +r.px, sz: +r.sz, side: r.side, time: new Date(r.time).getTime(), startPosition: +r.start_position, dir: r.dir, closedPnl: +r.closed_pnl, fee: +r.fee, tid: Number(r.tid), oid: r.oid === null ? undefined : Number(r.oid) });
const orderRow = (r: any): Order => ({ oid: Number(r.oid), coin: r.coin, side: r.side, orderType: r.order_type, isTrigger: r.is_trigger, triggerPx: +(r.trigger_px ?? 0), limitPx: +(r.limit_px ?? 0), sz: +(r.orig_sz ?? r.sz ?? 0), reduceOnly: r.reduce_only, isTpsl: r.is_tpsl, placedAt: new Date(r.placed_at).getTime(), status: r.status, statusAt: r.status_at ? new Date(r.status_at).getTime() : undefined });

export async function storedFills(l: Pick<Linked, "venue" | "network" | "address">): Promise<Fill[]> {
  return (await q("select * from venue_fills where venue = $1 and network = $2 and address = $3 order by time, tid", [l.venue, l.network, l.address])).map(fillRow);
}

async function saveTrips(l: Linked, trips: Trip[]) {
  await q("delete from round_trips where linked_id = $1", [l.id]);
  for (let i = 0; i < trips.length; i += 300) {
    const chunk = trips.slice(i, i + 300);
    const params: unknown[] = [];
    const rows = chunk.map((t) => {
      const vals = [l.id, t.key, l.user_id, t.coin, t.side, new Date(t.openedAt), t.closedAt === null ? null : new Date(t.closedAt), Number.isNaN(t.entryPx) ? 0 : t.entryPx, t.exitPx,
        t.maxSize, Number.isNaN(t.openNotional) ? 0 : t.openNotional, t.pnl, t.hlClosedPnl, t.fees, t.adds, t.addsLosing, t.partial, JSON.stringify({ addEvents: t.addEvents, size: t.size, tids: t.tids.length })];
      const ph = vals.map((v) => { params.push(v); return `$${params.length}`; });
      return `(${ph.join(",")})`;
    });
    await q(`insert into round_trips (linked_id, key, user_id, coin, side, opened_at, closed_at, entry_px, exit_px, max_size, open_notional, pnl, hl_closed_pnl, fees, adds, adds_losing, partial, data) values ${rows.join(",")}`, params);
  }
}

/** % move over `lookbackMin` before each recent trip's entry, and daily vol, from mainnet candles. */
async function marketContext(trips: Trip[], cfg: CoachConfig, now: number) {
  const recent = trips.filter((t) => !t.partial && t.openedAt > now - 2 * DAY);
  const coins = [...new Set([...recent.map((t) => t.coin), ...trips.filter((t) => t.closedAt === null).map((t) => t.coin)])];
  const dailyVolPct: Record<string, number> = {}, moveBeforeEntry: Record<string, number> = {}, fundingHourly: Record<string, number> = {};
  const perps = await market.perps().catch(() => new Map());
  for (const c of coins) {
    const p = perps.get(c);
    if (p) fundingHourly[c] = p.fundingHourly;
    try {
      const d = await market.candles(c, "1d", 31 * DAY);
      const r = d.slice(1).map((x, i) => Math.log(x.c / d[i]!.c));
      if (r.length >= 5) {
        const m = r.reduce((a, b) => a + b, 0) / r.length;
        dailyVolPct[c] = Math.sqrt(r.reduce((a, b) => a + (b - m) ** 2, 0) / (r.length - 1)) * 100;
      }
      const ts = recent.filter((t) => t.coin === c);
      if (ts.length) {
        const k = await market.candles(c, "5m", 2 * DAY + cfg.chasingLookbackMin * 60_000);
        for (const t of ts) {
          const from = t.openedAt - cfg.chasingLookbackMin * 60_000;
          const bar = [...k].reverse().find((b) => b.t <= from);
          if (bar && !Number.isNaN(t.entryPx)) moveBeforeEntry[t.key] = ((t.entryPx - bar.c) / bar.c) * 100;
        }
      }
    } catch { /* a coin without candles (or not on the data network) just skips the market-based detectors */ }
  }
  return { dailyVolPct, moveBeforeEntry, fundingHourly };
}

export interface SyncResult { fills: number; newFills: number; trips: number; flags: number; newFlags: Flag[] }

/** Sync one linked address. New flags whose behaviour happened since the previous sync are sent to `notify`. */
export async function syncLinked(linkedId: string, notify?: Notify, now = Date.now()): Promise<SyncResult> {
  const l = await one<Linked>("select * from linked_addresses where id = $1", [linkedId]);
  if (!l) throw new Error("no such linked address");
  const cfg = await coachConfig();
  const info = InfoClient.forNetwork(l.network);
  try {
    const last = await one<{ t: Date | null }>("select max(time) as t from venue_fills where venue = $1 and network = $2 and address = $3", [l.venue, l.network, l.address]);
    const backfill = Number(await config("coach.backfill_days")) * DAY;
    const since = last?.t ? new Date(last.t).getTime() : now - backfill;
    const fresh = await info.allFillsSince(l.address, since, now);
    const before = Number((await one<{ n: string }>("select count(*) as n from venue_fills where venue = $1 and network = $2 and address = $3", [l.venue, l.network, l.address]))!.n);
    await upsertFills(l, fresh.map((f) => ({ ...fillFromHl(f), hash: f.hash, crossed: f.crossed })));
    const hist = await info.historicalOrders(l.address);
    await upsertOrders(l, hist);
    const [ch, openRaw, mids] = await Promise.all([info.clearinghouseState(l.address), info.frontendOpenOrders(l.address), info.allMids()]);
    const fills = await storedFills(l);
    const trips = roundtrips(fills);
    await saveTrips(l, trips);
    const openOrders = openRaw.map((o) => orderFromHl(o));
    const orders = (await q("select * from venue_orders where venue = $1 and network = $2 and address = $3 and placed_at > now() - interval '30 days'", [l.venue, l.network, l.address])).map(orderRow);
    const account = accountFromHl(ch, mids);
    const flags = detect({
      now, rules: await rulesFor(l.user_id), cfg, account, trips, openOrders, orders, plans: await plansFor(l.user_id), events: calendarEvents(),
      ...(await marketContext(trips, cfg, now)),
    });
    const prevSync = l.synced_at ? new Date(l.synced_at).getTime() : null;
    const newFlags: Flag[] = [];
    for (const f of flags) {
      const row = await one<{ id: string }>(
        `insert into coach_flags (user_id, linked_id, key, kind, severity, coin, trip_key, rule, evidence, line, at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) on conflict (user_id, key) do nothing returning id`,
        [l.user_id, l.id, f.key, f.kind, f.severity, f.coin ?? null, f.tripKey ?? null, f.rule, JSON.stringify(f.evidence), line(f), new Date(f.at)]);
      if (!row) continue;
      newFlags.push(f);
      // the first sync backfills history quietly; after that, only what just happened is said out loud
      if (notify && prevSync !== null && f.at >= prevSync - 60_000) notify(l.user_id, { type: "coach", flag: { id: row.id, kind: f.kind, severity: f.severity, coin: f.coin, line: line(f), evidence: f.evidence, at: f.at } });
    }
    const mid = (c: string) => mids[c];
    await q("update linked_addresses set snapshot = $2, synced_at = to_timestamp($3 / 1000.0), last_error = null where id = $1", [l.id, JSON.stringify({
      account, openOrders, mids: Object.fromEntries(account.positions.map((p) => [p.coin, mid(p.coin)])), at: now,
    }), now]);
    return { fills: fills.length, newFills: Math.max(0, fills.length - before), trips: trips.length, flags: flags.length, newFlags };
  } catch (e) {
    await q("update linked_addresses set last_error = $2 where id = $1", [l.id, (e as Error).message.slice(0, 500)]);
    throw e;
  }
}
