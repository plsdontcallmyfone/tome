// Ideas, leaderboard and model routes (tome-1). Private ideas are visible only to their author.
import http from "node:http";
import { z } from "zod";
import { q, one } from "@tome/db";
import { manifest, conservative, ITEMS } from "@tome/model";
import { findIdeas, activeScorer, untradeable, receiptForIdea } from "@tome/ideas";

type Json = (res: http.ServerResponse, code: number, body: unknown) => void;

const LIST = `select i.id, i.title, i.body->>'thesis' as thesis, i.body->>'direction' as direction, i.body->>'abstraction' as abstraction,
  i.visibility, i.status, i.q, i.p, i.s, i.created_at, i.author_id, u.username as author, i.model_version,
  pt.market, pt.exit_at is not null as resolved, pt.ret_pct, pt.excess_pct, pt.exit_reason
  from ideas i join users u on u.id = i.author_id left join paper_trades pt on pt.idea_id = i.id`;

export function ideaRoutes(json: Json, body: (req: http.IncomingMessage) => Promise<any>) {
  type H = (req: http.IncomingMessage, res: http.ServerResponse, c: { userId: string }, m: RegExpMatchArray) => Promise<void>;
  const r: [string, RegExp, H][] = [
    ["GET", /^\/api\/ideas$/, async (req, res, c) => {
      const url = new URL(req.url ?? "/", "http://x");
      const scope = url.searchParams.get("scope") === "mine" ? "mine" : "all";
      const search = url.searchParams.get("q")?.trim();
      if (search) return json(res, 200, { search: true, rows: await findIdeas(c.userId, search, 20) });
      const rows = scope === "mine"
        ? await q(`${LIST} where i.author_id = $1 and i.status <> 'merged' order by i.created_at desc limit 100`, [c.userId])
        : await q(`${LIST} where (i.visibility = 'public' or i.author_id = $1) and i.status <> 'merged' order by coalesce(i.s, -1) desc, i.created_at desc limit 100`, [c.userId]);
      json(res, 200, { search: false, rows: rows.map((x: any) => ({ ...x, yours: x.author_id === c.userId, author_id: undefined })) });
    }],
    ["GET", /^\/api\/ideas\/([0-9a-f-]{36})$/, async (_q, res, c, m) => {
      const idea = await one<any>(`select i.*, u.username as author from ideas i join users u on u.id = i.author_id where i.id = $1`, [m[1]]);
      if (!idea || (idea.visibility !== "public" && idea.author_id !== c.userId)) return json(res, 404, { error: "not found" });
      const [judges, paper, parents, children, commit, rating] = await Promise.all([
        q("select judge, items, rationale, error, benched, model_version from judge_scores where idea_id = $1 order by id", [m[1]]),
        one("select * from paper_trades where idea_id = $1", [m[1]]),
        q("select p.parent as id, p.w, i.title from idea_parents p join ideas i on i.id = p.parent where p.child = $1 and (i.visibility = 'public' or i.author_id = $2)", [m[1], c.userId]),
        q("select p.child as id, p.w, i.title from idea_parents p join ideas i on i.id = p.child where p.parent = $1 and (i.visibility = 'public' or i.author_id = $2)", [m[1], c.userId]),
        idea.commit_batch ? one("select batch, root, tx, slot, network, error, created_at from idea_commits where batch = $1", [idea.commit_batch]) : null,
        one("select mu, phi, n from author_ratings where user_id = $1", [idea.author_id]),
      ]);
      const merged = await one<{ n: string }>("select count(*) as n from ideas where merged_into = $1", [m[1]]);
      json(res, 200, {
        idea: { ...idea, embedding: undefined, author_id: undefined, yours: idea.author_id === c.userId },
        judges, paper, parents, children, commit, mergedCount: Number(merged?.n ?? 0),
        cannotPaperTrade: paper ? null : untradeable(idea.body),
        authorRating: rating ? { shown: Math.round(conservative({ mu: Number(rating.mu), phi: Number(rating.phi), sigma: 0 })), n: rating.n } : null,
        items: ITEMS,
      });
    }],
    ["POST", /^\/api\/ideas\/([0-9a-f-]{36})\/visibility$/, async (req, res, c, m) => {
      const { visibility } = z.object({ visibility: z.enum(["public", "private"]) }).parse(await body(req));
      const row = await one("update ideas set visibility = $3 where id = $1 and author_id = $2 and status <> 'merged' returning id, visibility", [m[1], c.userId, visibility]);
      if (!row) return json(res, 404, { error: "not found" });
      // publishing registers the idea's receipt if the author consents and it has none yet (docs/DATA.md D1)
      if (visibility === "public") await receiptForIdea(m[1]!);
      json(res, 200, row);
    }],
    ["GET", /^\/api\/leaderboard$/, async (_q, res) => {
      const rows = await q<any>(`select u.username, r.mu, r.phi, r.n,
          (select count(*) from ideas i where i.author_id = u.id and i.visibility = 'public' and i.status = 'scored') as public_ideas
        from author_ratings r join users u on u.id = r.user_id order by (r.mu - 2 * r.phi) desc limit 50`);
      json(res, 200, rows.map((x) => ({ username: x.username, rating: Math.round(conservative({ mu: Number(x.mu), phi: Number(x.phi), sigma: 0 })), resolved: x.n, publicIdeas: Number(x.public_ideas) })));
    }],
    ["GET", /^\/api\/model$/, async (_q, res) => {
      const m = manifest();
      const sc = await activeScorer();
      const [counts, betas, commits] = await Promise.all([
        one<any>(`select count(*) filter (where status <> 'merged') as ideas, count(*) filter (where status = 'scored') as scored,
                  (select count(*) from paper_trades) as paper, (select count(*) from paper_trades where exit_at is not null) as resolved from ideas`),
        q<any>("select catalyst_type, count(*) as rows, max(n) as max_n, max(version) as version from catalyst_betas group by catalyst_type"),
        one<any>("select count(*) as n, count(tx) as on_chain from idea_commits"),
      ]);
      json(res, 200, {
        version: m.version, released: m.released, hash: m.hash, core: m.claude.model, judges: m.judges.map((j) => j.id), embed: m.embed.model,
        scorer: { version: sc.version, fitted: sc.version !== m.scorer.version, minResolvedToFit: m.scorer.minResolvedToFit, note: m.scorer.note },
        counts: { ideas: Number(counts.ideas), scored: Number(counts.scored), paperTrades: Number(counts.paper), resolved: Number(counts.resolved) },
        betas: betas.map((b) => ({ catalystType: b.catalyst_type, rows: Number(b.rows), maxN: Number(b.max_n), version: b.version })),
        commits: { batches: Number(commits.n), onChain: Number(commits.on_chain) },
      });
    }],
  ];
  return r;
}
