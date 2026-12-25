// Consent and receipts against real Postgres (tome_test), the Trace adapter against a local stand-in for
// the documented endpoints, and one real devnet memo when the devnet key is on this machine.
// Run: TOME_DATABASE_URL=postgres:///tome_test pnpm --filter @tome/receipts test
import { test, expect, beforeAll, afterAll } from "vitest";
import http from "node:http";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { q, one, config, setConfig } from "@tome/db";
import {
  acceptConsent, withdrawConsent, consentState, activeTerms, hasConsent, ConsentError, reconcileWithdrawals,
  buildReceipt, issueReceipt, updateReceipt, creditPayment, ReceiptCapError, metadataRoot, anonId, sourceRecordId, sha256Hex,
  anchorPending, pendingFor, solanaAnchor, verifySolanaProof, traceAnchor, TraceError, enabledAnchors, commitKeyAvailable, commitConnection,
  verifyHashes, listReceipts, type Anchor,
} from "../src/index.ts";

const stamp = Date.now().toString(36);
let alice = "", bob = "", carol = "";
const hash = (s: string) => sha256Hex(`${s}-${stamp}`);
const mkUser = async (n: string) => (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`${n}_${stamp}`]))!.id;
const accept = async (u: string) => { const t = await activeTerms(); return acceptConsent(u, t.tos.version, t.privacy.version); };
const issue = (u: string, rec: string, kind: "idea" | "trade" = "idea") =>
  issueReceipt({ kind, recordId: `${rec}-${stamp}`, contentSha256: hash(rec), sizeBytes: 120, userId: u, payload: kind === "idea" ? { source: "saved", model_version: "tome-1.1" } : { venue: "hyperliquid", network: "mainnet" } });

beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.includes("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
  alice = await mkUser("rc_a"); bob = await mkUser("rc_b"); carol = await mkUser("rc_c");
});

test("the seeded terms are drafts and their hash is the hash of the text", async () => {
  const t = await activeTerms();
  for (const x of [t.tos, t.privacy]) {
    expect(x.version).toBe("draft-1");
    expect(x.draft).toBe(true);
    expect(x.hash).toBe(`sha256:${sha256Hex(x.body)}`);
    expect(x.body).toMatch(/draft/i);
    expect(x.body).not.toMatch(/[\u2013\u2014]/);
  }
  expect(t.tos.body).toMatch(/not recomputed/);
});

test("no receipt without consent", async () => {
  expect(await hasConsent(alice)).toBe(false);
  expect(await buildReceipt({ kind: "idea", sourceRecordId: sourceRecordId("idea", "x"), contentSha256: hash("x"), sizeBytes: 10, userId: alice, occurredAt: new Date() })).toBeNull();
  expect(await issue(alice, "before-consent")).toBeNull();
  expect(await one("select 1 from data_receipts where user_id = $1", [alice])).toBeNull();
});

test("accepting must name the terms in force; it records the version and switches both flags on", async () => {
  await expect(acceptConsent(alice, "draft-0", "draft-1")).rejects.toBeInstanceOf(ConsentError);
  const c = await accept(alice);
  expect(c.tos_version).toBe("draft-1");
  expect((await accept(alice)).id).toBe(c.id); // accepting again changes nothing
  const u = await one<any>("select training_opt_in, teach_opt_in from users where id = $1", [alice]);
  expect(u).toEqual({ training_opt_in: true, teach_opt_in: true });
  const s = await consentState(alice);
  expect(s.current).toBe(true);
  expect(s.consent).toMatchObject({ active: true, tos_version: "draft-1", privacy_version: "draft-1", withdrawn_at: null });
});

