// The idea pipeline: distil -> embed -> dedupe -> judge -> score -> paper trade.
// Everything here is tome-1: the version that touched an idea is stored on it.
import type { Idea } from "@tome/core";
import { isFalsifiable } from "@tome/core";
import { q, one, config } from "@tome/db";
import {
  manifest, embed, ideaText, cosine, ideaHash, canonical, distill, sanitize, judge, features, predict, priorParams, composite, rankIdeas,
  type Items, type LinearParams,
} from "@tome/model";
import { issueReceipt } from "@tome/receipts";
import { openPaperTrade } from "./papertrade.ts";

export interface IdeaRow {
  id: string; author_id: string; title: string | null; body: Idea; visibility: "public" | "private"; status: string;
  embedding: number[] | null; q: string | null; p: string | null; s: string | null; created_at: Date; merged_into: string | null;
}

/** The active scorer weights (fitted), or the manifest prior when nothing has been fitted yet. */
export async function activeScorer(): Promise<{ version: string; params: LinearParams }> {
  const row = await one<{ version: string; params: LinearParams }>("select version, params from model_weights where kind = 'scorer' and active");
  if (row) return row;
  const m = manifest();
  return { version: m.scorer.version, params: priorParams(m.scorer.prior) };
}

type Visible = Pick<IdeaRow, "id" | "author_id" | "title" | "body" | "embedding" | "s" | "created_at"> & { resolved: boolean };
async function visibleIdeas(userId: string | null, opts: { excludeId?: string } = {}): Promise<Visible[]> {
  return q<Visible>(
    `select i.id, i.author_id, i.title, i.body, i.embedding, i.s, i.created_at, (pt.exit_at is not null) as resolved
       from ideas i left join paper_trades pt on pt.idea_id = i.id
      where i.status in ('scoring','scored') and i.embedding is not null and i.merged_into is null
        and (i.visibility = 'public' or i.author_id = $1) and ($2::uuid is null or i.id <> $2)`,
    [userId, opts.excludeId ?? null],
  );
}

const sameCatalyst = (a: Idea, b: Idea) => {
  const ta = new Set(a.catalysts.map((c) => c.type)), tb = new Set(b.catalysts.map((c) => c.type));
  if (ta.size === 0 && tb.size === 0) return true;
  return [...ta].some((t) => tb.has(t));
};

/**
 * The public receipt of an idea (docs/DATA.md D1): its hash, never its text. Issued when the idea is stored
 * and again (a no-op if it exists) when it is published. Nothing is issued for a user without a consent in
 * force. A failure here never blocks the idea: it is logged and the idea stands.
 */
export async function receiptForIdea(ideaId: string): Promise<void> {
  try {
    const i = await one<{ author_id: string; content_hash: string; body: Idea; source: string; model_version: string | null; status: string }>(
      "select author_id, content_hash, body, source, model_version, status from ideas where id = $1", [ideaId]);
    if (!i || i.status === "merged") return;
    await issueReceipt({
      kind: "idea", recordId: ideaId, contentSha256: i.content_hash, sizeBytes: Buffer.byteLength(canonical(i.body)), userId: i.author_id,
      payload: { source: i.source, model_version: i.model_version ?? undefined },
    });
  } catch (e) {
    console.error(`[ideas] receipt for ${ideaId}: ${(e as Error).message}`);
  }
}

export interface CreateInput { authorId: string; chatId: string | null; title: string; idea: Idea; source: "chat" | "saved"; visibility?: "public" | "private" }

