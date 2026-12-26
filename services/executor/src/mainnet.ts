// Mainnet switches for Hyperliquid and EVM (owner 2026-12-25: Live = mainnet, docs/MAINNET.md; Solana mainnet has
// its own switch in venues/jupiter.ts). tome adds no caps of its own: each venue's mainnet is open while its switch
// is on, and the user's own account limits (guard.ts) still apply. The switches are admin kill switches (config):
//   hyperliquid: hl.mainnet_enabled
//   evm:         evm.mainnet_enabled  (networks: evm.mainnet_networks)
// Checked when a request is made AND again when it is prepared for signing, so a switch turned off in between wins.
// Hyperliquid's own client also refuses to relay to mainnet unless HL_ALLOW_MAINNET=1 is set for the process.
import { config } from "@tome/db";

export type GatedVenue = "hyperliquid" | "evm";
const PREFIX: Record<GatedVenue, string> = { hyperliquid: "hl", evm: "evm" };
const NAME: Record<GatedVenue, string> = { hyperliquid: "Hyperliquid", evm: "EVM" };

/** The EVM networks that are mainnets (everything else on the evm venue is a testnet). */
export async function evmMainnets(): Promise<string[]> {
  const v = await config<unknown>("evm.mainnet_networks").catch(() => []);
  return Array.isArray(v) ? v.map(String) : [];
}

/** True when this venue and network is a mainnet. */
export async function isMainnet(venue: string, network: string | null | undefined): Promise<boolean> {
  if (venue === "hyperliquid") return network === "mainnet";
  if (venue === "solana") return network === "mainnet";
  if (venue === "evm") return (await evmMainnets()).includes(String(network));
  return false;
}

/** Throws unless the venue's mainnet switch is on. No caps: tome adds none (owner 2026-12-25). */
export async function checkMainnetGate(venue: GatedVenue, _userId?: string, _usd?: number): Promise<void> {
  const on = (await config<boolean>(`${PREFIX[venue]}.mainnet_enabled`).catch(() => false)) === true;
  if (!on) throw new Error(`Live trading on ${NAME[venue]} is switched off right now, so this market isn't open for live trading yet.`);
}

/**
 * The action with its network filled in where the venue's routing depends on it. A Solana trade that leaves the
 * network out goes to config sol.network (mainnet, through Jupiter); the devnet path is only taken when "devnet" is
 * named (older positions and their tests). Hyperliquid and EVM fill their own defaults (hl.network,
 * evm.default_network) where they resolve the account.
 */
export async function withDefaultNetwork<A extends { venue: string; network?: string | null }>(a: A): Promise<A> {
  if (a.venue !== "solana" || a.network) return a;
  const net = await config<string>("sol.network").catch(() => "mainnet");
  return { ...a, network: typeof net === "string" && net ? net : "mainnet" };
}
