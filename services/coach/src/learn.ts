// What tome learns from real trading (docs/COACH.md, Learning). Runs on a slow loop:
//   outcomes   every closed round trip is scored like a paper trade (excess return in risk units)
//   ratings    a Glicko track record per trader, from proven addresses only
//   profiles   each user's own stats and which flagged habits cost them
//   links      real trades that express a saved idea (they add rows to the idea scorer's refit)
//   habits     a shared model of what each habit costs, weighted by track record, behind a holdout gate
//   prints     fingerprints of closed trips for the devnet commit (teach-opted users)
// Shared models only ever use proven addresses of users who switched on "Teach tome with my trading".
import { q, one, db, config } from "@tome/db";
import { market } from "@tome/signals";
import { outcomeP, updateGlicko, MARKET, conservative, refitGateOn, type Rating, type LinearParamsOf, type RowOf } from "@tome/model";
import { issueReceipt, sourceRecordId } from "@tome/receipts";
import { profile, tripReturnPct, habitFeatures, trustWeight, matchTrips, tripFingerprint, flagCosts, FLAG_KINDS, type Trip, type FlagKind, type LinkIdea } from "@tome/coach";

const DAY = 86_400_000;
type Log = (s: string) => void;

export const tripFromRow = (r: any): Trip => ({
  key: r.key, coin: r.coin, side: r.side, openedAt: new Date(r.opened_at).getTime(), closedAt: r.closed_at ? new Date(r.closed_at).getTime() : null,
  entryPx: +r.entry_px, exitPx: r.exit_px === null ? null : +r.exit_px, size: +(r.data?.size ?? 0), maxSize: +r.max_size, openNotional: +r.open_notional,
  pnl: +r.pnl, hlClosedPnl: +r.hl_closed_pnl, fees: +r.fees, adds: r.adds, addsLosing: r.adds_losing, addEvents: r.data?.addEvents ?? [], partial: r.partial, tids: [],
});

/** The benchmark a market is measured against (as paper trades do): BTC for crypto, the S&P 500 perp for listed markets. */
export const benchFor = (coin: string): string | null => (coin.includes(":") ? (coin === "xyz:SP500" ? null : "xyz:SP500") : coin === "BTC" ? null : "BTC");

export interface TripScore { retPct: number; excessPct: number; p: number }
/** Score one closed trip. benchRetPct is the benchmark's own move over the same window (null when there is none). */
export function tripOutcome(t: Trip, dailyVolPct: number, benchRetPct: number | null): TripScore | null {
  if (t.closedAt === null || t.partial) return null;
  const ret = tripReturnPct(t);
  if (ret === null) return null;
  const excess = benchRetPct === null ? ret : ret - (t.side === "long" ? benchRetPct : -benchRetPct);
  const o = outcomeP({ excessPct: excess, dailyVolPct, horizonDays: (t.closedAt - t.openedAt) / DAY, confidence: 0.6, confidenceStated: false, hit: ret > 0 });
  return { retPct: ret, excessPct: excess, p: o.p };
}

/** One rating period: every newly closed trip is a game against the market. */
export function rateGames(cur: Rating, ps: number[]): Rating {
  if (ps.length === 0) return cur;
  return updateGlicko(cur, ps.map((p) => ({ ...MARKET, score: Math.min(1, Math.max(0, p / 100)) })));
}

class Candles {
  private hourly = new Map<string, { t: number; c: number }[] | null>();
  private vol = new Map<string, number | null>();
  constructor(private lookbackMs: number) {}
  async dailyVolPct(coin: string): Promise<number | null> {
    if (this.vol.has(coin)) return this.vol.get(coin)!;
    let v: number | null = null;
    try {
      const d = await market.candles(coin, "1d", 31 * DAY);
      const r = d.slice(1).map((x, i) => Math.log(x.c / d[i]!.c));
      if (r.length >= 5) { const m = r.reduce((a, b) => a + b, 0) / r.length; v = Math.sqrt(r.reduce((a, b) => a + (b - m) ** 2, 0) / (r.length - 1)) * 100; }
    } catch { /* no candles for this coin */ }
    this.vol.set(coin, v);
    return v;
  }
  private async bars(coin: string) {
    if (!this.hourly.has(coin)) {
      try { this.hourly.set(coin, await market.candles(coin, "1h", this.lookbackMs + 2 * DAY)); } catch { this.hourly.set(coin, null); }
    }
    return this.hourly.get(coin)!;
  }
  /** The coin's % move between two times, from hourly closes; null when the window is not covered. */
  async movePct(coin: string, from: number, to: number): Promise<number | null> {
    const k = await this.bars(coin);
    if (!k || k.length === 0 || from < k[0]!.t) return null;
    const at = (t: number) => { let lo = 0, hi = k.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (k[m]!.t <= t) lo = m; else hi = m - 1; } return k[lo]!.c; };
    const a = at(from), b = at(to);
    return a > 0 ? (b / a - 1) * 100 : null;
  }
}