/** Store an idea. Exact repeats return the existing row; near-duplicates of an earlier idea are merged into it. */
export async function createIdea(x: CreateInput): Promise<{ id: string; status: string; mergedInto?: string; parents: { id: string; w: number }[] }> {
  const hash = ideaHash(x.idea);
  // the author's own exact repeat returns their row; an exact copy of someone else's PUBLIC idea merges into it;
  // someone else's private idea is invisible here, so it never leaks through dedupe
  const own = await one<{ id: string; status: string }>("select id, status from ideas where author_id = $1 and content_hash = $2", [x.authorId, hash]);
  if (own) return { id: own.id, status: own.status, parents: [] };
  const [vec] = await embed([ideaText(x.title, x.idea)]);
  const pub = await one<{ id: string }>("select id from ideas where content_hash = $1 and visibility = 'public' and merged_into is null and status <> 'merged' order by created_at limit 1", [hash]);
  if (pub) {
    const row = await one<{ id: string }>(
      `insert into ideas (author_id, chat_id, visibility, body, content_hash, embedding, merged_into, status, title, model_version, source)
       values ($1,$2,'private',$3,$4,$5,$6,'merged',$7,$8,$9) returning id`,
      [x.authorId, x.chatId, JSON.stringify(x.idea), hash, vec, pub.id, x.title, manifest().version, x.source],
    );
    return { id: row!.id, status: "merged", mergedInto: pub.id, parents: [] };
  }
  const mergeAt = Number(await config("ideas.merge_cosine")), childAt = Number(await config("ideas.child_cosine"));
  // dedupe against everything the author could have seen: public ideas and their own
  const pool = (await visibleIdeas(x.authorId)).map((r) => ({ r, sim: cosine(vec!, r.embedding!) })).sort((a, b) => b.sim - a.sim);
  const top = pool[0];
  const v = manifest().version;
  if (top && top.sim >= mergeAt && top.r.body.direction === x.idea.direction && sameCatalyst(top.r.body, x.idea)) {
    const row = await one<{ id: string }>(
      `insert into ideas (author_id, chat_id, visibility, body, content_hash, embedding, merged_into, status, title, model_version, source)
       values ($1,$2,'private',$3,$4,$5,$6,'merged',$7,$8,$9) returning id`,
      [x.authorId, x.chatId, JSON.stringify(x.idea), hash, vec, top.r.id, x.title, v, x.source],
    );
    return { id: row!.id, status: "merged", mergedInto: top.r.id, parents: [] };
  }
  const row = await one<{ id: string }>(
    `insert into ideas (author_id, chat_id, visibility, body, content_hash, embedding, status, title, model_version, source)
     values ($1,$2,$3,$4,$5,$6,'scoring',$7,$8,$9) returning id`,
    [x.authorId, x.chatId, x.visibility ?? "private", JSON.stringify(x.idea), hash, vec, x.title, v, x.source],
  );
  const parents = pool.filter((p) => p.sim >= childAt && p.sim < mergeAt && p.r.author_id !== x.authorId).slice(0, 3).map((p) => ({ id: p.r.id, w: +p.sim.toFixed(4) }));
  for (const p of parents) await q("insert into idea_parents (child, parent, w) values ($1,$2,$3) on conflict do nothing", [row!.id, p.id, p.w]);
  await receiptForIdea(row!.id);
  return { id: row!.id, status: "scoring", parents };
}

/** Judge an idea, compute Q and S, and open its paper trade. Safe to re-run. */
export async function scoreIdea(id: string): Promise<void> {
  const idea = await one<IdeaRow>("select * from ideas where id = $1", [id]);
  if (!idea || idea.status === "merged") return;
  try {
    const near = (await visibleIdeas(idea.author_id, { excludeId: id }))
      .map((r) => ({ r, sim: cosine(idea.embedding!, r.embedding!) }))
      .sort((a, b) => b.sim - a.sim).slice(0, 3)
      .map((x) => `${x.r.title ?? ""}: ${x.r.body.thesis}`);
    const { verdicts, median } = await judge(ideaText(idea.title, idea.body), near);
    const v = manifest().version;
    for (const j of verdicts) {
      await q("insert into judge_scores (idea_id, judge, model_version, items, rationale, error, benched) values ($1,$2,$3,$4,$5,$6,$7)",
        [id, j.judge, v, j.items ? JSON.stringify(j.items) : null, j.rationale ?? null, j.error ?? null, j.benched]);
    }
    if (!median) throw new Error("no judge returned a usable score");
    await finishScore(id, idea.body, median);
    await openPaperTrade(id).catch(async (e) => { await q("update ideas set error = $2 where id = $1", [id, `paper trade: ${(e as Error).message}`]); });
  } catch (e) {
    await q("update ideas set status = 'error', error = $2 where id = $1", [id, (e as Error).message.slice(0, 500)]);
  }
}

export async function finishScore(id: string, body: Idea, items: Items) {
  const sc = await activeScorer();
  const qScore = predict(sc.params, features(body, items));
  const pt = await one<{ p: string | null }>("select p from paper_trades where idea_id = $1 and exit_at is not null", [id]);
  const p = pt?.p != null ? Number(pt.p) : null;
  const s = composite(qScore, p, p === null ? 0 : 1);
  await q("update ideas set q_items = $2, q = $3, p = $4, s = $5, scorer_version = $6, status = 'scored', error = null where id = $1",
    [id, JSON.stringify(items), qScore.toFixed(2), p?.toFixed(2) ?? null, s.toFixed(2), sc.version]);
}