test("a receipt is trace-v1.0, holds nothing private, and its root follows the rule", async () => {
  const r = (await issue(alice, "idea-1"))!;
  expect(r.created).toBe(true);
  const row = await one<any>("select * from data_receipts where id = $1", [r.id]);
  const m = row.metadata;
  expect(m.schema_version).toBe("trace-v1.0");
  expect(m.file).toEqual({ content_sha256: `sha256:${hash("idea-1")}`, mime_type: "application/json", media_category: "document", size_bytes: 120 });
  expect(m.contributor.anon_id).toBe(anonId(alice));
  const t = await activeTerms();
  expect(m.contributor.consent).toEqual({ tos_version: "draft-1", tos_hash: t.tos.hash, privacy_policy_version: "draft-1", privacy_policy_hash: t.privacy.hash });
  expect(m.app).toEqual({ platform_name: "tome" }); // legal_entity is left out while the config value is empty
  expect(m.timestamps.originated_at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  expect(m.provider_payload).toEqual({ kind: "idea", schema: "tome-idea-v1", source: "saved", model_version: "tome-1.1" });
  expect(m.attestation).toBeUndefined();
  expect(row.metadata_root).toBe(metadataRoot(m));
  expect(row.seq).toBe(0);
  expect(row.source_record_id).toBe(sourceRecordId("idea", `idea-1-${stamp}`));
  const text = JSON.stringify(m) + row.source_record_id;
  expect(text).not.toContain(alice);
  expect(text).not.toContain(`rc_a_${stamp}`);
  expect(text).not.toContain(`idea-1-${stamp}`);
  // registering the same record again gives the same receipt
  const again = (await issue(alice, "idea-1"))!;
  expect(again).toMatchObject({ id: r.id, created: false, metadataRoot: r.metadataRoot });
  const ev = await q<any>("select seq, reason, prev_metadata_root, metadata_root from receipt_events where receipt_id = $1", [r.id]);
  expect(ev).toEqual([{ seq: 0, reason: "registered", prev_metadata_root: null, metadata_root: row.metadata_root }]);
});

test("fields that could carry something private are refused", async () => {
  await expect(issueReceipt({ kind: "idea", recordId: `bad-${stamp}`, contentSha256: hash("bad"), sizeBytes: 1, userId: alice, payload: { thesis: "long BTC" } })).rejects.toThrow(/not a public field/);
  await expect(issueReceipt({ kind: "trade", recordId: `bad2-${stamp}`, contentSha256: hash("bad2"), sizeBytes: 1, userId: alice, payload: { address: "0xabc" } })).rejects.toThrow(/not a public field/);
  await expect(issueReceipt({ kind: "trade", recordId: `bad3-${stamp}`, contentSha256: "nope", sizeBytes: 1, userId: alice })).rejects.toThrow(/sha256/);
});

test("an activity receipt carries only which parts the batch had: no URL, pair or coordinate", async () => {
  const r = await issueReceipt({ kind: "activity", recordId: `act-${stamp}`, contentSha256: hash("act"), sizeBytes: 900, userId: alice, payload: { source: "extension", pointer: true, research: true } });
  expect(r?.created).toBe(true);
  const row = await one<{ kind: string; metadata: any }>("select kind, metadata from data_receipts where id = $1", [r!.id]);
  expect(row!.kind).toBe("activity");
  expect(row!.metadata.provider_payload).toEqual({ kind: "activity", schema: "tome-activity-v1", source: "extension", pointer: true, research: true });
  for (const [i, bad] of [{ url: "https://app.hyperliquid.xyz/trade" }, { origin: "https://x.y" }, { pairs: "BTC/USDC" }, { x: 0.5 }, { title: "BTC" }].entries())
    await expect(issueReceipt({ kind: "activity", recordId: `actbad${i}-${stamp}`, contentSha256: hash(`actbad${i}`), sizeBytes: 1, userId: alice, payload: bad })).rejects.toThrow(/not a public field/);
});

test("the legal entity and terms links appear once the owner sets them", async () => {
  const [legal, base] = [await config("receipts.legal_entity"), await config("receipts.public_base")];
  try {
    await setConfig("receipts.legal_entity", "Example Entity", null);
    await setConfig("receipts.public_base", "https://api.example.test/", null);
    const m = (await buildReceipt({ kind: "idea", sourceRecordId: sourceRecordId("idea", "y"), contentSha256: hash("y"), sizeBytes: 5, userId: alice, occurredAt: new Date() }))!;
    expect(m.app).toEqual({ platform_name: "tome", legal_entity: "Example Entity" });
    expect(m.contributor.consent.tos_uri).toBe("https://api.example.test/api/terms/tos/draft-1");
    expect(m.contributor.consent.privacy_policy_uri).toBe("https://api.example.test/api/terms/privacy/draft-1");
  } finally {
    await setConfig("receipts.legal_entity", legal, null);
    await setConfig("receipts.public_base", base, null);
  }
});

test("updates chain by the previous root and carry the full state", async () => {
  const r = (await issue(alice, "idea-chain"))!;
  const u1 = (await updateReceipt(r.id, "payment_credited", { at: new Date("2026-11-10T10:00:00Z") }))!;
  expect(u1.seq).toBe(1);
  const u2 = (await updateReceipt(r.id, "corrected", { patch: { sizeBytes: 121 } }))!;
  expect(u2.seq).toBe(2);
  expect(await updateReceipt(r.id, "corrected", { patch: { sizeBytes: 121 } })).toBeNull(); // nothing changed, no event
  const ev = await q<any>("select seq, reason, prev_metadata_root, metadata_root, metadata from receipt_events where receipt_id = $1 order by seq", [r.id]);
  expect(ev.map((e) => e.reason)).toEqual(["registered", "payment_credited", "corrected"]);
  for (let i = 1; i < ev.length; i++) expect(ev[i].prev_metadata_root).toBe(ev[i - 1].metadata_root);
  for (const e of ev) {
    expect(e.metadata_root).toBe(metadataRoot(e.metadata));
    // full state every time, never a patch
    expect(e.metadata.file.content_sha256).toBe(`sha256:${hash("idea-chain")}`);
    expect(e.metadata.contributor.consent.tos_version).toBe("draft-1");
    expect(e.metadata.timestamps.originated_at).toBe(ev[0].metadata.timestamps.originated_at);
  }
  expect(ev[1].metadata.timestamps.payment_credited_at).toBe("2026-11-10T10:00:00Z");
  expect(JSON.stringify(ev[1].metadata)).not.toMatch(/amount|usd|lamports/i);
  expect(ev[2].metadata.file.size_bytes).toBe(121);
  expect(ev[2].metadata.timestamps.payment_credited_at).toBe("2026-11-10T10:00:00Z");
  const row = await one<any>("select seq, metadata_root from data_receipts where id = $1", [r.id]);
  expect(row).toEqual({ seq: 2, metadata_root: ev[2].metadata_root });
});

test("a payment credit is stamped once, for the owner of the receipt only", async () => {
  const rec = `idea-pay-${stamp}`;
  const r = (await issueReceipt({ kind: "idea", recordId: rec, contentSha256: hash("pay"), sizeBytes: 9, userId: alice }))!;
  expect(await creditPayment("idea", rec, bob)).toBe(false);
  expect(await creditPayment("idea", rec, alice)).toBe(true);
  expect(await creditPayment("idea", rec, alice)).toBe(false);
  expect(await creditPayment("idea", "no-such-record", alice)).toBe(false);
  expect((await one<any>("select seq from data_receipts where id = $1", [r.id])).seq).toBe(1);
});

test("a receipt takes 100 updates and no more", async () => {
  expect(await config("receipts.max_updates")).toBe(100);
  const r = (await issue(alice, "idea-cap"))!;
  for (let i = 1; i <= 100; i++) expect((await updateReceipt(r.id, "corrected", { patch: { sizeBytes: 1000 + i } }))!.seq).toBe(i);
  await expect(updateReceipt(r.id, "corrected", { patch: { sizeBytes: 5000 } })).rejects.toBeInstanceOf(ReceiptCapError);
  await expect(updateReceipt(r.id, "consent_withdrawn")).rejects.toBeInstanceOf(ReceiptCapError);
  expect((await one<any>("select count(*)::int as n from receipt_events where receipt_id = $1", [r.id])).n).toBe(101);
  // the config value can lower the cap but never lift it above Trace's 100
  await setConfig("receipts.max_updates", 500, null);
  try { await expect(updateReceipt(r.id, "corrected", { patch: { sizeBytes: 5000 } })).rejects.toBeInstanceOf(ReceiptCapError); } finally { await setConfig("receipts.max_updates", 100, null); }
});

test("withdrawing marks every receipt, switches the flags off and blocks new receipts", async () => {
  await accept(bob);
  const chat = (await one<{ id: string }>("insert into chats (user_id, train) values ($1, true) returning id", [bob]))!.id;
  const a = (await issue(bob, "b-idea-1"))!, b = (await issue(bob, "b-trade-1", "trade"))!, c = (await issue(bob, "b-idea-2"))!;
  const mine = (await issue(alice, "a-untouched"))!;
  const w = await withdrawConsent(bob);
  expect(w.receipts).toBe(3);
  for (const id of [a.id, b.id, c.id]) {
    const row = await one<any>("select seq, metadata, metadata_root from data_receipts where id = $1", [id]);
    expect(row.seq).toBe(1);
    expect(row.metadata.provider_payload.consent_withdrawn_at).toMatch(/Z$/);
    expect(row.metadata.provider_payload.reason).toBe("consent_withdrawn");
    const ev = await one<any>("select reason, prev_metadata_root, metadata_root from receipt_events where receipt_id = $1 and seq = 1", [id]);
    expect(ev.reason).toBe("consent_withdrawn");
    expect(ev.metadata_root).toBe(row.metadata_root);
  }
  expect((await one<any>("select seq from data_receipts where id = $1", [mine.id])).seq).toBe(0); // another user's receipt is untouched
  expect(await one<any>("select training_opt_in, teach_opt_in from users where id = $1", [bob])).toEqual({ training_opt_in: false, teach_opt_in: false });
  expect((await one<any>("select train from chats where id = $1", [chat])).train).toBe(false);
  expect(await issue(bob, "b-after-withdraw")).toBeNull();
  await expect(withdrawConsent(bob)).rejects.toBeInstanceOf(ConsentError);
  const s = await consentState(bob);
  expect(s.current).toBe(false);
  expect(s.consent!.active).toBe(false);
  expect(s.consent!.withdrawn_at).not.toBeNull();
  expect(await reconcileWithdrawals()).toBe(0);
});

test("a withdrawal that was cut short is finished by the loop's safety net", async () => {
  await accept(carol);
  const r = (await issue(carol, "c-idea-1"))!;
  // the consent was stamped but the process died before the receipts were marked
  await q("update consents set withdrawn_at = now() where user_id = $1 and withdrawn_at is null", [carol]);
  expect(await reconcileWithdrawals()).toBeGreaterThanOrEqual(1);
  expect((await one<any>("select metadata from data_receipts where id = $1", [r.id])).metadata.provider_payload.consent_withdrawn_at).toBeTruthy();
});

test("the solana anchor writes one memo per batch and keeps a working merkle path per receipt", async () => {
  const ids = [(await issue(alice, "anchor-1"))!.id, (await issue(alice, "anchor-2"))!.id, (await issue(alice, "anchor-3", "trade"))!.id];
  await updateReceipt(ids[0]!, "payment_credited");
  const memos: string[] = [];
  const fake = solanaAnchor(async (text) => { memos.push(text); return { tx: `fakesig${crypto.randomBytes(6).toString("hex")}`, slot: 1 }; });
  const run = await anchorPending([fake], () => {}, ids);
  expect(run).toHaveLength(1);
  expect(run[0]).toMatchObject({ anchor: "solana", pending: 4, anchored: 4 });
  expect(memos).toHaveLength(1);
  const [prefix, batch, root] = memos[0]!.split(":");
  expect(prefix).toBe("tome-receipts");
  const b = await one<any>("select root, leaves, ref, network from receipt_batches where batch = $1", [batch]);
  expect(b.root).toBe(root);
  expect(b.network).toBe("devnet");
  expect(b.leaves).toHaveLength(4);
  const rows = await q<any>("select a.seq, a.ref, a.batch, a.proof, e.metadata_root from receipt_anchors a join receipt_events e on e.receipt_id = a.receipt_id and e.seq = a.seq where a.receipt_id = any($1) and a.anchor = 'solana'", [ids]);
  expect(rows).toHaveLength(4);
  for (const r of rows) {
    expect(r.batch).toBe(batch);
    expect(r.proof.root).toBe(root);
    expect(r.proof.memo).toBe(memos[0]);
    expect(r.proof.leaf).toBe(r.metadata_root.slice(7));
    expect(verifySolanaProof(r.metadata_root, r.proof)).toBe(true);
    expect(verifySolanaProof(metadataRoot({ not: "this receipt" }), r.proof)).toBe(false);
  }
  expect(await pendingFor("solana", 100, ids)).toHaveLength(0);
  expect(await anchorPending([fake], () => {}, ids)).toHaveLength(0); // nothing is anchored twice
  // a failed memo leaves the states pending, to be tried again
  const late = (await issue(alice, "anchor-late"))!.id;
  const broken = solanaAnchor(async () => { throw new Error("rpc down"); });
  expect((await anchorPending([broken], () => {}, [late]))[0]).toMatchObject({ anchored: 0, error: "rpc down" });
  expect(await pendingFor("solana", 100, [late])).toHaveLength(1);
  expect((await anchorPending([fake], () => {}, [late]))[0]!.anchored).toBe(1);
});

test("receipt anchors refuse any network but devnet", async () => {
  const id = (await issue(alice, "anchor-mainnet"))!.id;
  await setConfig("sol.services_network", "mainnet-beta", null);
  try {
    const sent: string[] = [];
    const run = await anchorPending([solanaAnchor(async (t) => { sent.push(t); return { tx: "x", slot: 1 }; })], () => {}, [id]);
    expect(run[0]!.error).toMatch(/devnet only/);
    expect(sent).toHaveLength(0);
  } finally { await setConfig("sol.services_network", "devnet", null); }
  expect(await pendingFor("solana", 10, [id])).toHaveLength(1);
});

// ---- Trace: a local stand-in that implements the documented request and reply shapes

interface Seen { method: string; path: string; headers: http.IncomingHttpHeaders; body: any }
function mockTrace() {
  const seen: Seen[] = [];
  const records = new Map<string, { dataId: string; body: string }>();
  const updates = new Map<string, string>();
  let failNext = 0;
  const server = http.createServer(async (req, res) => {
    let s = "";
    for await (const c of req) s += c;
    const body = s ? JSON.parse(s) : null;
    seen.push({ method: req.method!, path: req.url!, headers: req.headers, body });
    const reply = (code: number, j: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(j)); };
    if (failNext > 0) { failNext--; return reply(503, { error: "unavailable" }); }
    if (req.headers["x-api-key"] !== "good-key" || req.headers["x-provider"] !== "tome") return reply(403, { error: "forbidden" });
    if (req.method === "PUT" && req.url === "/webhook/v1/data-audit/provider-policy") {
      if (!body?.tos?.version || !body?.tos?.hash || !body?.tos?.uri || !body?.privacy_policy?.version || !body?.privacy_policy?.hash || !body?.privacy_policy?.uri) return reply(400, { error: "bad policy" });
      return reply(200, { ok: true });
    }
    if (!req.headers["x-batch-id"]) return reply(400, { error: "missing X-Batch-Id" });
    if (req.headers["x-ingestion-source"] !== undefined && req.headers["x-ingestion-source"] !== "backlog") return reply(400, { error: "bad ingestion source" });
    if (req.method === "POST" && req.url === "/webhook/v1/data-audit/records:batch") {
      if (!Array.isArray(body)) return reply(400, { error: "array expected" });
      const items: { source_record_id: string; data_id: string; status: string }[] = [];
      for (const it of body) {
        if (!it.source_record_id || Buffer.byteLength(it.source_record_id) > 512 || !/^sha256:[0-9a-f]{64}$/.test(it.initial_metadata_root) || !it.initial_metadata_json?.file?.content_sha256 || !it.occurred_at) return reply(400, { error: "bad record" });
        const text = JSON.stringify([it.initial_metadata_root, it.initial_metadata_json]);
        const had = records.get(it.source_record_id);
        if (!had) { const dataId = crypto.randomUUID(); records.set(it.source_record_id, { dataId, body: text }); items.push({ source_record_id: it.source_record_id, data_id: dataId, status: "accepted" }); }
        else items.push({ source_record_id: it.source_record_id, data_id: had.dataId, status: had.body === text ? "duplicate" : "conflict" });
      }
      const n = (st: string) => items.filter((i) => i.status === st).length;
      const code = n("conflict") ? 409 : n("accepted") ? 202 : 200;
      return reply(code, { request_id: crypto.randomUUID(), provider: "tome", batch_id: req.headers["x-batch-id"], format: "json", kind: "records", records: items.length, accepted: n("accepted"), duplicates: n("duplicate"), conflicts: n("conflict"), messages: n("accepted"), items });
    }
    if (req.method === "POST" && req.url === "/webhook/v1/data-audit/metadata-updates:batch") {
      if (!Array.isArray(body)) return reply(400, { error: "array expected" });
      let conflict = false;
      for (const it of body) {
        if (!/^[0-9a-f-]{36}$/.test(it.data_id) || !(it.seq >= 1 && it.seq <= 100) || !/^sha256:[0-9a-f]{64}$/.test(it.prev_metadata_root) || !/^sha256:[0-9a-f]{64}$/.test(it.metadata_root) || !it.metadata_json?.file?.content_sha256 || !it.occurred_at) return reply(400, { error: "bad update" });
        const k = `${it.data_id}:${it.seq}`, text = JSON.stringify([it.metadata_root, it.metadata_json]);
        if (updates.has(k) && updates.get(k) !== text) conflict = true; else updates.set(k, text);
      }
      // the documented page gives no reply body for updates; the stand-in answers with the status alone
      return reply(conflict ? 409 : 202, { request_id: crypto.randomUUID() });
    }
    reply(404, { error: "not found" });
  });
  return { server, seen, records, updates, failNext: (n: number) => { failNext = n; } };
}

