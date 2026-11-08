// Background work for tome-1, started by the API server: paper trade resolution, idea commits, refits,
// and retries for ideas stuck in scoring.
import { q } from "@tome/db";
import { resolvePaperTrades, openPaperTrade } from "./papertrade.ts";
import { commitBatch } from "./commit.ts";
import { refitScorer } from "./refit.ts";
import { scoreIdea } from "./pipeline.ts";

export function startIdeaLoops(log: (s: string) => void = (s) => console.log(`[ideas] ${s}`)) {
  const timers: NodeJS.Timeout[] = [];
  const every = (ms: number, name: string, f: () => Promise<unknown>) => {
    let busy = false;
    const run = async () => {
      if (busy) return;
      busy = true;
      try { await f(); } catch (e) { log(`${name}: ${(e as Error).message}`); } finally { busy = false; }
    };
    timers.push(setInterval(run, ms));
    setTimeout(run, 2000);
  };
  every(30_000, "paper trades", async () => { const n = await resolvePaperTrades(); if (n) log(`closed ${n} paper trade(s)`); });
  every(60_000, "commit", async () => { const r = await commitBatch(); if (r) log(`committed ${r.n} idea(s) in batch ${r.batch}: ${r.tx ?? "memo failed, will show as uncommitted"}`); });
  every(5 * 60_000, "retry", async () => {
    // scored ideas missing a paper trade (e.g. market data was down), and ideas stuck mid-scoring
    for (const r of await q<{ id: string }>("select i.id from ideas i left join paper_trades pt on pt.idea_id = i.id where i.status = 'scored' and pt.idea_id is null and i.created_at > now() - interval '2 days'")) await openPaperTrade(r.id).catch(() => {});
    for (const r of await q<{ id: string }>("select id from ideas where status = 'scoring' and q_items is null and created_at < now() - interval '10 minutes' and created_at > now() - interval '2 days'")) await scoreIdea(r.id);
  });
  every(24 * 3600_000, "refit", () => refitScorer(log));
  return () => timers.forEach(clearInterval);
}
