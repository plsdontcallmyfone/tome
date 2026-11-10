// The one consent ("Teach tome"): which terms version a user accepted and when, and withdrawing it.
// Accepting switches on both older flags (users.training_opt_in, users.teach_opt_in), which the learning
// code already reads; withdrawing switches them off, stops chats being read for ideas, and appends a
// public "consent_withdrawn" event to every receipt of that user. Models fitted before are not recomputed.
import { q, one, db } from "@tome/db";
import { updateReceipt, ReceiptCapError, maxUpdates } from "./receipt.ts";

export class ConsentError extends Error { constructor(public code: number, message: string) { super(message); } }

export interface Terms { kind: "tos" | "privacy"; version: string; hash: string; uri: string; body: string; effective_at: Date; draft: boolean }
export interface Consent { id: string; tos_version: string; privacy_version: string; accepted_at: Date; withdrawn_at: Date | null }

const termsRow = (r: any): Terms => ({ kind: r.kind, version: r.version, hash: r.hash, uri: r.uri, body: r.body, effective_at: r.effective_at, draft: /^draft/i.test(r.version) });

/** The terms in force now: per kind, the newest version whose effective time has come. */
export async function activeTerms(): Promise<{ tos: Terms; privacy: Terms }> {
  const rows = await q<any>("select distinct on (kind) kind, version, hash, uri, body, effective_at from terms_versions where effective_at <= now() order by kind, effective_at desc, id desc");
  const tos = rows.find((r) => r.kind === "tos"), privacy = rows.find((r) => r.kind === "privacy");
  if (!tos || !privacy) throw new Error("no terms version is in force");
  return { tos: termsRow(tos), privacy: termsRow(privacy) };
}

export async function termsVersion(kind: string, version: string): Promise<Terms | null> {
  const r = await one<any>("select kind, version, hash, uri, body, effective_at from terms_versions where kind = $1 and version = $2", [kind, version]);
  return r ? termsRow(r) : null;
}

/** The user's consent that is in force, or null. */
export async function activeConsent(userId: string): Promise<Consent | null> {
  return one<Consent>("select id, tos_version, privacy_version, accepted_at, withdrawn_at from consents where user_id = $1 and withdrawn_at is null", [userId]);
}

export async function hasConsent(userId: string): Promise<boolean> {
  return (await activeConsent(userId)) !== null;
}

/** What the Data page shows: the terms in force, and where this user stands. */
export async function consentState(userId: string) {
  const terms = await activeTerms();
  const active = await activeConsent(userId);
  const last = active ?? await one<Consent>("select id, tos_version, privacy_version, accepted_at, withdrawn_at from consents where user_id = $1 order by accepted_at desc, id desc limit 1", [userId]);
  return {
    terms,
    consent: last ? { active: active !== null, tos_version: last.tos_version, privacy_version: last.privacy_version, accepted_at: last.accepted_at, withdrawn_at: last.withdrawn_at } : null,
    // true when the accepted versions are the ones in force (false after new terms: the user is asked again)
    current: active !== null && active.tos_version === terms.tos.version && active.privacy_version === terms.privacy.version,
  };
}

/** Accept the terms in force. The versions sent must be the ones the user was shown. */
export async function acceptConsent(userId: string, tosVersion: string, privacyVersion: string): Promise<Consent> {
  const terms = await activeTerms();
  if (tosVersion !== terms.tos.version || privacyVersion !== terms.privacy.version) throw new ConsentError(409, "These are not the current terms. Reload the page and read the current version.");
  const c = await db().connect();
  try {
    await c.query("begin");
    await c.query("select 1 from users where id = $1 for update", [userId]);
    const cur = (await c.query("select id, tos_version, privacy_version, accepted_at, withdrawn_at from consents where user_id = $1 and withdrawn_at is null", [userId])).rows[0] as Consent | undefined;
    let row = cur;
    if (!cur || cur.tos_version !== tosVersion || cur.privacy_version !== privacyVersion) {
      // an acceptance of older terms is closed by the newer one (no receipt events: the consent continues)
      if (cur) await c.query("update consents set withdrawn_at = now() where id = $1", [cur.id]);
      row = (await c.query("insert into consents (user_id, tos_version, privacy_version) values ($1,$2,$3) returning id, tos_version, privacy_version, accepted_at, withdrawn_at", [userId, tosVersion, privacyVersion])).rows[0];
    }
    await c.query("update users set training_opt_in = true, teach_opt_in = true where id = $1", [userId]);
    await c.query("commit");
    return row!;
  } catch (e) { await c.query("rollback"); throw e; } finally { c.release(); }
}

/** Append the withdrawn event to every receipt of the user that does not carry it yet. Returns how many. */
export async function markWithdrawn(userId: string, at: Date): Promise<number> {
  const cap = await maxUpdates();
  const rows = await q<{ id: string }>(
    "select id from data_receipts where user_id = $1 and metadata->'provider_payload'->>'consent_withdrawn_at' is null and seq < $2 order by created_at", [userId, cap]);
  let n = 0;
  for (const r of rows) {
    try { if (await updateReceipt(r.id, "consent_withdrawn", { at })) n++; } catch (e) { if (!(e instanceof ReceiptCapError)) throw e; }
  }
  return n;
}

/** Withdraw: stops all future use and marks every receipt. */
export async function withdrawConsent(userId: string): Promise<{ withdrawn_at: Date; receipts: number }> {
  const c = await db().connect();
  let at: Date;
  try {
    await c.query("begin");
    const row = (await c.query("update consents set withdrawn_at = now() where user_id = $1 and withdrawn_at is null returning withdrawn_at", [userId])).rows[0];
    if (!row) { await c.query("rollback"); throw new ConsentError(409, "There is no consent to withdraw."); }
    at = row.withdrawn_at;
    await c.query("update users set training_opt_in = false, teach_opt_in = false where id = $1", [userId]);
    // chats copied the switch when they were started; none of them is read for ideas from here on
    await c.query("update chats set train = false where user_id = $1 and train", [userId]);
    await c.query("commit");
  } catch (e) { if (!(e instanceof ConsentError)) await c.query("rollback").catch(() => {}); throw e; } finally { c.release(); }
  return { withdrawn_at: at, receipts: await markWithdrawn(userId, at) };
}

/**
 * Safety net for a withdrawal that was cut short (the process died between stamping the consent and
 * marking the receipts): any receipt of a user with no consent in force that is not marked gets marked.
 */
export async function reconcileWithdrawals(): Promise<number> {
  const cap = await maxUpdates();
  const users = await q<{ user_id: string; at: Date }>(
    `select r.user_id, max(c.withdrawn_at) as at from data_receipts r
       join consents c on c.user_id = r.user_id
      where r.metadata->'provider_payload'->>'consent_withdrawn_at' is null and r.seq < $1
        and not exists (select 1 from consents a where a.user_id = r.user_id and a.withdrawn_at is null)
      group by r.user_id`, [cap]);
  let n = 0;
  for (const u of users) n += await markWithdrawn(u.user_id, u.at);
  return n;
}