/** Score closed trips that have no outcome yet. Returns how many were scored. */
export async function computeOutcomes(log: Log = () => {}): Promise<number> {
  const days = Number(await config("coach.outcome_lookback_days"));
  const rows = await q<any>(
    `select t.* from round_trips t left join trip_outcomes o on o.linked_id = t.linked_id and o.trip_key = t.key
      where t.closed_at is not null and not t.partial and o.trip_key is null and t.closed_at > now() - make_interval(days => $1::int)
      order by t.closed_at limit 20000`, [days]);
  if (rows.length === 0) return 0;
  const candles = new Candles(days * DAY);
  let n = 0;
  for (let i = 0; i < rows.length; i += 400) {
    const params: unknown[] = [];
    const values: string[] = [];
    for (const r of rows.slice(i, i + 400)) {
      const t = tripFromRow(r);
      const vol = await candles.dailyVolPct(t.coin);
      if (vol === null) continue;
      const bench = benchFor(t.coin);
      const benchRet = bench ? await candles.movePct(bench, t.openedAt, t.closedAt!) : null;
      if (bench && benchRet === null) continue; // the benchmark window is not covered; try again next run
      const s = tripOutcome(t, vol, benchRet);
      if (!s) continue;
      const vals = [r.linked_id, t.key, r.user_id, t.coin, new Date(t.closedAt!), s.retPct.toFixed(4), s.excessPct.toFixed(4), bench ?? "none", vol.toFixed(4), s.p.toFixed(2)];
      values.push(`(${vals.map((v) => { params.push(v); return `$${params.length}`; }).join(",")})`);
      n++;
    }
    if (values.length) await q(`insert into trip_outcomes (linked_id, trip_key, user_id, coin, closed_at, ret_pct, excess_pct, bench_market, daily_vol_pct, p) values ${values.join(",")} on conflict do nothing`, params);
  }
  if (n) log(`scored ${n} closed trade(s)`);
  return n;
}

/** Update each trader's rating from outcomes on proven addresses closed since the last run. */
export async function rateTraders(log: Log = () => {}): Promise<number> {
  const users = await q<{ user_id: string }>("select distinct user_id from linked_addresses where proven");
  let rated = 0;
  for (const { user_id } of users) {
    const r = await one<{ mu: string; phi: string; sigma: string; rated_upto: Date | null }>("select mu, phi, sigma, rated_upto from trader_ratings where user_id = $1", [user_id]);
    const games = await q<{ p: string; closed_at: Date }>(
      `select o.p, o.closed_at from trip_outcomes o join linked_addresses l on l.id = o.linked_id and l.proven
        where o.user_id = $1 and ($2::timestamptz is null or o.closed_at > $2) order by o.closed_at`, [user_id, r?.rated_upto ?? null]);
    if (games.length === 0) continue;
    const cur: Rating = r ? { mu: +r.mu, phi: +r.phi, sigma: +r.sigma } : { mu: 1500, phi: 350, sigma: 0.06 };
    const next = rateGames(cur, games.map((g) => +g.p));
    await q(
      `insert into trader_ratings (user_id, mu, phi, sigma, n, rated_upto, updated_at) values ($1,$2,$3,$4,$5,$6,now())
       on conflict (user_id) do update set mu = $2, phi = $3, sigma = $4, n = trader_ratings.n + $5, rated_upto = $6, updated_at = now()`,
      [user_id, next.mu.toFixed(3), next.phi.toFixed(3), next.sigma.toFixed(6), games.length, games.at(-1)!.closed_at]);
    rated++;
  }
  if (rated) log(`rated ${rated} trader(s)`);
  return rated;
}

