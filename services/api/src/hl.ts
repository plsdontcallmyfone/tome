// Where a user's Hyperliquid trading stands (docs/VAULT.md V2). The way in is a key kept in the user's
// device vault and registered as a signer (trade-keys.ts): a Hyperliquid API key or an EVM private key,
// switched on by the user. The server holds no key. The older connect flow, where the server made an agent
// key and kept it sealed, is gone; migration 0018 wiped those keys.
import { config } from "@tome/db";
import { InfoClient, type Network } from "@tome/hl";
import { KeyError, keyState, liveAccount, noKeyMessage } from "@tome/executor";

export async function hlStatus(userId: string) {
  const net = await config<Network>("hl.network"); // mainnet since the owner's Live = mainnet decision (2026-12-25)
  const enabled = net !== "mainnet" || (await config<boolean>("hl.mainnet_enabled").catch(() => false)) === true;
  // the account live orders would use: a registered signer that is on
  let a: any;
  try { a = await liveAccount(userId, "hyperliquid", net); } catch (e) {
    if (!(e instanceof KeyError)) throw e;
    return { network: net, enabled, connected: true, ready: false, why: e.message };
  }
  if (!a || keyState(a) !== "on") return { network: net, enabled, connected: false, ready: false, why: noKeyMessage("hyperliquid") };
  let accountValueUsd: number | null = null;
  try {
    const st = await InfoClient.forNetwork(net).clearinghouseState(a.address);
    accountValueUsd = Number(st?.marginSummary?.accountValue ?? 0);
  } catch { /* venue unreachable: report unknown, not zero */ }
  return {
    network: net, enabled, connected: true, address: a.address, agent: a.agent_address, agentValidUntil: a.agent_valid_until, builderFee: a.builder_fee_approved, accountValueUsd,
    ready: enabled, why: enabled ? null : "Live trading on Hyperliquid is switched off right now, so this market isn't open for live trading yet.",
    key: { id: a.trade_key_id, label: a.key_label, kind: a.key_kind, address: a.key_address, location: a.key_location },
  };
}
