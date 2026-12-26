// A Hyperliquid MAINNET signer for tests that ask for live trades. Every trade is live (2026-12-26), so a request needs a
// registered key that is switched on and a readable balance. The registry holds public data only, so the key is
// registered at the address of Hyperliquid's own HLP vault: its real withdrawable balance (read only) is far above any
// test size. Nobody here can sign for it, so nothing is ever sent: a request stops at "sign".
import { one } from "@tome/db";

export const FUNDED_HL_ADDRESS = "0xdfc24b077bc1425ad1dea75bcb6f8158e10df303";

/** Registers the funded address as a switched-on hyperliquid:mainnet signer and links its account. Returns the account id. */
export async function addLiveHlKey(userId: string, address = FUNDED_HL_ADDRESS): Promise<string> {
  const key = await one<{ id: string }>(
    "insert into trade_keys (user_id, kind, label, network, address, location, enabled, proven_at) values ($1,'evm_pk','Test key','hyperliquid:mainnet',$2,'extension',true,now()) returning id",
    [userId, address],
  );
  return (await one<{ id: string }>(
    "insert into accounts (user_id, venue, network, address, agent_address, trade_key_id) values ($1,'hyperliquid','mainnet',$2,$2,$3) returning id",
    [userId, address, key!.id],
  ))!.id;
}