/** The user's own numbers: profile over the last coach.profile_days, and which flagged habits cost them. */
export async function buildProfile(userId: string) {
  const days = Number(await config("coach.profile_days"));
  const rows = await q<any>("select * from round_trips where user_id = $1 and opened_at > now() - make_interval(days => $2::int)", [userId, days]);
  const trips = rows.map(tripFromRow);
  const closed = trips.filter((t) => t.closedAt !== null && !t.partial);
  const flags = await q<{ trip_key: string; kind: string }>("select trip_key, kind from coach_flags where user_id = $1 and trip_key is not null", [userId]);
  const byTrip = new Map<string, Set<string>>();
  for (const f of flags) (byTrip.get(f.trip_key) ?? byTrip.set(f.trip_key, new Set()).get(f.trip_key)!).add(f.kind);
  const rets = closed.map((t) => ({ key: t.key, retPct: tripReturnPct(t) })).filter((x): x is { key: string; retPct: number } => x.retPct !== null);
  return { days, ...profile(trips), flagCosts: flagCosts(rets, byTrip) };
}

export async function saveProfiles(log: Log = () => {}): Promise<number> {
  const users = await q<{ user_id: string }>("select distinct user_id from linked_addresses");
  for (const { user_id } of users) {
    const p = await buildProfile(user_id);
    await q(`insert into trader_profiles (user_id, stats, n, updated_at) values ($1,$2,$3,now())
             on conflict (user_id) do update set stats = excluded.stats, n = excluded.n, updated_at = now()`, [user_id, JSON.stringify(p), p.trips]);
  }
  if (users.length) log(`saved ${users.length} profile(s)`);
  return users.length;
}

/** Link each user's real trades to ideas they express (their own, and public ones posted before the trade). */
export async function linkTrades(log: Log = () => {}): Promise<number> {
  const maxDays = Number(await config("coach.link_max_days")), publicWeight = Number(await config("coach.link_public_weight"));
  const ideas = (await q<{ id: string; author_id: string; visibility: "public" | "private"; body: any; committed_at: Date }>(
    `select i.id, i.author_id, i.visibility, i.body, c.created_at as committed_at
       from ideas i join idea_commits c on c.batch = i.commit_batch
      where i.status in ('scoring','scored') and i.merged_into is null and i.body->>'direction' in ('long','short')`)).map((i): LinkIdea => ({
    id: i.id, authorId: i.author_id, visibility: i.visibility, direction: i.body.direction, committedAt: new Date(i.committed_at).getTime(),
    coins: (i.body.instruments ?? []).filter((x: any) => x.venue === "hyperliquid" || x.venue === "any").map((x: any) => String(x.symbol)),
  })).filter((i) => i.coins.length > 0);
  const users = await q<{ user_id: string }>("select distinct user_id from linked_addresses");
  let total = 0;
  for (const { user_id } of users) {
    const rows = await q<any>("select linked_id, key, coin, side, opened_at, partial from round_trips where user_id = $1", [user_id]);
    const byLinked = new Map<string, any[]>();
    for (const r of rows) (byLinked.get(r.linked_id) ?? byLinked.set(r.linked_id, []).get(r.linked_id)!).push(r);
    const c = await db().connect();
    try {
      await c.query("begin");
      await c.query("delete from trade_links where user_id = $1", [user_id]);
      for (const [linkedId, rs] of byLinked) {
        const links = matchTrips(user_id, rs.map((r) => ({ key: r.key, coin: r.coin, side: r.side, openedAt: new Date(r.opened_at).getTime(), partial: r.partial })), ideas, { maxDays, publicWeight });
        for (const l of links) {
          await c.query("insert into trade_links (linked_id, trip_key, idea_id, w, matched_by, user_id) values ($1,$2,$3,$4,$5,$6) on conflict do nothing", [linkedId, l.tripKey, l.ideaId, l.w, l.matchedBy, user_id]);
          total++;
        }
      }
      await c.query("commit");
    } catch (e) { await c.query("rollback"); throw e; } finally { c.release(); }
  }
  if (total) log(`linked ${total} real trade(s) to ideas`);
  return total;
}

