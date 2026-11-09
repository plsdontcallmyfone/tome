// Solana royalty epochs: gather what authors are owed in the pool, apply the per-payer cap, commit one leaf
// per payee in a merkle root (the attestor posts it on chain), and let each author claim after the
// challenge window. Authors with no Solana address yet simply keep accruing.
import { PublicKey } from "@solana/web3.js";
import { q, one, db, config } from "@tome/db";
import { royaltyTree } from "@tome/sol";
import { chain, attestor, assertDevnet } from "./accrue.ts";
import { capPayers } from "./split.ts";

interface Owed { id: string; payer_user: string; payee_user: string; amount: string; address: string }

export interface EpochResult { epochId: number; root: string; total: string; payees: number; tx: string; cut: string }

/** Post the next epoch if enough is owed and the last one is old enough. Returns null when there is nothing to post. */
export async function postEpochOnce(opts: { force?: boolean } = {}): Promise<EpochResult | null> {
  await assertDevnet();
  const [everySecs, minLamports, capBps, minPayers] = await Promise.all([
    config<number>("royalty.epoch_every_secs"), config<number>("royalty.min_epoch_lamports"), config<number>("royalty.payer_cap_bps"), config<number>("royalty.payer_cap_min_payers"),
  ]);
  if (!opts.force) {
    const last = await one<{ posted_at: Date }>("select posted_at from royalty_epochs order by epoch_id desc limit 1");
    if (last && Date.now() - new Date(last.posted_at).getTime() < Number(everySecs) * 1000) return null;
  }
  // owed SOL shares whose author has an address to be paid at (the sign-in wallet first)
  const owed = await q<Owed>(
    `select r.id, r.payer_user, r.payee_user, r.amount, coalesce(u.sol_login, u.sol_address) as address
       from royalties r join users u on u.id = r.payee_user
      where r.asset = 'SOL' and r.status = 'owed' and r.amount > 0 and coalesce(u.sol_login, u.sol_address) is not null
      order by r.id`);
  if (owed.length === 0) return null;
  for (const o of owed) new PublicKey(o.address); // a bad address must stop the epoch, not burn a leaf

  // the cap is per author and payer within this epoch; what is cut stays in the pool, recorded as void
  const caps = capPayers(owed.map((o) => ({ payee: o.payee_user, payer: o.payer_user, amount: BigInt(o.amount) })), Number(capBps), Number(minPayers));
  const keep = new Map(caps.map((c) => [`${c.payee}|${c.payer}`, c]));
  const kept = new Map<string, bigint>();   // row id -> lamports kept
  const pairLeft = new Map<string, bigint>();
  for (const o of owed) {
    const k = `${o.payee_user}|${o.payer_user}`;
    const left = pairLeft.get(k) ?? keep.get(k)!.kept;
    const take = BigInt(o.amount) < left ? BigInt(o.amount) : left;
    kept.set(o.id, take);
    pairLeft.set(k, left - take);
  }
  const byPayee = new Map<string, { user: string; address: string; amount: bigint }>();
  for (const o of owed) {
    const cur = byPayee.get(o.payee_user) ?? { user: o.payee_user, address: o.address, amount: 0n };
    cur.amount += kept.get(o.id)!;
    byPayee.set(o.payee_user, cur);
  }
  const payees = [...byPayee.values()].filter((p) => p.amount > 0n);
  const total = payees.reduce((s, p) => s + p.amount, 0n);
  if (total < BigInt(minLamports) && !opts.force) return null;
  if (total === 0n) return null;

  const c = chain();
  const pool = await c.royaltyPool();
  if (total > pool.totalIn - pool.totalAllocated) throw new Error(`the pool has ${pool.totalIn - pool.totalAllocated} lamports unallocated but ${total} are owed; not posting`);
  const epochId = pool.nextEpoch;
  const entries = payees.map((p, index) => ({ index, payee: new PublicKey(p.address).toBytes(), amount: p.amount }));
  const tree = royaltyTree(epochId, entries);
  const att = attestor();
  const sig = await c.send([await c.postEpochIx({ attestor: att.publicKey, epochId, root: tree.root, total: tree.total })], [att]);
  const onChain = await c.epoch(epochId);
  const claimAfter = new Date((onChain?.claimAfterTs ?? Math.floor(Date.now() / 1000)) * 1000);

  const cut = owed.reduce((s, o) => s + (BigInt(o.amount) - kept.get(o.id)!), 0n);
  const pg = await db().connect();
  try {
    await pg.query("begin");
    await pg.query("insert into royalty_epochs (epoch_id, network, root, total_lamports, tx, claim_after) values ($1,'devnet',$2,$3,$4,$5)", [epochId.toString(), tree.root.toString("hex"), total.toString(), sig, claimAfter]);
    for (let i = 0; i < payees.length; i++) {
      await pg.query("insert into royalty_leaves (epoch_id, index, payee_user, payee_address, amount_lamports, proof) values ($1,$2,$3,$4,$5,$6)",
        [epochId.toString(), i, payees[i]!.user, payees[i]!.address, payees[i]!.amount.toString(), JSON.stringify(tree.proofs[i]!.map((b) => b.toString("hex")))]);
    }
    for (const o of owed) {
      const k = kept.get(o.id)!;
      if (k === BigInt(o.amount)) await pg.query("update royalties set status = 'allocated', epoch_id = $2 where id = $1", [o.id, epochId.toString()]);
      else {
        // capped: the kept part is allocated, the rest is recorded as cut
        if (k > 0n) await pg.query("update royalties set status = 'allocated', epoch_id = $2, amount = $3 where id = $1", [o.id, epochId.toString(), k.toString()]);
        else await pg.query("update royalties set status = 'void', drop_reason = 'payer_cap', epoch_id = $2 where id = $1", [o.id, epochId.toString()]);
        if (k > 0n) await pg.query(
          `insert into royalties (payer_user, payee_user, idea_id, venue, amount, asset, status, accrual_id, level, weight, drop_reason, source_idea, epoch_id)
           select payer_user, payee_user, idea_id, venue, $2, asset, 'void', accrual_id, level, weight, 'payer_cap', source_idea, $3 from royalties where id = $1`,
          [o.id, (BigInt(o.amount) - k).toString(), epochId.toString()]);
      }
    }
    await pg.query("commit");
  } catch (e) {
    await pg.query("rollback");
    throw new Error(`epoch ${epochId} was posted on chain (${sig}) but recording it failed: ${(e as Error).message}`);
  } finally {
    pg.release();
  }
  return { epochId: Number(epochId), root: tree.root.toString("hex"), total: total.toString(), payees: payees.length, tx: sig, cut: cut.toString() };
}

