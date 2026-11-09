// Royalty loops, started inside the API like the ideas and coach loops (TOME_SETTLE=0 turns them off).
import { config } from "@tome/db";
import { accrueOnce, recoverPending } from "./accrue.ts";
import { createBill, markOverdue } from "./bills.ts";
import { postEpochOnce, reconcileClaims } from "./epochs.ts";

export function startSettleLoops(log: (s: string) => void = (s) => console.log(`[settle] ${s}`)) {
  const every = (ms: () => Promise<number> | number, name: string, fn: () => Promise<void>) => {
    let busy = false;
    const tick = async () => {
      if (!busy) {
        busy = true;
        try { await fn(); } catch (e) { log(`${name}: ${(e as Error).message}`); } finally { busy = false; }
      }
      setTimeout(tick, Math.max(5_000, await ms())).unref();
    };
    setTimeout(tick, 5_000).unref();
  };
  every(async () => Number(await config("royalty.accrue_every_secs")) * 1000, "accrue", async () => {
    await recoverPending();
    const res = await accrueOnce(createBill, log);
    for (const r of res) if (Number(r.royalty) > 0) log(`accrual ${r.accrualId}: ${r.royalty} ${r.asset} from ${r.venue}, ${r.shares} share(s), ${r.dropped} dropped`);
    const overdue = await markOverdue();
    if (overdue) log(`${overdue} bill(s) became overdue`);
  });
  // the epoch function itself checks the cadence (royalty.epoch_every_secs); this just looks often enough
  every(() => 60_000, "epoch", async () => {
    const e = await postEpochOnce();
    if (e) log(`epoch ${e.epochId} posted: ${e.total} lamports to ${e.payees} author(s), tx ${e.tx}`);
    await reconcileClaims();
  });
}