/** Fingerprint closed trips of users who teach tome, ready for the devnet commit. */
export async function fingerprintTrades(log: Log = () => {}): Promise<number> {
  const rows = await q<any>(
    `select t.*, l.venue, l.network, l.address from round_trips t
       join linked_addresses l on l.id = t.linked_id
       join users u on u.id = t.user_id and u.teach_opt_in
       left join trade_fingerprints f on f.linked_id = t.linked_id and f.trip_key = t.key
      where t.closed_at is not null and not t.partial and f.trip_key is null
      order by t.closed_at limit 5000`);
  for (const r of rows) {
    const t = tripFromRow(r);
    const hash = tripFingerprint({ venue: r.venue, network: r.network, address: r.address, key: t.key, coin: t.coin, side: t.side, openedAt: t.openedAt, closedAt: t.closedAt!, entryPx: t.entryPx, exitPx: t.exitPx, maxSize: t.maxSize, pnl: t.pnl, fees: t.fees });
    await q("insert into trade_fingerprints (linked_id, trip_key, user_id, hash) values ($1,$2,$3,$4) on conflict do nothing", [r.linked_id, t.key, r.user_id, hash]);
  }
  if (rows.length) log(`fingerprinted ${rows.length} trade(s)`);
  return rows.length;
}

/**
 * Public receipts for trade fingerprints (docs/DATA.md D1): only for addresses the user proved, and only
 * while the user has a consent in force (issueReceipt refuses otherwise). The receipt carries the
 * fingerprint and the venue, never the market, the size, the result or the address.
 */
export async function receiptTrades(log: Log = () => {}): Promise<number> {
  const rows = await q<{ linked_id: string; trip_key: string; user_id: string; hash: string; venue: string; network: string }>(
    `select f.linked_id, f.trip_key, f.user_id, f.hash, l.venue, l.network from trade_fingerprints f
       join linked_addresses l on l.id = f.linked_id and l.proven
       join users u on u.id = f.user_id and u.teach_opt_in
       join consents c on c.user_id = f.user_id and c.withdrawn_at is null
      order by f.created_at, f.trip_key limit 20000`);
  if (rows.length === 0) return 0;
  const recordId = (r: { linked_id: string; trip_key: string }) => `${r.linked_id}|${r.trip_key}`;
  const have = new Set((await q<{ source_record_id: string }>("select source_record_id from data_receipts where kind = 'trade' and source_record_id = any($1)", [rows.map((r) => sourceRecordId("trade", recordId(r)))])).map((r) => r.source_record_id));
  let n = 0;
  for (const r of rows) {
    if (have.has(sourceRecordId("trade", recordId(r)))) continue;
    // the fingerprint is a sha256 of the trip's canonical fields; its size is not kept, so the receipt states the digest's own
    const issued = await issueReceipt({ kind: "trade", recordId: recordId(r), contentSha256: r.hash, sizeBytes: 32, userId: r.user_id, payload: { venue: r.venue, network: r.network } });
    if (issued?.created) n++;
  }
  if (n) log(`issued ${n} trade receipt(s)`);
  return n;
}

type HabitParams = LinearParamsOf<FlagKind>;
const NULL_HABITS = (): HabitParams => ({ bias: 50, weights: Object.fromEntries(FLAG_KINDS.map((k) => [k, 0])) as Record<FlagKind, number> });

/** Rows for the habit model: flags on a trip against that trip's outcome score, weighted by track record. */
export async function habitRows(): Promise<RowOf<FlagKind>[]> {
  const floor = Number(await config("coach.weight_floor_rating")), full = Number(await config("coach.weight_full_rating")), minTrades = Number(await config("coach.weight_min_trades"));
  const data = await q<{ p: string; closed_at: Date; mu: string; phi: string; n: number; kinds: string[] | null }>(
    `select o.p, o.closed_at, r.mu, r.phi, r.n,
            (select array_agg(distinct f.kind) from coach_flags f where f.linked_id = o.linked_id and f.trip_key = o.trip_key) as kinds
       from trip_outcomes o
       join linked_addresses l on l.id = o.linked_id and l.proven
       join users u on u.id = o.user_id and u.teach_opt_in
       join trader_ratings r on r.user_id = o.user_id`);
  return data.map((d) => ({ f: habitFeatures(d.kinds ?? []), y: +d.p, t: new Date(d.closed_at).getTime(), w: trustWeight({ mu: +d.mu, phi: +d.phi, n: d.n }, floor, full, minTrades) })).filter((r) => r.w! > 0);
}