let mock: ReturnType<typeof mockTrace>;
let traceBase = "";
beforeAll(async () => {
  mock = mockTrace();
  await new Promise<void>((r) => mock.server.listen(0, "127.0.0.1", r));
  traceBase = `http://127.0.0.1:${(mock.server.address() as AddressInfo).port}`;
});
afterAll(async () => { await new Promise((r) => mock.server.close(r)); });

test("trace anchor: registers, then sends updates with the data_id it was given", async () => {
  const logs: string[] = [];
  const trace = traceAnchor({ base: traceBase, provider: "tome", apiKey: "good-key", retryMs: 5, log: (s) => logs.push(s) });
  const ids = [(await issue(alice, "trace-1"))!.id, (await issue(alice, "trace-2", "trade"))!.id];
  const run = await anchorPending([trace], () => {}, ids);
  expect(run[0]).toMatchObject({ anchor: "trace", pending: 2, anchored: 2 });
  const reg = mock.seen.find((s) => s.path.endsWith("records:batch"))!;
  expect(reg.headers["x-api-key"]).toBe("good-key");
  expect(reg.headers["x-provider"]).toBe("tome");
  expect(reg.headers["x-batch-id"]).toMatch(/^tome-records-\d+$/);
  expect(reg.headers["x-ingestion-source"]).toBeUndefined();
  expect(reg.body).toHaveLength(2);
  for (const it of reg.body) {
    expect(Object.keys(it).sort()).toEqual(["initial_metadata_json", "initial_metadata_root", "occurred_at", "source_record_id"]);
    expect(it.initial_metadata_root).toBe(metadataRoot(it.initial_metadata_json));
    expect(it.initial_metadata_json.schema_version).toBe("trace-v1.0");
    expect(it.initial_metadata_json.timestamps.originated_at).toBe(it.occurred_at);
    expect(JSON.stringify(it)).not.toContain(alice);
  }
  const anchors = await q<any>("select receipt_id, seq, ref, proof from receipt_anchors where anchor = 'trace' and receipt_id = any($1)", [ids]);
  expect(anchors).toHaveLength(2);
  for (const a of anchors) { expect(a.ref).toMatch(/^[0-9a-f-]{36}$/); expect(a.proof).toEqual({ status: "accepted" }); }
  // the provider policy was not sent: there is no public address for the terms links yet, and that is said once
  expect(mock.seen.some((s) => s.method === "PUT")).toBe(false);
  expect(logs.filter((l) => /provider policy/.test(l))).toHaveLength(1);

  // an update in a later batch uses the data_id from the registration, with the chain intact
  await updateReceipt(ids[0]!, "payment_credited");
  await updateReceipt(ids[0]!, "consent_withdrawn");
  expect((await anchorPending([trace], () => {}, ids))[0]).toMatchObject({ pending: 2, anchored: 2 });
  const up = mock.seen.find((s) => s.path.endsWith("metadata-updates:batch"))!;
  expect(up.headers["x-batch-id"]).toMatch(/^tome-metadata-\d+$/);
  expect(up.body.map((u: any) => u.seq)).toEqual([1, 2]);
  const dataId = anchors.find((a) => a.receipt_id === ids[0])!.ref;
  for (const u of up.body) {
    expect(Object.keys(u).sort()).toEqual(["data_id", "metadata_json", "metadata_root", "occurred_at", "prev_metadata_root", "seq"]);
    expect(u.data_id).toBe(dataId);
    expect(u.metadata_root).toBe(metadataRoot(u.metadata_json));
    expect(u.metadata_json.file.content_sha256).toBe(`sha256:${hash("trace-1")}`); // full state, not a patch
  }
  expect(up.body[0].prev_metadata_root).toBe(reg.body.find((r: any) => r.source_record_id === sourceRecordId("idea", `trace-1-${stamp}`)).initial_metadata_root);
  expect(up.body[1].prev_metadata_root).toBe(up.body[0].metadata_root);
  expect(await pendingFor("trace", 100, ids)).toHaveLength(0);
});

