// The royalty pass: for each trading account with newly closed live positions, work out the profit above
// its high-water mark, the share credited to cited ideas (split.ts), and record who is owed what.
// - Hyperliquid: the amount is computed here in USDC and billed to the payer (bills.ts).
// - Solana: the attestor signs `settle(attributed_bps)` on the user's vault; the program computes the
//   royalty from the vault's own realised profit and moves it to the royalty pool. The amount recorded is
//   what the chain actually moved (the change in the mandate's fees_royalty).
// Only live positions pay (positions from before 2026-12-26 marked practice never do). Every dropped citation is kept as a void row with its reason.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PublicKey, type Keypair } from "@solana/web3.js";
import { q, one, db, config } from "@tome/db";
import { MandateClient, keypairFromFile } from "@tome/sol";
import { creditPayment } from "@tome/receipts";
import { split, gainAbove, allot, type ClosedPos, type IdeaInfo, type SplitCtx, type SplitResult } from "./split.ts";

/** A database client inside a transaction. */
export interface Pg { query: (text: string, params?: any[]) => Promise<{ rows: any[] }> }

let client: MandateClient | null = null;
export const chain = () => (client ??= new MandateClient());

/**
 * Royalty settlement on Solana runs on devnet only until the owner says otherwise. Read from sol.services_network
 * (tome's own Solana services), not sol.network, which is where users' live trades go (mainnet since 2026-12-25).
 */
export async function assertDevnet(): Promise<void> {
  const network = await config<string>("sol.services_network").catch(() => "devnet");
  if (network !== "devnet") throw new Error(`royalty settlement runs on devnet only (sol.services_network is ${network})`);
}

let attestorKey: Keypair | null = null;
/** The attestor signs settles and epochs. Devnet key file; never printed. */
export function attestor(): Keypair {
  if (attestorKey) return attestorKey;
  const f = process.env.TOME_ATTESTOR_KEY ?? path.join(os.homedir(), ".config/tome/devnet/attestor.json");
  attestorKey = keypairFromFile(fs.readFileSync(f, "utf8"));
  return attestorKey;
}

interface PosRow { id: string; strategy_id: string | null; account_id: string; venue: string; pnl_usd: string | null; opened_at: Date; closed_at: Date }
interface Acct { id: string; user_id: string; venue: string; network: string; address: string; mandate: string | null }

export interface RoyaltyCfg { defaultBps: number; maxBps: number; lambda: number; levels: number; minResolved: number }
export async function royaltyCfg(): Promise<RoyaltyCfg> {
  const [defaultBps, maxBps, lambda, levels, minResolved] = await Promise.all([
    config<number>("royalty.default_bps"), config<number>("royalty.max_bps"), config<number>("royalty.lineage_lambda"),
    config<number>("royalty.lineage_levels"), config<number>("royalty.min_resolved_ideas"),
  ]);
  return { defaultBps: Number(defaultBps), maxBps: Number(maxBps), lambda: Number(lambda), levels: Number(levels), minResolved: Number(minResolved) };
}

