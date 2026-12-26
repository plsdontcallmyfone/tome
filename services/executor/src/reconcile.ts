// What the exchange did while nobody was watching (docs/VAULT.md V2).
//
// A live Hyperliquid position's stop and target rest on the exchange, so they fire with the computer off
// and tome learns about it afterwards: it reads the account's fills from the public info API (no key) and
// records each fill that reduced one of its positions, with the real price. The same pass catches a
// position the user closed by hand on Hyperliquid, and a liquidation.
//
// A fill is counted once: every fill id recorded goes into venue_fills_seen, and so does the order id of
// every order tome relayed itself (its fill was recorded when the exchange answered).
import { q, config } from "@tome/db";
import { InfoClient, type HlFill, type Network } from "@tome/hl";
import { applyHlClose } from "./execute.ts";
import { exitHit } from "./sizing.ts";

export interface ReconcileDeps {
  /** fills of an account from a time on, oldest first; tests replace it */
  fills?: (network: Network, address: string, sinceMs: number) => Promise<HlFill[]>;
}
export interface Reconciled { positionId: string; userId: string; strategyId: string | null; reason: string; detail: string }

const venueFills = (network: Network, address: string, sinceMs: number) => InfoClient.forNetwork(network).userFillsByTime(address, sinceMs);

/** Record what the exchange filled against tome's open live Hyperliquid positions. Returns what closed. */
export async function reconcileHl(deps: ReconcileDeps = {}): Promise<Reconciled[]> {
  const rows = await q<any>(
    `select p.*, a.user_id, a.address, a.network from positions p join accounts a on a.id = p.account_id
      where p.closed_at is null and p.mode = 'live' and p.venue = 'hyperliquid' and a.trade_key_id is not null order by p.opened_at`,
  );
  const byAccount = new Map<string, any[]>();
  for (const p of rows) byAccount.set(p.account_id, [...(byAccount.get(p.account_id) ?? []), p]);
  const out: Reconciled[] = [];
  for (const [accountId, positions] of byAccount) {
    const since = Math.min(...positions.map((p) => new Date(p.opened_at).getTime()));
    const fills = await (deps.fills ?? venueFills)(positions[0].network as Network, positions[0].address, since);
    if (!fills.length) continue;
    const known = await q<{ kind: string; ref: string }>("select kind, ref from venue_fills_seen where account_id = $1", [accountId]);
    const tids = new Set(known.filter((k) => k.kind === "tid").map((k) => k.ref)), oids = new Set(known.filter((k) => k.kind === "oid").map((k) => k.ref));
    for (const f of [...fills].sort((x, y) => x.time - y.time || x.tid - y.tid)) {
      if (tids.has(String(f.tid)) || oids.has(String(f.oid))) continue;
      // a fill reduces a long when it sells out of a positive position, a short when it buys into a negative one
      const start = Number(f.startPosition);
      const side = f.side === "A" && start > 0 ? "long" : f.side === "B" && start < 0 ? "short" : null;
      let left = Number(f.sz);
      let first: string | null = null;
      if (side) {
        // oldest position first; each row is read again because a partial fill changes its size
        for (const p of positions.filter((x) => x.market === f.coin && x.side === side && new Date(x.opened_at).getTime() <= f.time)) {
          if (!(left > 0)) break;
          const cur = (await q<any>("select * from positions where id = $1 and closed_at is null", [p.id]))[0];
          if (!cur) continue;
          const take = Math.min(left, Number(cur.size));
          const px = Number(f.px);
          // a triggered market order fills near its trigger, not exactly on it: allow 0.3% either way
          const dir = cur.side === "long" ? 1 : -1, tol = 0.003;
          const reason = exitHit(cur.side, px, cur.stop_px === null ? null : Number(cur.stop_px) * (1 + dir * tol), cur.target_px === null ? null : Number(cur.target_px) * (1 - dir * tol)) ?? "closed on Hyperliquid";
          const detail = await applyHlClose(cur, { avgPx: px, totalSz: take }, reason);
          left -= take;
          first ??= p.id;
          out.push({ positionId: p.id, userId: p.user_id, strategyId: p.strategy_id, reason, detail });
        }
      }
      await q("insert into venue_fills_seen (account_id, kind, ref, position_id) values ($1,'tid',$2,$3) on conflict do nothing", [accountId, String(f.tid), first]);
      tids.add(String(f.tid));
    }
  }
  return out;
}

let lastRun = 0;
/** reconcileHl, at most once per hl.reconcile_every_secs (the engine calls this every tick). */
export async function reconcileHlDue(deps: ReconcileDeps = {}): Promise<Reconciled[]> {
  const every = Number(await config<number>("hl.reconcile_every_secs")) * 1000;
  if (Date.now() - lastRun < every) return [];
  lastRun = Date.now();
  return reconcileHl(deps);
}
