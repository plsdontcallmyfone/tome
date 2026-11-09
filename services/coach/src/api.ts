// What the API routes and chat tools call. Every function takes the caller's user id and only touches
// that user's rows.
import { q, one } from "@tome/db";
import { InfoClient, type Network } from "@tome/hl";
import { Rules, profile, checkOrder, checkLine, accountFromHl, roundtrips, type OrderDraft, type Profile, type Trip } from "@tome/coach";
import { coachConfig, rulesFor, storedFills, calendarEvents, syncLinked, type Notify } from "./sync.ts";

const ADDR = /^0x[0-9a-fA-F]{40}$/;

export async function linkAddress(userId: string, address: string, opts: { network?: Network; proven?: boolean; label?: string } = {}) {
  if (!ADDR.test(address)) throw new Error("not an EVM address");
  const network = opts.network ?? "mainnet";
  return one<{ id: string }>(
    `insert into linked_addresses (user_id, network, address, proven, label) values ($1,$2,$3,$4,$5)
     on conflict (user_id, venue, network, address) do update set proven = linked_addresses.proven or excluded.proven, label = coalesce(excluded.label, linked_addresses.label)
     returning id`,
    [userId, network, address.toLowerCase(), opts.proven ?? false, opts.label ?? null]);
}

export async function unlinkAddress(userId: string, linkedId: string) {
  await q("delete from linked_addresses where id = $1 and user_id = $2", [linkedId, userId]);
}

export async function listAddresses(userId: string) {
  return q("select id, venue, network, address, proven, label, synced_at, last_error from linked_addresses where user_id = $1 order by created_at", [userId]);
}

export async function getRules(userId: string): Promise<Rules> { return rulesFor(userId); }

export async function setRules(userId: string, rules: unknown, source: "user" | "seeded" | "suggestion" = "user"): Promise<Rules> {
  const r = Rules.parse(rules);
  await q(`insert into user_rules (user_id, rules, source, updated_at) values ($1,$2,$3,now())
           on conflict (user_id) do update set rules = excluded.rules, source = excluded.source, updated_at = now()`, [userId, JSON.stringify(r), source]);
  return r;
}

export async function flagsFor(userId: string, opts: { limit?: number; since?: Date; unseen?: boolean } = {}) {
  return q(
    `select id, kind, severity, coin, trip_key, rule, evidence, line, at, seen_at from coach_flags
      where user_id = $1 and ($2::timestamptz is null or at >= $2) and (not $3 or seen_at is null)
      order by at desc limit $4`,
    [userId, opts.since ?? null, opts.unseen ?? false, Math.min(opts.limit ?? 50, 500)]);
}

export async function markSeen(userId: string, ids: string[]) {
  await q("update coach_flags set seen_at = now() where user_id = $1 and id = any($2::bigint[]) and seen_at is null", [userId, ids]);
}

/** my_trading chat tool: profile over closed trips and the latest round trips. */
export async function myTrading(userId: string, opts: { days?: number; recent?: number } = {}): Promise<{ profile: Profile; recent: unknown[]; addresses: number }> {
  const days = opts.days ?? 30;
  const rows = await q(`select * from round_trips where user_id = $1 and opened_at > now() - ($2 || ' days')::interval order by opened_at desc`, [userId, String(days)]);
  const trips: Trip[] = rows.map((r: any) => ({
    key: r.key, coin: r.coin, side: r.side, openedAt: new Date(r.opened_at).getTime(), closedAt: r.closed_at ? new Date(r.closed_at).getTime() : null,
    entryPx: +r.entry_px, exitPx: r.exit_px === null ? null : +r.exit_px, size: +(r.data?.size ?? 0), maxSize: +r.max_size, openNotional: +r.open_notional,
    pnl: +r.pnl, hlClosedPnl: +r.hl_closed_pnl, fees: +r.fees, adds: r.adds, addsLosing: r.adds_losing, addEvents: r.data?.addEvents ?? [], partial: r.partial, tids: [],
  }));
  const n = await one<{ n: string }>("select count(*) as n from linked_addresses where user_id = $1", [userId]);
  return {
    profile: profile(trips),
    recent: trips.slice(0, opts.recent ?? 10).map((t) => ({ coin: t.coin, side: t.side, openedAt: new Date(t.openedAt).toISOString(), closedAt: t.closedAt ? new Date(t.closedAt).toISOString() : null, entryPx: t.entryPx, exitPx: t.exitPx, netPnlUsd: Math.round((t.pnl - t.fees) * 100) / 100, partial: t.partial })),
    addresses: Number(n!.n),
  };
}

/** The pre-trade check for an order the user is about to place, against their rules and live account. */
export async function checkOrderFor(userId: string, draft: OrderDraft, linkedId?: string) {
  const l = await one<{ id: string; network: Network; address: string; venue: string }>(
    linkedId ? "select * from linked_addresses where id = $1 and user_id = $2" : "select * from linked_addresses where user_id = $1 order by synced_at desc nulls last limit 1",
    linkedId ? [linkedId, userId] : [userId]);
  const cfg = await coachConfig();
  const rules = await rulesFor(userId);
  let account = null, trips: Trip[] = [];
  if (l) {
    const info = InfoClient.forNetwork(l.network);
    account = accountFromHl(await info.clearinghouseState(l.address), await info.allMids());
    trips = roundtrips(await storedFills(l));
  }
  const r = checkOrder(draft, rules, cfg, account, { now: Date.now(), trips, events: calendarEvents() });
  return { ...r, checks: r.checks.map((c) => ({ ...c, line: checkLine(c) })), account: account ? { equity: account.equity } : null };
}

