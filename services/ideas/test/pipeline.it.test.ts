// Integration: real Postgres (tome_test), live Hyperliquid prices, the real judge panel (OpenRouter),
// a real devnet memo. Run: TOME_DATABASE_URL=postgres:///tome_test pnpm --filter @tome/ideas test
import { test, expect, beforeAll, afterAll } from "vitest";
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { acceptConsent, activeTerms, sourceRecordId, anonId, metadataRoot } from "@tome/receipts";
import { q, one, db } from "@tome/db";
import { market } from "@tome/signals";
import { sanitize, manifest } from "@tome/model";
import { createIdea, scoreIdea, findIdeas, resolvePaperTrades, commitBatch, transcriptOf, rebuildBetas, betasFor } from "../src/index.ts";

// receipts use a throwaway id secret in tests, never the real one in ~/.config/tome
process.env.TOME_RECEIPT_SECRET_FILE ??= path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tome-receipts-")), "receipt-secret");

let a = "", b = "", chat = "", ideaId = "", transcript = "", inval = 0;

beforeAll(async () => {
  if (!process.env.TOME_DATABASE_URL?.endsWith("tome_test")) throw new Error("set TOME_DATABASE_URL=postgres:///tome_test");
  execSync("node --experimental-strip-types ../../packages/db/src/migrate.ts", { env: process.env, stdio: "ignore" });
  // hermetic: ideas from earlier runs must not be visible to this run's dedupe (test database only, checked above)
  await q("update ideas set visibility = 'private'");
  a = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`ia${Date.now()}`]))!.id;
  b = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`ib${Date.now()}`]))!.id;
  chat = (await one<{ id: string }>("insert into chats (user_id, train) values ($1, true) returning id", [a]))!.id;
  const mu = await market.perp("xyz:MU");
  inval = Math.round((mu.mid ?? mu.mark) * 1.08);
  const text = `I think AI capex is slowing. Hyperscalers are guiding flat and memory makers like MU ran up on HBM demand, so HBM orders get cut first when capex flattens. Short xyz:MU for 2 weeks, out if it trades above ${inval}.`;
  await q("insert into messages (chat_id, role, content) values ($1,'user',$2)", [chat, JSON.stringify([{ type: "text", text }])]);
  transcript = transcriptOf([{ role: "user", content: [{ type: "text", text }] }]);
}, 60_000);
afterAll(async () => { await db().end(); });

const raw = (thesis: string) => ({
  title: "Short MU as AI capex flattens", thesis,
  mechanism: [{ cause: "hyperscalers guide capex flat", effect: "HBM orders are cut first" }, { cause: "MU ran up on HBM demand", effect: "MU reprices lower" }],
  catalysts: [{ desc: "hyperscaler capex guidance", type: "earnings" }],
  instruments: [{ venue: "hyperliquid", symbol: "xyz:MU" }],
  direction: "short", horizonHours: 336, invalidationPrice: 0, confidence: 0.6, confidenceStated: false, abstraction: "trade",
});

test("an idea is stored, judged by three models, scored and paper traded at a live price", async () => {
  const s = sanitize({ ...raw("AI capex slowing hits memory makers like MU first through HBM order cuts"), invalidationPrice: inval }, transcript);
  expect("idea" in s).toBe(true);
  if (!("idea" in s)) return;
  const r = await createIdea({ authorId: a, chatId: chat, title: s.title, idea: s.idea, source: "saved" });
  expect(r.status).toBe("scoring");
  ideaId = r.id;
  await scoreIdea(ideaId);
  const idea = await one<any>("select * from ideas where id = $1", [ideaId]);
  expect(idea.error).toBeNull();
  expect(idea.status).toBe("scored");
  expect(Number(idea.q)).toBeGreaterThan(0);
  expect(idea.s).not.toBeNull();
  expect(idea.model_version).toBe(manifest().version);
  const judges = await q("select * from judge_scores where idea_id = $1", [ideaId]);
  expect(judges.length).toBe(3);
  expect(judges.filter((j: any) => j.items).length).toBeGreaterThanOrEqual(2);
  const pt = await one<any>("select * from paper_trades where idea_id = $1", [ideaId]);
  const mu = await market.perp("xyz:MU");
  expect(Math.abs(Number(pt.entry_px) / (mu.mid ?? mu.mark) - 1)).toBeLessThan(0.02);
  expect(Number(pt.stop_px)).toBe(inval);
  expect(pt.bench_market).toBe("xyz:SP500");
}, 240_000);

test("a near copy merges into the earlier idea instead of earning its own score", async () => {
  const s = sanitize({ ...raw("AI capex slowing hits memory makers such as MU first through HBM order cuts"), invalidationPrice: inval }, transcript);
  if (!("idea" in s)) throw new Error(s.error);
  const r = await createIdea({ authorId: b, chatId: null, title: s.title, idea: s.idea, source: "saved" });
  // b cannot see a's private idea, so it is NOT merged into it (no leaking private ideas through dedupe)
  expect(r.status).toBe("scoring");
  await q("delete from ideas where id = $1", [r.id]);
  await q("update ideas set visibility = 'public' where id = $1", [ideaId]);
  const r2 = await createIdea({ authorId: b, chatId: null, title: s.title, idea: { ...s.idea, thesis: s.idea.thesis + "." }, source: "saved" });
  expect(r2.status).toBe("merged");
  expect(r2.mergedInto).toBe(ideaId);
}, 120_000);

