// The coach's background loop, started by the API server: every linked address syncs every
// coach.poll_secs, and every coach.watch_poll_secs while its user has a live watch session.
import { q, config } from "@tome/db";
import { syncLinked, type Notify } from "./sync.ts";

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
  const t = setInterval(tick, tickMs);
  setTimeout(tick, 2000);
  return () => clearInterval(t);
}
