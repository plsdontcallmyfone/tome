// One-time fresh start of the practice USDC balance (owner 2026-12-23, migration 0033). Run it once after the
// migration, against the database the API uses:
//
//   cd services/api && TOME_DATABASE_URL=postgres:///tome npx tsx scripts/practice-fresh-start.ts [--dry]
//
// For every user: close each open practice position at the current price with no cash effect (practice
// positions opened before the ledger were never paid for), then set the balance to practice.starting_usd with a
// 'reset' ledger row noted FRESH_START. History stays: closed positions, orders and requests are untouched.
// Idempotent: a user who already has that ledger row is skipped, so a second run changes nothing.
// A position whose price cannot be read is closed at its entry price (no P&L) and said so.
import { db, q } from "@tome/db";
import { closePosition, resetPractice } from "@tome/executor";

const FRESH_START = "fresh start 2026-12";
const dry = process.argv.includes("--dry");

const users = await q<{ id: string; display_name: string | null }>("select id, display_name from users order by created_at");
let done = 0, skipped = 0;
for (const u of users) {
  const already = await q("select 1 from practice_ledger where user_id = $1 and kind = 'reset' and note = $2 limit 1", [u.id, FRESH_START]);
  if (already.length) { skipped++; continue; }
  const open = await q<{ n: number }>(
    `select count(*)::int as n from positions p join accounts a on a.id = p.account_id where a.user_id = $1 and p.mode = 'practice' and p.closed_at is null`, [u.id],
  );
  if (dry) {
    console.log(`would reset ${u.id}: ${open[0]!.n} open practice positions`);
    continue;
  }
  const r = await resetPractice(u.id, (p) => closePosition(p, "practice fresh start"), FRESH_START);
  console.log(`reset ${u.id}: closed ${r.closed.length}, balance $${r.balanceUsd.toFixed(2)}`);
  for (const line of r.closed) console.log(`  ${line}`);
  done++;
}
console.log(`${dry ? "dry run: " : ""}${done} reset, ${skipped} already done, ${users.length} users`);
await db().end();
process.exit(0);
