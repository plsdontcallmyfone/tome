// What a user sees about royalties: earned as an author, owed as a payer, claimable on Solana, bills on Hyperliquid.
import { q } from "@tome/db";
import { ideaPoolAllowed } from "./bills.ts";

export async function royaltySummary(userId: string) {
  const [earned, byIdea, claimable, bills, paid, history] = await Promise.all([
    // totals by asset and status, as the author
    q<{ asset: string; status: string; amount: string; n: number }>(
      "select asset, status, sum(amount) as amount, count(*)::int as n from royalties where payee_user = $1 and status <> 'void' group by asset, status order by asset, status", [userId]),
    q(`select r.idea_id, i.title, r.asset, sum(r.amount) as amount, count(distinct r.accrual_id)::int as payouts, max(r.level) as max_level
         from royalties r join ideas i on i.id = r.idea_id where r.payee_user = $1 and r.status <> 'void' group by r.idea_id, i.title, r.asset order by sum(r.amount) desc limit 100`, [userId]),
    q(`select l.epoch_id, l.index, l.amount_lamports, l.payee_address, l.claimed_at, e.claim_after, e.tx as epoch_tx, (e.claim_after <= now()) as ready
         from royalty_leaves l join royalty_epochs e on e.epoch_id = l.epoch_id where l.payee_user = $1 order by l.epoch_id desc limit 100`, [userId]),
    q(`select b.id, b.amount_usdc, b.destination, b.due_at, b.status, b.paid_at, b.network, a.position_ids, a.gain_usd, a.royalty_bps, a.attributed
         from hl_bills b join royalty_accruals a on a.id = b.accrual_id where b.payer_user = $1 order by b.created_at desc limit 100`, [userId]),
    // what this user paid, as the payer
    q<{ asset: string; amount: string }>("select asset, sum(royalty) as amount from royalty_accruals where payer_user = $1 group by asset", [userId]),
    q(`select a.id, a.venue, a.asset, a.royalty, a.gain_usd, a.royalty_bps, a.attributed, a.settle_tx, a.created_at,
              (select count(*)::int from royalties r where r.accrual_id = a.id and r.status = 'void' and r.drop_reason is not null) as dropped
         from royalty_accruals a where a.payer_user = $1 order by a.created_at desc limit 50`, [userId]),
  ]);
  return { earned, byIdea, claimable, bills, paid, history, ideaPoolAllowed: await ideaPoolAllowed(userId) };
}
