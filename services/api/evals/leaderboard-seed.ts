// Seed users with points for looking at the leaderboard by hand. Refuses any database but a tome_test one.
//   cd services/api && TOME_DATABASE_URL=postgres:///tome_test_lb npx tsx evals/leaderboard-seed.ts
import crypto from "node:crypto";
import { q, one, db } from "@tome/db";

if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("set TOME_DATABASE_URL to a tome_test database");
const people: [string, number, number, string | null][] = [
  // username, activity receipts, idea receipts, X handle shown (null = none or not public)
  ["swift_heron482", 38, 6, "heronswift"], ["calm_otter77", 31, 4, null], ["owner", 22, 3, null],
  ["bold_lynx2041", 19, 2, "lynxbold"], ["misty_cedar35", 12, 1, null], ["quiet_wren908", 7, 0, null], ["solar_bison61", 3, 0, null],
];
for (const [name, act, ideas, x] of people) {
  const u = (await one<{ id: string }>("insert into users (username, x_subject, x_username, x_public) values ($1,$2,$3,$4) on conflict (username) do update set username = excluded.username returning id",
    [name, x ? `seed-${name}` : null, x, Boolean(x)]))!.id;
  await q("delete from data_receipts where user_id = $1 and source_record_id like 'seed-%'", [u]);
  for (const [kind, n] of [["activity", act], ["idea", ideas]] as const) {
    for (let i = 0; i < n; i++) {
      await q(`insert into data_receipts (user_id, kind, source_record_id, content_sha256, metadata, metadata_root) values ($1,$2,$3,$4,'{}',$5)`,
        [u, kind, `seed-${crypto.randomUUID()}`, crypto.randomBytes(32).toString("hex"), `sha256:${crypto.randomBytes(32).toString("hex")}`]);
    }
  }
}
console.log(`seeded ${people.length} users`);
await db().end();