export async function startSession(userId: string, origin?: string) {
  await q("update coach_sessions set ended_at = now() where user_id = $1 and ended_at is null and last_seen < now() - interval '5 minutes'", [userId]);
  return one<{ id: string }>("insert into coach_sessions (user_id, origin) values ($1,$2) returning id", [userId, origin ?? null]);
}
export async function heartbeat(userId: string, sessionId: string) {
  await q("update coach_sessions set last_seen = now() where id = $1 and user_id = $2 and ended_at is null", [sessionId, userId]);
}
export async function endSession(userId: string, sessionId: string) {
  await q("update coach_sessions set ended_at = now() where id = $1 and user_id = $2 and ended_at is null", [sessionId, userId]);
}

/** A raw event the extension saw on a page (kept apart from venue data). */
export async function recordEvent(userId: string, e: { origin: string; kind: string; payload: unknown; confidence?: "venue" | "page" }) {
  return one<{ id: string }>("insert into coach_events (user_id, origin, kind, confidence, payload) values ($1,$2,$3,$4,$5) returning id",
    [userId, e.origin, e.kind, e.confidence ?? "page", JSON.stringify(e.payload)]);
}

/** Raw page events the extension recorded (newest first), for the data page and session reviews. */
export async function coachEvents(userId: string, opts: { limit?: number; since?: Date; kind?: string; origin?: string } = {}) {
  return q<{ id: string; origin: string; kind: string; confidence: string; payload: unknown; at: Date }>(
    `select id, origin, kind, confidence, payload, at from coach_events
      where user_id = $1 and ($2::timestamptz is null or at >= $2) and ($3::text is null or kind = $3) and ($4::text is null or origin = $4)
      order by at desc limit $5`,
    [userId, opts.since ?? null, opts.kind ?? null, opts.origin ?? null, Math.min(opts.limit ?? 100, 1000)]);
}

/** What tome holds about a user's trading, as counts, for the data section of the Coach page. */
export async function dataSummary(userId: string) {
  const n = async (sql: string) => Number((await one<{ n: string }>(sql, [userId]))!.n);
  return {
    addresses: await n("select count(*) as n from linked_addresses where user_id = $1"),
    roundTrips: await n("select count(*) as n from round_trips where user_id = $1"),
    flags: await n("select count(*) as n from coach_flags where user_id = $1"),
    pageEvents: await n("select count(*) as n from coach_events where user_id = $1"),
    watchSessions: await n("select count(*) as n from coach_sessions where user_id = $1"),
    scoredTrades: await n("select count(*) as n from trip_outcomes where user_id = $1"),
    ideaLinks: await n("select count(*) as n from trade_links where user_id = $1"),
    fingerprints: await n("select count(*) as n from trade_fingerprints where user_id = $1"),
    fingerprintsOnChain: await n("select count(*) as n from trade_fingerprints f join trade_commits c on c.batch = f.commit_batch and c.tx is not null where f.user_id = $1"),
    researchRuns: await n("select count(*) as n from research_log where user_id = $1"),
  };
}

/** Sync every linked address of a user now (e.g. right after linking). */
export async function syncUser(userId: string, notify?: Notify) {
  const out = [];
  for (const l of await q<{ id: string }>("select id from linked_addresses where user_id = $1", [userId])) out.push(await syncLinked(l.id, notify));
  return out;
}

/** Delete everything the coach holds for a user. Venue fills are public data shared by address, so only
 *  fills of addresses no other user links are removed. */
export async function deleteCoachData(userId: string) {
  const addrs = await q<{ venue: string; network: string; address: string }>("select venue, network, address from linked_addresses where user_id = $1", [userId]);
  await q("delete from coach_flags where user_id = $1", [userId]);
  await q("delete from coach_events where user_id = $1", [userId]);
  await q("delete from coach_sessions where user_id = $1", [userId]);
  await q("delete from round_trips where user_id = $1", [userId]);
  await q("delete from trade_links where user_id = $1", [userId]);
  await q("delete from trip_outcomes where user_id = $1", [userId]);
  // fingerprints already inside a committed batch stay in that batch's leaf list (hashes only, needed to
  // rebuild the on-chain root); the rows tying them to this user go
  await q("delete from trade_fingerprints where user_id = $1", [userId]);
  await q("delete from rule_proposals where user_id = $1", [userId]);
  await q("delete from address_proofs where user_id = $1", [userId]);
  await q("delete from research_log where user_id = $1", [userId]);
  await q("delete from trader_profiles where user_id = $1", [userId]);
  await q("delete from trader_ratings where user_id = $1", [userId]);
  await q("delete from user_rules where user_id = $1", [userId]);
  await q("delete from linked_addresses where user_id = $1", [userId]);
  for (const a of addrs) {
    const other = await one("select 1 from linked_addresses where venue = $1 and network = $2 and address = $3", [a.venue, a.network, a.address]);
    if (other) continue;
    await q("delete from venue_fills where venue = $1 and network = $2 and address = $3", [a.venue, a.network, a.address]);
    await q("delete from venue_orders where venue = $1 and network = $2 and address = $3", [a.venue, a.network, a.address]);
  }
  await q("update users set teach_opt_in = false where id = $1", [userId]);
}

export async function setTeachOptIn(userId: string, on: boolean) {
  await q("update users set teach_opt_in = $2 where id = $1", [userId, on]);
}
