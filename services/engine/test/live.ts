// Helpers for engine tests now that every trade is live (2026-12-26): a request needs a registered signer that is on
// and a readable balance, and nothing fills until a device signs. The signer is registered at the address of
// Hyperliquid's own HLP vault (public data; its real withdrawable balance, read only, is far above any test size).
// Nobody here can sign for it, so nothing is ever sent. A position a fill would have left is inserted directly.
import { one } from "@tome/db";
import { markFor } from "@tome/executor";

export const FUNDED_HL_ADDRESS = "0xdfc24b077bc1425ad1dea75bcb6f8158e10df303";

/** A switched-on hyperliquid:mainnet signer and its account. Returns the account id. */
export async function addLiveHlKey(userId: string): Promise<string> {
  const key = await one<{ id: string }>(
    "insert into trade_keys (user_id, kind, label, network, address, location, enabled, proven_at) values ($1,'evm_pk','Test key','hyperliquid:mainnet',$2,'extension',true,now()) returning id",
    [userId, FUNDED_HL_ADDRESS],
  );
  return (await one<{ id: string }>(
    "insert into accounts (user_id, venue, network, address, agent_address, trade_key_id) values ($1,'hyperliquid','mainnet',$2,$2,$3) returning id",
    [userId, FUNDED_HL_ADDRESS, key!.id],
  ))!.id;
}

/** A live ETH position as a filled request would leave it, entered at the live mainnet mark. Returns its id. */
export async function held(accountId: string, strategyId: string | null, o: { usd?: number; leverage?: number; market?: string; side?: "long" | "short"; stopPx?: number | null; targetPx?: number | null } = {}): Promise<string> {
  const market = o.market ?? "ETH", usd = o.usd ?? 20, lev = o.leverage ?? 2;
  const px = await markFor({ venue: "hyperliquid", market, size: 1, network: "mainnet" });
  return (await one<{ id: string }>(
    `insert into positions (account_id, strategy_id, mode, venue, network, market, side, entry_px, size, margin_usd, stop_px, target_px)
     values ($1,$2,'live','hyperliquid','mainnet',$3,$4,$5,$6,$7,$8,$9) returning id`,
    [accountId, strategyId, market, o.side ?? "long", px, (usd * lev) / px, usd, o.stopPx ?? null, o.targetPx ?? null],
  ))!.id;
}