let lastHabitReason = "the habit model has not been fitted yet";

/** Refit the shared habit-cost model. It only goes live if it beats the active one on newer, unseen trades. */
export async function refitHabits(log: Log = () => {}) {
  const rows = await habitRows();
  const activeRow = await one<{ version: string; params: HabitParams }>("select version, params from model_weights where kind = 'habit' and active");
  const g = refitGateOn(FLAG_KINDS, rows, activeRow?.params ?? NULL_HABITS(), {
    lambda: Number(await config("coach.habit_lambda")), minGain: Number(await config("coach.habit_min_gain")), minRows: Number(await config("coach.habit_min_rows")), what: "weighted real trades",
  });
  if (!g.accepted) { lastHabitReason = g.reason; log(`habit model stays on ${activeRow?.version ?? "none"}: ${g.reason}`); return { accepted: false as const, reason: g.reason, metrics: "metrics" in g ? g.metrics : undefined }; }
  const version = `habit-${new Date().toISOString().slice(0, 10)}-${rows.length}`;
  const c = await db().connect();
  try {
    await c.query("begin");
    await c.query("update model_weights set active = false where kind = 'habit' and active");
    await c.query(`insert into model_weights (kind, version, params, metrics, trained_on, active) values ('habit',$1,$2,$3,$4,true)
                   on conflict (kind, version) do update set params = excluded.params, metrics = excluded.metrics, trained_on = excluded.trained_on, active = true`,
      [version, JSON.stringify(g.params), JSON.stringify(g.metrics), rows.length]);
    await c.query("commit");
  } catch (e) { await c.query("rollback"); throw e; } finally { c.release(); }
  log(`habit model ${version} is live (holdout ${JSON.stringify(g.metrics)})`);
  return { accepted: true as const, version, metrics: g.metrics };
}

/**
 * What each habit costs across traders, in outcome-score points (0..100 scale; negative = worse trades).
 * Only answers when a gated model is live; otherwise it says the data is not there yet.
 */
export async function habitCosts(): Promise<{ active: false; note: string; reason: string } | { active: true; version: string; trainedOn: number; costs: Record<string, number> }> {
  const row = await one<{ version: string; params: HabitParams; trained_on: number }>("select version, params, trained_on from model_weights where kind = 'habit' and active");
  if (!row) return { active: false, note: "Not enough data yet to say what each habit costs traders.", reason: lastHabitReason };
  return { active: true, version: row.version, trainedOn: row.trained_on, costs: Object.fromEntries(FLAG_KINDS.map((k) => [k, Math.round((row.params.weights[k] ?? 0) * 100) / 100])) };
}

/** The trader's own rating, shown as the conservative value (mu - 2 phi). Null until a proven address has closed trades. */
export async function traderRating(userId: string) {
  const r = await one<{ mu: string; phi: string; n: number; updated_at: Date }>("select mu, phi, n, updated_at from trader_ratings where user_id = $1", [userId]);
  if (!r) return null;
  return { rating: Math.round(conservative({ mu: +r.mu, phi: +r.phi, sigma: 0 })), mu: Math.round(+r.mu), phi: Math.round(+r.phi), trades: r.n, updatedAt: r.updated_at };
}

/** One learning pass, in dependency order. Each step is independent enough that one failing does not stop the rest. */
export async function runLearning(log: Log = () => {}) {
  const out: Record<string, unknown> = {};
  const step = async (name: string, f: () => Promise<unknown>) => { try { out[name] = await f(); } catch (e) { out[name] = { error: (e as Error).message }; log(`${name}: ${(e as Error).message}`); } };
  await step("outcomes", () => computeOutcomes(log));
  await step("ratings", () => rateTraders(log));
  await step("profiles", () => saveProfiles(log));
  await step("links", () => linkTrades(log));
  await step("habits", () => refitHabits(log));
  await step("fingerprints", () => fingerprintTrades(log));
  await step("receipts", () => receiptTrades(log));
  return out;
}
