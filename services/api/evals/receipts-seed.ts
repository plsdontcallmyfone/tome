// Seeds the Data and Verify pages for the dev user "owner" on tome_test (docs/DATA.md D1). Test database only.
//   reset   forget owner's consent and receipts, so the Data page shows its first state
//   issue   needs a consent in force (accept on the Data page first): writes a few idea and trade receipts,
//           credits one, anchors them in one real Solana devnet memo, then adds one more that is left waiting.
//           With a file path, that file's sha256 is registered too (drop the same file on /verify).
//   cd services/api && TOME_DATABASE_URL=postgres:///tome_test npx tsx evals/receipts-seed.ts reset|issue [file]
// Use the same TOME_RECEIPT_SECRET_FILE as the API you look at, or the ids will not match.
import fs from "node:fs";
import crypto from "node:crypto";
import { q, one, db } from "@tome/db";
import { issueReceipt, creditPayment, anchorPending, solanaAnchor, hasConsent, sha256Hex } from "@tome/receipts";

if (!process.env.TOME_DATABASE_URL?.endsWith("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
const [mode, file] = process.argv.slice(2);
const userId = (await one<{ id: string }>("insert into users (username) values ('owner') on conflict (username) do update set username = excluded.username returning id"))!.id;

if (mode === "reset") {
  await q("delete from data_receipts where user_id = $1", [userId]);
  await q("delete from consents where user_id = $1", [userId]);
  await q("update users set training_opt_in = false, teach_opt_in = false where id = $1", [userId]);
  console.log("owner has no consent and no receipts");
} else if (mode === "issue") {
  if (!(await hasConsent(userId))) throw new Error("owner has no consent in force: accept on the Data page first");
  const run = crypto.randomBytes(4).toString("hex");
  const out: Record<string, string> = {};
  const ids: string[] = [];
  const add = async (kind: "idea" | "trade", name: string, hash: string, size: number) => {
    const r = await issueReceipt({ kind, recordId: `seed-${run}-${name}`, contentSha256: hash, sizeBytes: size, userId, payload: kind === "idea" ? { source: "saved", model_version: "tome-1.1" } : { venue: "hyperliquid", network: "mainnet" } });
    out[name] = hash;
    return r!.id;
  };
  for (const n of ["idea-1", "idea-2", "idea-3"]) ids.push(await add("idea", n, sha256Hex(`${run}:${n}`), 400 + n.length));
  for (const n of ["trade-1", "trade-2"]) ids.push(await add("trade", n, sha256Hex(`${run}:${n}`), 32));
  if (file) ids.push(await add("idea", "file", sha256Hex(fs.readFileSync(file)), fs.statSync(file).size));
  await creditPayment("idea", `seed-${run}-idea-2`, userId);
  const res = await anchorPending([solanaAnchor()], (s) => console.error(s), ids);
  await add("idea", "waiting", sha256Hex(`${run}:waiting`), 380);
  console.log(JSON.stringify({ anchored: res, hashes: out }));
} else throw new Error("say reset or issue");
await db().end();
