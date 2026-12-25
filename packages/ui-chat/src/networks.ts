// Words for venues and networks, one place for every card. Live = mainnet (owner 2026-12-25, docs/MAINNET.md):
// a mainnet network reads as the plain venue name ("Base"), an older test network says so ("Sepolia testnet").
const VENUE: Record<string, string> = { hyperliquid: "Hyperliquid", solana: "Solana", evm: "Ethereum" };
const EVM: Record<string, string> = { arbitrum: "Arbitrum", base: "Base", ethereum: "Ethereum", sepolia: "Sepolia testnet", "base-sepolia": "Base Sepolia testnet" };
const MAINNET_EVM = new Set(["arbitrum", "base", "ethereum"]);

/** Venue and network as people read them: ("evm", "base") -> "Base", ("hyperliquid", "testnet") -> "Hyperliquid testnet". */
export function networkLabel(venue: string | null | undefined, network: string | null | undefined): string {
  const v = String(venue ?? "");
  const n = network ? String(network) : "";
  if (v === "evm") return EVM[n] ?? (n ? n : "Ethereum");
  const name = VENUE[v] ?? v;
  if (!n || n === "mainnet") return name;
  return `${name} ${n}`;
}

/** A key's network ("evm:base", "hyperliquid:mainnet") as people read it. */
export function keyNetworkLabel(keyNetwork: string): string {
  const i = keyNetwork.indexOf(":");
  return i < 0 ? keyNetwork : networkLabel(keyNetwork.slice(0, i), keyNetwork.slice(i + 1));
}

/** True for the networks where a live trade moves real money. */
export function isMainnet(venue: string | null | undefined, network: string | null | undefined): boolean {
  if (venue === "evm") return MAINNET_EVM.has(String(network ?? ""));
  return network === "mainnet";
}

/** The one plain line a live card shows on a real-money network, else null: "Real money on Hyperliquid". */
export function realMoneyLine(venue: string | null | undefined, network: string | null | undefined, mode: string | null | undefined): string | null {
  if (mode !== "live" || !isMainnet(venue, network)) return null;
  return `Real money on ${networkLabel(venue, network)}`;
}
