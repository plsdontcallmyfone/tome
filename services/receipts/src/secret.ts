// The pseudonymous ids in receipts. Both are HMAC-SHA256 under a secret only this server holds, so a
// public id cannot be turned back into a user or a record, and the same user always gets the same id.
// The secret lives in a file (default ~/.config/tome/receipt-secret, TOME_RECEIPT_SECRET_FILE overrides),
// made on first use with mode 0600. Never log, print or return it. Losing it changes every id from then on.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let cached: { file: string; key: Buffer } | null = null;

function secret(): Buffer {
  const file = process.env.TOME_RECEIPT_SECRET_FILE ?? path.join(os.homedir(), ".config/tome/receipt-secret");
  if (cached?.file === file) return cached.key;
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    // written whole to a private temp file, then linked into place: link fails if another process won the
    // race, and nobody can ever read a half-written secret
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}`;
    fs.writeFileSync(tmp, crypto.randomBytes(32).toString("base64") + "\n", { mode: 0o600, flag: "wx" });
    try { fs.linkSync(tmp, file); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; } finally { fs.unlinkSync(tmp); }
  }
  const key = Buffer.from(fs.readFileSync(file, "utf8").trim(), "base64");
  if (key.length !== 32) throw new Error("the receipt secret must be 32 bytes, base64");
  cached = { file, key };
  return key;
}

const mac = (msg: string) => crypto.createHmac("sha256", secret()).update(msg).digest("hex");

/** The public contributor id of a user: stable, different per user, not reversible. */
export function anonId(userId: string): string {
  return `tm_${mac(userId).slice(0, 32)}`;
}

/** The public id of one record (an idea, a round trip): opaque, stable, at most 512 bytes as Trace requires. */
export function sourceRecordId(kind: string, recordId: string): string {
  return `tm_${kind}_${mac(`record:${kind}:${recordId}`).slice(0, 32)}`;
}