/** The unsigned claim for one of the user's leaves. The payee pays the network fee and the small receipt rent. */
export async function claimTx(userId: string, epochId: number, index: number): Promise<{ tx: string; amountLamports: string; payee: string; summary: string[] }> {
  await assertDevnet();
  const leaf = await one<{ payee_address: string; amount_lamports: string; proof: string[]; claimed_at: Date | null }>(
    "select payee_address, amount_lamports, proof, claimed_at from royalty_leaves where epoch_id = $1 and index = $2 and payee_user = $3", [epochId, index, userId]);
  if (!leaf) throw new Error("no such royalty to claim");
  const c = chain();
  if (leaf.claimed_at || (await c.claimed(BigInt(epochId), index))) throw new Error("this royalty was already claimed");
  const e = await c.epoch(BigInt(epochId));
  if (!e) throw new Error("this epoch is not on chain");
  if (Date.now() / 1000 < e.claimAfterTs) throw new Error(`this royalty can be claimed after ${new Date(e.claimAfterTs * 1000).toISOString()}`);
  const payee = new PublicKey(leaf.payee_address);
  const ix = await c.claimIx({ payer: payee, payee, epochId: BigInt(epochId), index, amount: BigInt(leaf.amount_lamports), proof: leaf.proof.map((h) => Buffer.from(h, "hex")) });
  const built = await c.unsignedTx(payee, [ix]);
  return {
    tx: built.tx, amountLamports: leaf.amount_lamports, payee: leaf.payee_address,
    summary: [`Claim ${(Number(leaf.amount_lamports) / 1e9).toFixed(6)} SOL of royalties from epoch ${epochId}`, "Paid to your own address from tome's royalty pool", "You pay the network fee and a small one-time receipt deposit"],
  };
}

/** Mark leaves claimed once their receipt exists on chain. */
export async function reconcileClaims(): Promise<number> {
  const open = await q<{ epoch_id: string; index: number; payee_user: string }>(
    "select l.epoch_id, l.index, l.payee_user from royalty_leaves l join royalty_epochs e on e.epoch_id = l.epoch_id where l.claimed_at is null and e.claim_after <= now()");
  let n = 0;
  for (const l of open) {
    if (!(await chain().claimed(BigInt(l.epoch_id), l.index))) continue;
    await q("update royalty_leaves set claimed_at = now() where epoch_id = $1 and index = $2", [l.epoch_id, l.index]);
    await q("update royalties set status = 'claimed' where epoch_id = $1 and payee_user = $2 and status = 'allocated'", [l.epoch_id, l.payee_user]);
    n++;
  }
  return n;
}