test("trace anchor: a registration and its update in one batch, and the provider policy when there is a public address", async () => {
  const trace = traceAnchor({ base: traceBase, provider: "tome", apiKey: "good-key", retryMs: 5, publicBase: "https://api.example.test" });
  const id = (await issue(alice, "trace-both"))!.id;
  await updateReceipt(id, "payment_credited");
  const before = mock.seen.length;
  expect((await anchorPending([trace], () => {}, [id]))[0]).toMatchObject({ pending: 2, anchored: 2 });
  const calls = mock.seen.slice(before);
  expect(calls.map((c) => `${c.method} ${c.path.split("/").pop()}`)).toEqual(["PUT provider-policy", "POST records:batch", "POST metadata-updates:batch"]);
  const t = await activeTerms();
  expect(calls[0]!.body.tos).toMatchObject({ version: "draft-1", hash: t.tos.hash, uri: "https://api.example.test/api/terms/tos/draft-1" });
  expect(calls[0]!.body.privacy_policy).toMatchObject({ version: "draft-1", hash: t.privacy.hash, uri: "https://api.example.test/api/terms/privacy/draft-1" });
  expect(calls[0]!.headers["x-batch-id"]).toBeUndefined();
});

test("trace anchor: duplicate, conflict, 403 and a passing outage", async () => {
  const trace = traceAnchor({ base: traceBase, provider: "tome", apiKey: "good-key", retryMs: 5 });
  // duplicate: the anchor row was lost, the same registration is sent again and comes back with the same data_id
  const dup = (await issue(alice, "trace-dup"))!.id;
  await anchorPending([trace], () => {}, [dup]);
  const first = await one<any>("delete from receipt_anchors where receipt_id = $1 and anchor = 'trace' returning ref", [dup]);
  await anchorPending([trace], () => {}, [dup]);
  const second = await one<any>("select ref, proof from receipt_anchors where receipt_id = $1 and anchor = 'trace'", [dup]);
  expect(second.ref).toBe(first.ref);
  expect(second.proof).toEqual({ status: "duplicate" });

  // conflict: Trace already holds different initial metadata for this record id
  const con = (await issue(alice, "trace-conflict"))!;
  mock.records.set(con.sourceRecordId, { dataId: crypto.randomUUID(), body: "something else" });
  const logs: string[] = [];
  const noisy = traceAnchor({ base: traceBase, provider: "tome", apiKey: "good-key", retryMs: 5, log: (s) => logs.push(s) });
  const ok = (await issue(alice, "trace-beside-conflict"))!.id;
  expect((await anchorPending([noisy], () => {}, [con.id, ok]))[0]).toMatchObject({ pending: 2, anchored: 2 });
  expect((await one<any>("select proof from receipt_anchors where receipt_id = $1 and anchor = 'trace'", [con.id])).proof).toEqual({ status: "conflict" });
  expect((await one<any>("select proof from receipt_anchors where receipt_id = $1 and anchor = 'trace'", [ok])).proof).toEqual({ status: "accepted" }); // the rest of the batch still went in
  expect(logs.some((l) => /conflict/.test(l))).toBe(true);

  // an update that conflicts (the same seq with other content was already there)
  const upc = (await issue(alice, "trace-update-conflict"))!.id;
  await anchorPending([trace], () => {}, [upc]);
  const dataId = (await one<any>("select ref from receipt_anchors where receipt_id = $1 and anchor = 'trace'", [upc])).ref;
  mock.updates.set(`${dataId}:1`, "other content");
  await updateReceipt(upc, "payment_credited");
  await anchorPending([trace], () => {}, [upc]);
  expect((await one<any>("select proof from receipt_anchors where receipt_id = $1 and anchor = 'trace' and seq = 1", [upc])).proof).toEqual({ status: "conflict" });

  // 403: the key is not allowed for this provider. Nothing is anchored and the states stay pending.
  const denied = traceAnchor({ base: traceBase, provider: "tome", apiKey: "wrong-key", retryMs: 5 });
  const d = (await issue(alice, "trace-403"))!.id;
  const run = await anchorPending([denied], () => {}, [d]);
  expect(run[0]).toMatchObject({ anchored: 0 });
  expect(run[0]!.error).toMatch(/403/);
  expect(run[0]!.error).not.toContain("wrong-key");
  expect(await pendingFor("trace", 10, [d])).toHaveLength(1);
  expect((await one<any>("select error from receipt_batches where anchor = 'trace' and error is not null order by batch desc limit 1")).error).toMatch(/403/);

  // a short outage (503) is retried with the same batch id and then succeeds
  mock.failNext(2);
  const before = mock.seen.length;
  expect((await anchorPending([trace], () => {}, [d]))[0]).toMatchObject({ anchored: 1 });
  const tries = mock.seen.slice(before);
  expect(tries).toHaveLength(3);
  expect(new Set(tries.map((t) => t.headers["x-batch-id"])).size).toBe(1);
  expect(new Set(tries.map((t) => JSON.stringify(t.body))).size).toBe(1);
  // an outage that does not pass gives up without anchoring
  mock.failNext(10);
  const e = (await issue(alice, "trace-down"))!.id;
  expect((await anchorPending([trace], () => {}, [e]))[0]!.error).toMatch(/unavailable/);
  mock.failNext(0);
  expect(new TraceError(403, "x")).toBeInstanceOf(Error);
});