test("an exact copy of someone else's private idea is stored as the copier's own, never returned", async () => {
  const mine = await one<any>("select body, title from ideas where id = $1", [ideaId]);
  await q("update ideas set visibility = 'private' where id = $1", [ideaId]);
  const r = await createIdea({ authorId: b, chatId: null, title: mine.title, idea: mine.body, source: "saved" });
  expect(r.id).not.toBe(ideaId);
  expect(r.mergedInto).toBeUndefined();
  await q("delete from idea_parents where child = $1", [r.id]);
  await q("delete from ideas where id = $1", [r.id]);
  await q("update ideas set visibility = 'public' where id = $1", [ideaId]);
  const r2 = await createIdea({ authorId: b, chatId: null, title: mine.title, idea: mine.body, source: "saved" });
  expect(r2.status).toBe("merged");
  expect(r2.mergedInto).toBe(ideaId);
}, 120_000);

test("find_ideas shows private ideas only to their author", async () => {
  await q("update ideas set visibility = 'private' where id = $1", [ideaId]);
  expect((await findIdeas(a, "memory chip stocks and AI spending")).some((x) => x.id === ideaId)).toBe(true);
  expect((await findIdeas(b, "memory chip stocks and AI spending")).some((x) => x.id === ideaId)).toBe(false);
  await q("update ideas set visibility = 'public' where id = $1", [ideaId]);
  expect((await findIdeas(b, "memory chip stocks and AI spending")).some((x) => x.id === ideaId)).toBe(true);
  expect((await findIdeas(b, "wheat harvest weather in Kansas")).some((x) => x.id === ideaId)).toBe(false);
}, 120_000);

test("idea hashes are committed to a devnet memo", async () => {
  const r = await commitBatch();
  expect(r).not.toBeNull();
  expect(r!.tx).toMatch(/^[1-9A-HJ-NP-Za-km-z]{60,90}$/);
  const idea = await one<any>("select commit_batch from ideas where id = $1", [ideaId]);
  expect(idea.commit_batch).toBe(r!.batch);
}, 120_000);

test("at the horizon the paper trade closes, scores P and rates the author", async () => {
  const pt = await one<any>("select horizon_at from paper_trades where idea_id = $1", [ideaId]);
  const n = await resolvePaperTrades(new Date(new Date(pt.horizon_at).getTime() + 1000));
  expect(n).toBeGreaterThanOrEqual(1);
  const done = await one<any>("select * from paper_trades where idea_id = $1", [ideaId]);
  expect(done.exit_reason).toBe("horizon");
  expect(Number(done.p)).toBeGreaterThan(0);
  const idea = await one<any>("select p, s from ideas where id = $1", [ideaId]);
  expect(Number(idea.p)).toBeCloseTo(Number(done.p), 1);
  const rating = await one<any>("select n from author_ratings where user_id = $1", [a]);
  expect(rating.n).toBe(1);
}, 60_000);

test("catalyst betas come from real candles around official dates", async () => {
  await rebuildBetas(["ETH"], () => {});
  const m = await betasFor("macro_print", ["ETH"], 4);
  expect(m.get("ETH")!.n).toBeGreaterThanOrEqual(10);
  expect(m.get("ETH")!.moveMean).toBeGreaterThan(0);
}, 120_000);

test("an idea gets a public receipt only when its author has accepted the data terms", async () => {
  // the author of the first idea never accepted: no receipt was written for it
  expect(await one("select 1 from data_receipts where user_id = $1", [a])).toBeNull();
  const c = (await one<{ id: string }>("insert into users (username) values ($1) returning id", [`ic${Date.now()}`]))!.id;
  const gold = (thesis: string) => ({
    thesis, mechanism: [{ cause: "real yields fall", effect: "gold is bid" }], catalysts: [{ desc: "a soft inflation print", type: "macro_print" }],
    instruments: [{ venue: "hyperliquid", symbol: "PAXG" }], direction: "long", horizonHours: 240, invalidationPrice: 0, confidence: 0.55, confidenceStated: false, abstraction: "trade",
  }) as any;
  const before = await createIdea({ authorId: c, chatId: null, title: "Gold on falling real yields", idea: gold("Gold rises as real yields fall after a soft inflation print"), source: "saved" });
  expect(await one("select 1 from data_receipts where user_id = $1", [c])).toBeNull();
  const t = await activeTerms();
  await acceptConsent(c, t.tos.version, t.privacy.version);
  const r = await createIdea({ authorId: c, chatId: null, title: "Silver follows gold with a lag", idea: { ...gold("Silver catches up to gold over ten days once gold breaks out on falling real yields"), instruments: [{ venue: "hyperliquid", symbol: "SILVER" }] }, source: "saved" });
  expect(r.status).toBe("scoring");
  const idea = await one<any>("select content_hash, model_version from ideas where id = $1", [r.id]);
  const rec = await one<any>("select kind, content_sha256, metadata, metadata_root from data_receipts where source_record_id = $1", [sourceRecordId("idea", r.id)]);
  expect(rec.kind).toBe("idea");
  expect(rec.content_sha256).toBe(idea.content_hash);
  expect(rec.metadata_root).toBe(metadataRoot(rec.metadata));
  expect(rec.metadata.contributor.anon_id).toBe(anonId(c));
  expect(rec.metadata.provider_payload).toEqual({ kind: "idea", schema: "tome-idea-v1", source: "saved", model_version: idea.model_version });
  expect(JSON.stringify(rec.metadata)).not.toMatch(/silver|gold|yields/i);
  // the idea saved before the consent still has none; only what is stored or published while it is in force is registered
  expect(await one("select 1 from data_receipts where source_record_id = $1", [sourceRecordId("idea", before.id)])).toBeNull();
  // the older commit of idea hashes is untouched: the new idea waits for the next tome-ideas batch like any other
  expect((await one<any>("select commit_batch from ideas where id = $1", [r.id])).commit_batch).toBeNull();
}, 120_000);
