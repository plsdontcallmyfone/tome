// The coach's background loops, started by the API server: every linked address syncs every
// coach.poll_secs (every coach.watch_poll_secs while its user has a live watch session), and the
// learning pass runs on a slow timer.
import { q, config } from "@tome/db";
import { commitTradeBatch } from "@tome/ideas";
import { syncLinked, type Notify } from "./sync.ts";
import { runLearning } from "./learn.ts";

export async function dueAddresses(): Promise<string[]> {
  const [poll, watch, stale] = await Promise.all([config("coach.poll_secs"), config("coach.watch_poll_secs"), config("coach.session_stale_secs")]);
  const rows = await q<{ id: string }>(
    `select l.id from linked_addresses l
      where l.synced_at is null
         or l.synced_at < now() - make_interval(secs => $1::int)
         or (l.synced_at < now() - make_interval(secs => $2::int) and exists (
              select 1 from coach_sessions s where s.user_id = l.user_id and s.ended_at is null and s.last_seen > now() - make_interval(secs => $3::int)))
      order by l.synced_at nulls first limit 50`,
    [Number(poll), Number(watch), Number(stale)]);
  return rows.map((r) => r.id);
}

export function startCoachLoops(notify: Notify, log: (s: string) => void = (s) => console.log(`[coach] ${s}`), tickMs = 5_000) {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      for (const id of await dueAddresses()) {
        try {
          const r = await syncLinked(id, notify);
          if (r.newFlags.length) log(`${id}: ${r.newFlags.length} new flag(s)`);
        } catch (e) { log(`sync ${id}: ${(e as Error).message}`); }
      }
    } catch (e) { log(`tick: ${(e as Error).message}`); } finally { busy = false; }
  };
  const timers = [setInterval(tick, tickMs)];
  setTimeout(tick, 2000);
  // the slow loops (docs/COACH.md, Learning): outcomes, ratings, profiles, idea links, habit model and
  // fingerprints every coach.learn_every_hours; fingerprints are committed to devnet as they appear
  const every = (ms: number, firstMs: number, name: string, f: () => Promise<unknown>) => {
    let running = false;
    const run = async () => {
      if (running) return;
      running = true;
      try { await f(); } catch (e) { log(`${name}: ${(e as Error).message}`); } finally { running = false; }
    };
    timers.push(setInterval(run, ms));
    setTimeout(run, firstMs);
  };
  void config("coach.learn_every_hours").then((h) => {
    every(Number(h) * 3600_000, 90_000, "learning", () => runLearning(log));
    every(10 * 60_000, 150_000, "trade commit", async () => {
      const r = await commitTradeBatch();
      if (r) log(`committed ${r.n} trade fingerprint(s) in batch ${r.batch}: ${r.tx ?? "memo failed, will show as uncommitted"}`);
    });
  }).catch((e) => log(`learning loops not started: ${(e as Error).message}`));
  return () => timers.forEach(clearInterval);
}