test("trace is skipped, and says so once, until there is a key file and a provider name", async () => {
  const logs: string[] = [];
  const cur = await config("receipts.anchors");
  await setConfig("receipts.anchors", ["solana", "trace"], null);
  try {
    expect((await enabledAnchors((s) => logs.push(s))).map((a) => a.name)).toEqual(["solana"]);
    expect((await enabledAnchors((s) => logs.push(s))).map((a) => a.name)).toEqual(["solana"]);
    expect(logs.filter((l) => /trace anchor skipped/.test(l))).toHaveLength(1);
    expect(logs[0]).toMatch(/DATA Foundation/);
  } finally { await setConfig("receipts.anchors", cur, null); }
  expect((await enabledAnchors()).map((a) => a.name)).toEqual(["solana"]);
});

test("verify finds a receipt by content hash or by any of its roots, and gives away nothing private", async () => {
  const r = (await issue(alice, "verify-1"))!;
  await updateReceipt(r.id, "payment_credited");
  const fake = solanaAnchor(async () => ({ tx: `fakesig${crypto.randomBytes(6).toString("hex")}`, slot: 1 }));
  await anchorPending([fake], () => {}, [r.id]);
  const latest = (await one<any>("select metadata_root from data_receipts where id = $1", [r.id])).metadata_root;
  const res = await verifyHashes([hash("verify-1"), `sha256:${hash("verify-1").toUpperCase()}`, r.metadataRoot, latest, hash("never-registered"), "not a hash"]);
  expect(res.map((x) => x.found)).toEqual([true, true, true, true, false, false]);
  expect(res.map((x) => x.matched)).toEqual(["content", "content", "metadata_root", "metadata_root", null, null]);
  expect(res[5]!.error).toMatch(/sha256/);
  const rec = res[0]!.receipts[0]!;
  expect(rec).toMatchObject({ kind: "idea", anon_id: anonId(alice), content_sha256: hash("verify-1"), metadata_root: latest, withdrawn: false });
  expect(rec.consent).toMatchObject({ tos_version: "draft-1", privacy_policy_version: "draft-1" });
  expect(rec.events.map((e) => [e.seq, e.reason])).toEqual([[0, "registered"], [1, "payment_credited"]]);
  expect(rec.anchors).toHaveLength(2);
  expect(rec.anchors[0]!.explorer_url).toBe(`https://explorer.solana.com/tx/${rec.anchors[0]!.ref}?cluster=devnet`);
  expect(verifySolanaProof(rec.events[0]!.metadata_root, rec.anchors[0]!.proof as any)).toBe(true);
  const text = JSON.stringify(res);
  expect(text).not.toContain(alice);
  expect(text).not.toContain(`rc_a_${stamp}`);
  expect(text).not.toContain(r.id);
  expect(text).not.toContain(`verify-1-${stamp}`);
  expect(text).not.toMatch(/user_id|username|source_record_id/);
});