/** Read new messages of an opted-in chat and turn the user's ideas into scored ideas. */
export async function distillChat(chatId: string): Promise<string[]> {
  const chat = await one<{ user_id: string; train: boolean; distilled_upto: string }>("select user_id, train, distilled_upto from chats where id = $1", [chatId]);
  if (!chat?.train) return [];
  const rows = await q<{ id: string; role: string; content: any[] }>("select id, role, content from messages where chat_id = $1 order by id", [chatId]);
  const last = rows.at(-1);
  if (!last || Number(last.id) <= Number(chat.distilled_upto)) return [];
  const fresh = rows.filter((r) => Number(r.id) > Number(chat.distilled_upto));
  if (!fresh.some((r) => r.role === "user")) return [];
  // context: the whole chat, so ideas built over several turns come out whole; earlier ideas dedupe by hash/similarity
  const transcript = transcriptOf(rows);
  const { ideas } = await distill(transcript);
  const ids: string[] = [];
  for (const d of ideas) {
    const r = await createIdea({ authorId: chat.user_id, chatId, title: d.title, idea: d.idea, source: "chat" });
    if (r.status === "scoring") ids.push(r.id);
  }
  await q("update chats set distilled_upto = $2 where id = $1", [chatId, last.id]);
  for (const id of ids) await scoreIdea(id);
  return ids;
}

export function transcriptOf(rows: { role: string; content: any[] }[]): string {
  const out: string[] = [];
  for (const r of rows) {
    for (const b of r.content ?? []) {
      if (b.type === "text" && b.text) out.push(`${r.role === "user" ? "user" : "assistant"}: ${b.text}`);
      // a photo or file the user attached: its name only, never its content (it may be private, and figures
      // read off an image are not in the chat's words, so they cannot back an idea)
      else if (b.type === "image" || b.type === "document") out.push(`user attached ${b.type === "image" ? "a photo" : "a file"}: ${String(b.title ?? "untitled").slice(0, 120)}`);
      else if (b.type === "tool_result") {
        const c = typeof b.content === "string" ? b.content : JSON.stringify(b.content);
        out.push(`tool result: ${c.slice(0, 1500)}`);
      }
    }
  }
  return out.join("\n");
}

/** save_idea tool: the user explicitly keeps an idea from chat. Figures must appear in the chat. */
export async function saveIdeaFromChat(userId: string, chatId: string, raw: unknown) {
  const rows = await q<{ role: string; content: any[] }>("select role, content from messages where chat_id = $1 order by id", [chatId]);
  const s = sanitize(raw, transcriptOf(rows));
  if ("error" in s) return { error: s.error };
  const r = await createIdea({ authorId: userId, chatId, title: s.title, idea: s.idea, source: "saved" });
  if (r.status === "scoring") void scoreIdea(r.id);
  return { ...r, title: s.title, dropped: s.dropped, falsifiable: isFalsifiable(s.idea) };
}

/** find_ideas tool and the feed search. Public ideas plus the user's own private ones. */
export async function findIdeas(userId: string | null, query: string, limit?: number) {
  const m = manifest();
  const [qv] = await embed([query], true);
  const cands = await visibleIdeas(userId);
  const ranked = rankIdeas(qv!, cands.map((c) => ({ id: c.id, embedding: c.embedding!, s: c.s === null ? null : Number(c.s), resolved: c.resolved, createdAt: new Date(c.created_at) })), {
    limit: limit ?? m.retrieval.limit, exploreShare: m.retrieval.exploreShare, halfLifeDays: m.retrieval.freshnessHalfLifeDays,
  });
  const byId = new Map(cands.map((c) => [c.id, c]));
  const authors = new Map((await q<{ id: string; username: string | null }>("select id, username from users where id = any($1)", [[...new Set(cands.map((c) => c.author_id))]])).map((u) => [u.id, u.username]));
  return ranked.map((r) => {
    const c = byId.get(r.id)!;
    return { id: r.id, title: c.title, thesis: c.body.thesis, direction: c.body.direction, abstraction: c.body.abstraction, score: c.s === null ? null : Number(c.s), resolved: c.resolved, author: authors.get(c.author_id) ?? "anon", yours: c.author_id === userId, similarity: r.similarity, newIdea: r.explore };
  });
}