/** What each position cited: its own citation rows, else its strategy's, else the strategy draft's citedIdeas. */
async function citesFor(positions: PosRow[]): Promise<Map<string, { ideaId: string; w: number }[]>> {
  const out = new Map<string, { ideaId: string; w: number }[]>();
  const ids = positions.map((p) => p.id);
  const strat = [...new Set(positions.map((p) => p.strategy_id).filter((x): x is string => !!x))];
  const rows = await q<{ strategy_id: string; position_id: string | null; idea_id: string; w: string }>(
    "select strategy_id, position_id, idea_id, w from citations where position_id = any($1) or (position_id is null and strategy_id = any($2))", [ids, strat]);
  const drafts = new Map((await q<{ id: string; draft: any }>("select id, draft from strategies where id = any($1)", [strat])).map((s) => [s.id, s.draft]));
  for (const p of positions) {
    const own = rows.filter((r) => r.position_id === p.id);
    const byStrategy = rows.filter((r) => r.position_id === null && r.strategy_id === p.strategy_id);
    const picked = own.length ? own : byStrategy;
    if (picked.length) { out.set(p.id, picked.map((r) => ({ ideaId: r.idea_id, w: Number(r.w) }))); continue; }
    const cited = p.strategy_id ? drafts.get(p.strategy_id)?.citedIdeas : null;
    out.set(p.id, Array.isArray(cited) ? cited.filter((c: any) => typeof c?.ideaId === "string").map((c: any) => ({ ideaId: c.ideaId, w: Number(c.w) || 0 })) : []);
  }
  return out;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Load the cited ideas, what they were merged into, and their parents up to `levels`, with who may earn. */
async function contextFor(payer: string, cited: string[], cfg: RoyaltyCfg): Promise<SplitCtx> {
  const ideas = new Map<string, IdeaInfo>();
  const parents = new Map<string, { parent: string; w: number }[]>();
  let frontier = [...new Set(cited.filter((x) => UUID.test(x)))];
  for (let depth = 0; depth <= cfg.levels + 8 && frontier.length; depth++) {
    const rows = await q<{ id: string; author_id: string; created_at: Date; merged_into: string | null; visibility: "public" | "private" }>(
      "select id, author_id, created_at, merged_into, visibility from ideas where id = any($1)", [frontier]);
    for (const r of rows) ideas.set(r.id, { id: r.id, authorId: r.author_id, createdAt: new Date(r.created_at).getTime(), mergedInto: r.merged_into, visibility: r.visibility });
    const links = await q<{ child: string; parent: string; w: string }>("select child, parent, w from idea_parents where child = any($1)", [rows.map((r) => r.id)]);
    for (const l of links) parents.set(l.child, [...(parents.get(l.child) ?? []).filter((x) => x.parent !== l.parent), { parent: l.parent, w: Number(l.w) }]);
    const next = new Set<string>();
    for (const r of rows) if (r.merged_into && !ideas.has(r.merged_into)) next.add(r.merged_into);
    for (const l of links) if (!ideas.has(l.parent)) next.add(l.parent);
    frontier = [...next];
  }
  const authors = [...new Set([...ideas.values()].map((i) => i.authorId))];
  const est = await q<{ author_id: string }>(
    `select i.author_id from ideas i join paper_trades pt on pt.idea_id = i.id
      where i.author_id = any($1) and pt.exit_at is not null group by i.author_id having count(*) >= $2`, [authors, cfg.minResolved]);
  return { payer, ideas, parents, established: new Set(est.map((r) => r.author_id)), lambda: cfg.lambda, levels: cfg.levels };
}

async function bpsFor(p: PosRow, cfg: RoyaltyCfg): Promise<number> {
  const a = p.strategy_id
    ? await one<{ royalty_bps: number | null }>("select a.royalty_bps from strategies s join agents a on a.id = s.agent_id where s.id = $1", [p.strategy_id])
    : null;
  return Math.max(0, Math.min(cfg.maxBps, Number(a?.royalty_bps ?? cfg.defaultBps)));
}

export interface AccrualResult { accrualId: number; venue: string; payer: string; royalty: string; asset: string; attributed: number; shares: number; dropped: number; settleTx?: string }

/** Write the share rows of an accrual: kept shares owed to their authors, dropped ones void with the reason. */
async function writeShares(c: Pg, accrualId: number, payer: string, venue: string, asset: string, total: bigint, r: SplitResult, unit: (x: bigint) => string) {
  const parts = allot(total, r.shares.map((s) => s.weight));
  for (let i = 0; i < r.shares.length; i++) {
    const s = r.shares[i]!;
    await c.query(
      `insert into royalties (payer_user, payee_user, idea_id, venue, amount, asset, status, accrual_id, level, weight, source_idea)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [payer, s.payee, s.ideaId, venue, unit(parts[i]!), asset, parts[i]! > 0n ? "owed" : "void", accrualId, s.level, s.weight, UUID.test(s.sourceIdea) ? s.sourceIdea : null]);
  }
  for (const d of r.dropped) {
    // a citation of an idea that does not exist has nothing to point at; it is counted in the accrual note
    const ideaId = d.ideaId ?? (UUID.test(d.sourceIdea) ? d.sourceIdea : null);
    if (!ideaId || d.reason === "unknown_idea") continue;
    await c.query(
      `insert into royalties (payer_user, payee_user, idea_id, venue, amount, asset, status, accrual_id, level, weight, drop_reason, source_idea)
       values ($1, null, $2, $3, 0, $4, 'void', $5, 0, $6, $7, $8)`,
      [payer, ideaId, venue, asset, accrualId, d.weight, d.reason, UUID.test(d.sourceIdea) ? d.sourceIdea : null]);
  }
}

async function tx<T>(fn: (c: Pg) => Promise<T>): Promise<T> {
  const c = await db().connect();
  try {
    await c.query("begin");
    const out = await fn(c);
    await c.query("commit");
    return out;
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
  }
}

const micro = (usd: number) => BigInt(Math.floor(usd * 1e6));
const usdc = (m: bigint) => (Number(m) / 1e6).toFixed(6);

async function accrueHyperliquid(acct: Acct, positions: PosRow[], cfg: RoyaltyCfg, onBill: (c: Pg, accrualId: number, amountUsdc: string) => Promise<void>): Promise<AccrualResult[]> {
  const out: AccrualResult[] = [];
  // positions run by agents with different royalty rates settle as separate batches, in close order
  const groups = new Map<number, PosRow[]>();
  for (const p of positions) { const b = await bpsFor(p, cfg); groups.set(b, [...(groups.get(b) ?? []), p]); }
  for (const [bps, group] of groups) {
    const cites = await citesFor(group);
    const closed: ClosedPos[] = group.map((p) => ({ id: p.id, pnlUsd: Number(p.pnl_usd ?? 0), openedAt: new Date(p.opened_at).getTime(), cites: cites.get(p.id) ?? [] }));
    const ctx = await contextFor(acct.user_id, closed.flatMap((p) => p.cites.map((c) => c.ideaId)), cfg);
    const r = split(closed, ctx);
    const res = await tx(async (c) => {
      const h = (await c.query("select realized_usd, hwm_usd from royalty_hwm where account_id = $1 for update", [acct.id])).rows[0];
      const profit = closed.reduce((s, p) => s + p.pnlUsd, 0);
      const g = gainAbove({ realizedUsd: Number(h?.realized_usd ?? 0), hwmUsd: Number(h?.hwm_usd ?? 0) }, profit);
      const royalty = micro(g.gainUsd * (bps / 10_000) * r.attributed);
      const unknown = r.dropped.filter((d) => d.reason === "unknown_idea").length;
      const a = (await c.query(
        `insert into royalty_accruals (payer_user, account_id, venue, network, position_ids, profit_usd, gain_usd, royalty_bps, attributed, royalty, asset, note)
         values ($1,$2,'hyperliquid',$3,$4,$5,$6,$7,$8,$9,'USDC',$10) returning id`,
        [acct.user_id, acct.id, acct.network, JSON.stringify(group.map((p) => p.id)), profit.toFixed(6), g.gainUsd.toFixed(6), bps, r.attributed, usdc(royalty), unknown ? `${unknown} citation(s) of ideas that do not exist` : null])).rows[0];
      await writeShares(c, a.id, acct.user_id, "hyperliquid", "USDC", royalty, r, usdc);
      await c.query(
        `insert into royalty_hwm (account_id, realized_usd, hwm_usd) values ($1,$2,$3)
         on conflict (account_id) do update set realized_usd = $2, hwm_usd = $3, updated_at = now()`, [acct.id, g.realizedUsd.toFixed(6), g.hwmUsd.toFixed(6)]);
      await c.query("update positions set royalty_done_at = now() where id = any($1)", [group.map((p) => p.id)]);
      if (royalty > 0n) await onBill(c, a.id, usdc(royalty));
      return { accrualId: Number(a.id), venue: "hyperliquid", payer: acct.user_id, royalty: usdc(royalty), asset: "USDC", attributed: r.attributed, shares: r.shares.length, dropped: r.dropped.length };
    });
    out.push(res);
  }
  return out;
}

/** Finish a Solana accrual once the settle has landed: read what the chain moved and write the shares. */
async function finishSolana(accrualId: number, acct: Acct, positionIds: string[], r: SplitResult, baseFeesRoyalty: bigint, settleTx: string | null): Promise<AccrualResult> {
  const m = await chain().mandate(new PublicKey(acct.mandate!));
  if (!m) throw new Error("vault not found on chain");
  const royalty = m.feesRoyalty - baseFeesRoyalty;
  return tx(async (c) => {
    await writeShares(c, accrualId, acct.user_id, "solana", "SOL", royalty, r, (x) => x.toString());
    await c.query("update royalty_accruals set royalty = $2, settle_tx = $3, note = null where id = $1", [accrualId, royalty.toString(), settleTx ?? "recovered"]);
    await c.query("update positions set royalty_done_at = now() where id = any($1)", [positionIds]);
    return { accrualId, venue: "solana", payer: acct.user_id, royalty: royalty.toString(), asset: "SOL", attributed: r.attributed, shares: r.shares.length, dropped: r.dropped.length, settleTx: settleTx ?? undefined };
  });
}

async function accrueSolana(acct: Acct, positions: PosRow[], cfg: RoyaltyCfg): Promise<AccrualResult[]> {
  await assertDevnet();
  if (!acct.mandate) return [];
  const c = chain();
  const mandate = new PublicKey(acct.mandate);
  const m = await c.mandate(mandate);
  if (!m) return [];
  const ids = positions.map((p) => p.id);
  if (m.terms.royaltyBps === 0) {
    // this vault agreed to no royalty: nothing to settle, and anyone may settle it at 0
    await q("update positions set royalty_done_at = now() where id = any($1)", [ids]);
    return [];
  }
  // an earlier settle for this vault is still being finished (recoverPending handles it)
  if (await one("select 1 from royalty_accruals where account_id = $1 and settle_tx is null and note like '{\"pending\":true%'", [acct.id])) return [];
  // the program allows one settle per interval; until then the positions simply wait
  if (m.lastSettle !== 0 && Date.now() / 1000 < m.lastSettle + m.terms.settleIntervalSecs) return [];
  const cites = await citesFor(positions);
  const closed: ClosedPos[] = positions.map((p) => ({ id: p.id, pnlUsd: Number(p.pnl_usd ?? 0), openedAt: new Date(p.opened_at).getTime(), cites: cites.get(p.id) ?? [] }));
  const r = split(closed, await contextFor(acct.user_id, closed.flatMap((p) => p.cites.map((x) => x.ideaId)), cfg));
  const attributedBps = Math.min(10_000, Math.floor(r.attributed * 10_000));
  const profit = closed.reduce((s, p) => s + p.pnlUsd, 0);
  // recorded before the settle with everything needed to finish it, so a crash between the two is recoverable
  const a = await one<{ id: string }>(
    `insert into royalty_accruals (payer_user, account_id, venue, network, position_ids, profit_usd, gain_usd, royalty_bps, attributed, royalty, asset, note)
     values ($1,$2,'solana',$3,$4,$5,$6,$7,$8,0,'SOL',$9) returning id`,
    [acct.user_id, acct.id, acct.network, JSON.stringify(ids), profit.toFixed(6), Math.max(0, profit).toFixed(6), m.terms.royaltyBps, r.attributed,
      JSON.stringify({ pending: true, baseFeesRoyalty: m.feesRoyalty.toString(), baseLastSettle: m.lastSettle, split: r })]);
  const cfgChain = await c.config();
  const att = attestor();
  const ix = await c.settleIx({ mandate, feeTo: new PublicKey(m.feeTo), buybackVault: new PublicKey(cfgChain.buybackVault), attributedBps, attestor: att.publicKey });
  const sig = await c.send([ix], [att]);
  return [await finishSolana(Number(a!.id), acct, ids, r, m.feesRoyalty, sig)];
}

/** Finish Solana accruals whose settle went out but whose rows were never written (a crash in between). */
export async function recoverPending(): Promise<number> {
  const rows = await q<{ id: string; account_id: string; position_ids: string[]; note: string }>(
    "select id, account_id, position_ids, note from royalty_accruals where venue = 'solana' and settle_tx is null and note like '{\"pending\":true%' and created_at < now() - interval '2 minutes'");
  let n = 0;
  for (const row of rows) {
    const acct = await one<Acct>("select id, user_id, venue, network, address, mandate from accounts where id = $1", [row.account_id]);
    if (!acct?.mandate) continue;
    const pending = JSON.parse(row.note) as { baseFeesRoyalty: string; baseLastSettle: number; split: SplitResult };
    const m = await chain().mandate(new PublicKey(acct.mandate));
    if (!m) continue;
    // the settle landed if the vault's last settle time moved since the placeholder was written
    if (m.lastSettle > pending.baseLastSettle) {
      await finishSolana(Number(row.id), acct, row.position_ids, pending.split, BigInt(pending.baseFeesRoyalty), null);
    } else {
      // the settle never landed: drop the placeholder so the positions are picked up again
      await q("delete from royalty_accruals where id = $1", [row.id]);
    }
    n++;
  }
  return n;
}

/**
 * A royalty share was credited to an author: the receipt of that idea gets `payment_credited` (docs/DATA.md
 * D1). The receipt carries the time only, never the amount. Authors without a receipt (no consent) are skipped.
 */
export async function creditReceipts(accrualId: number, log: (s: string) => void = () => {}): Promise<number> {
  const rows = await q<{ idea_id: string; payee_user: string; at: Date }>(
    "select idea_id, payee_user, min(created_at) as at from royalties where accrual_id = $1 and status = 'owed' and payee_user is not null and idea_id is not null group by idea_id, payee_user", [accrualId]);
  let n = 0;
  for (const r of rows) {
    try { if (await creditPayment("idea", r.idea_id, r.payee_user, new Date(r.at))) n++; } catch (e) { log(`receipt for idea ${r.idea_id}: ${(e as Error).message}`); }
  }
  return n;
}

/** One pass over every account with closed live positions not yet handled (`onlyAccounts` narrows it, for tests). */
export async function accrueOnce(onBill: (c: Pg, accrualId: number, amountUsdc: string) => Promise<void>, log: (s: string) => void = () => {}, onlyAccounts?: string[]): Promise<AccrualResult[]> {
  const cfg = await royaltyCfg();
  const todo = await q<PosRow>(
    `select p.id, p.strategy_id, p.account_id, p.venue, p.pnl_usd, p.opened_at, p.closed_at from positions p
      where p.mode = 'live' and p.closed_at is not null and p.royalty_done_at is null order by p.closed_at`);
  const byAccount = new Map<string, PosRow[]>();
  for (const p of todo) if (!onlyAccounts || onlyAccounts.includes(p.account_id)) byAccount.set(p.account_id, [...(byAccount.get(p.account_id) ?? []), p]);
  const out: AccrualResult[] = [];
  for (const [accountId, positions] of byAccount) {
    const acct = await one<Acct>("select id, user_id, venue, network, address, mandate from accounts where id = $1", [accountId]);
    if (!acct) continue;
    try {
      const res = acct.venue === "solana" ? await accrueSolana(acct, positions, cfg) : await accrueHyperliquid(acct, positions, cfg, onBill);
      out.push(...res);
      for (const r of res) await creditReceipts(r.accrualId, log);
    } catch (e) {
      log(`account ${accountId}: ${(e as Error).message}`);
    }
  }
  return out;
}