test("my receipts: paged, newest first, with counts by kind and where each is anchored", async () => {
  const all = await listReceipts(alice, { limit: 200 });
  const n = (await one<any>("select count(*)::int as n from data_receipts where user_id = $1", [alice])).n;
  expect(all.total).toBe(n);
  expect(all.receipts).toHaveLength(n);
  expect(Object.values(all.counts).reduce((a, b) => a + b, 0)).toBe(n);
  expect(all.counts.trade).toBeGreaterThanOrEqual(2);
  const p1 = await listReceipts(alice, { limit: 3 });
  expect(p1.receipts).toHaveLength(3);
  expect(p1.next).not.toBeNull();
  const p2 = await listReceipts(alice, { limit: 3, before: new Date(p1.next!).toISOString() });
  expect(p2.receipts.some((r) => p1.receipts.some((x) => x.id === r.id))).toBe(false);
  const anchored = all.receipts.find((r) => r.anchors.some((a) => a.anchor === "solana"))!;
  expect(anchored.anchors[0]!.explorer_url).toMatch(/explorer\.solana\.com/);
  expect((await listReceipts(bob, { limit: 200 })).receipts.every((r) => r.withdrawn)).toBe(true);
  expect(JSON.stringify(all)).not.toContain(alice);
});

// One real memo on Solana devnet, as the ideas commit test does (services/ideas/test/pipeline.it.test.ts),
// when the devnet key that pays for memos is on this machine.
test.skipIf(!commitKeyAvailable())("a receipt is anchored on Solana devnet end to end", async () => {
  const r = (await issue(alice, "devnet-1"))!;
  const other = (await issue(alice, "devnet-2", "trade"))!;
  const run = await anchorPending([solanaAnchor()], () => {}, [r.id, other.id]);
  expect(run[0]!.error).toBeUndefined();
  expect(run[0]).toMatchObject({ anchor: "solana", anchored: 2 });
  const a = await one<any>("select ref, batch, proof from receipt_anchors where receipt_id = $1 and anchor = 'solana'", [r.id]);
  expect(a.ref).toMatch(/^[1-9A-HJ-NP-Za-km-z]{60,90}$/);
  // read the memo back from the chain and check the receipt against it
  const tx = await commitConnection().getTransaction(a.ref, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  const onChain = (tx?.meta?.logMessages ?? []).join("\n");
  expect(onChain).toContain(`tome-receipts:${a.batch}:${a.proof.root}`);
  expect(verifySolanaProof(r.metadataRoot, a.proof)).toBe(true);
  const v = await verifyHashes([hash("devnet-1")]);
  expect(v[0]!.receipts[0]!.anchors[0]).toMatchObject({ anchor: "solana", ref: a.ref });
});
