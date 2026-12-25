// Which money a new trade uses when nobody said (owner 2026-12-25: "enough practice"; Live by default).
//
// The rule, one venue and network at a time:
//   live      when the venue's network is a mainnet, its admin kill switch is on, and the user has a registered
//             signer for it that is switched on (liveAccount(), the same account a live trade would use);
//   practice  otherwise, with one plain sentence saying why and pointing at Keys when a key would fix it.
// This only picks a default. Every live trade still goes through requestTrade (limits), the user's approval and
// their device's signature; nothing here signs, prepares or moves anything.
import { config } from "@tome/db";
import { KeyError, liveAccount } from "./live-account.ts";
import { isMainnet } from "./mainnet.ts";

export type TradeMode = "practice" | "live";
export type ModeVenue = "hyperliquid" | "solana" | "evm";

export interface ModeChoice {
  mode: TradeMode;
  venue: ModeVenue;
  network: string;
  /** the venue as people say it: Hyperliquid, Solana, Arbitrum, Base, Ethereum */
  name: string;
  /** why it is practice, in one sentence; null when live */
  reason: string | null;
  /** true when switching a key on in Keys would make it live */
  fixInKeys: boolean;
}

const EVM_NAME: Record<string, string> = { arbitrum: "Arbitrum", base: "Base", ethereum: "Ethereum", sepolia: "Sepolia", "base-sepolia": "Base Sepolia" };
const SWITCH: Record<ModeVenue, string> = { hyperliquid: "hl.mainnet_enabled", solana: "sol.mainnet_enabled", evm: "evm.mainnet_enabled" };
const NET_KEY: Record<ModeVenue, string> = { hyperliquid: "hl.network", solana: "sol.network", evm: "evm.default_network" };
const FALLBACK: Record<ModeVenue, string> = { hyperliquid: "mainnet", solana: "mainnet", evm: "arbitrum" };

export const venueName = (venue: string, network: string) => (venue === "hyperliquid" ? "Hyperliquid" : venue === "solana" ? "Solana" : EVM_NAME[network] ?? network);

/** The network a trade on this venue goes to when it names none (config hl.network, sol.network, evm.default_network). */
export async function defaultNetworkFor(venue: ModeVenue): Promise<string> {
  const v = await config<string>(NET_KEY[venue]).catch(() => null);
  return typeof v === "string" && v ? v : FALLBACK[venue];
}

export const practiceBecause = {
  noKey: (name: string) => `Practice, because no wallet is switched on for ${name}. Turn one on in Keys.`,
  keyOff: (name: string) => `Practice, because your ${name} wallet is switched off. Turn it on in Keys.`,
  switchedOff: (name: string) => `Practice, because live trading on ${name} is switched off right now.`,
  notMainnet: (name: string) => `Practice, because live trades on ${name} run on mainnet only.`,
};

/** The default mode for one venue (and network; left out, the venue's default network). Never throws for a missing key. */
export async function defaultModeFor(userId: string, venue: ModeVenue, network?: string | null): Promise<ModeChoice> {
  const net = network || (await defaultNetworkFor(venue));
  const name = venueName(venue, net);
  const practice = (reason: string, fixInKeys: boolean): ModeChoice => ({ mode: "practice", venue, network: net, name, reason, fixInKeys });
  if (!(await isMainnet(venue, net))) return practice(practiceBecause.notMainnet(name), false);
  const on = (await config<boolean>(SWITCH[venue]).catch(() => false)) === true;
  if (!on) return practice(practiceBecause.switchedOff(name), false);
  let acct: any = null;
  try { acct = await liveAccount(userId, venue, net); } catch (e) {
    if (e instanceof KeyError) return practice(practiceBecause.keyOff(name), true);
    throw e;
  }
  if (!acct) return practice(practiceBecause.noKey(name), true);
  return { mode: "live", venue, network: net, name, reason: null, fixInKeys: false };
}

/** The default for every venue at its default network, and the one mode a page opens on: live when any venue is live. */
export async function defaultModes(userId: string): Promise<{ mode: TradeMode; reason: string | null; venues: Record<ModeVenue, ModeChoice> }> {
  const [hyperliquid, solana, evm] = await Promise.all((["hyperliquid", "solana", "evm"] as const).map((v) => defaultModeFor(userId, v)));
  const venues = { hyperliquid: hyperliquid!, solana: solana!, evm: evm! };
  const live = Object.values(venues).some((c) => c.mode === "live");
  return { mode: live ? "live" : "practice", reason: live ? null : (venues.hyperliquid.reason), venues };
}

/**
 * The default mode a strategy starts in: live only when every venue and network its actions trade on is live by
 * the rule above; otherwise practice, with the reason of the first venue that is not. A strategy with no actions
 * (a watch) only alerts.
 */
export async function defaultModeForDraft(userId: string, draft: { actions?: { venue: string; network?: string | null }[]; watch?: boolean }): Promise<{ mode: TradeMode | "alerts"; reason: string | null }> {
  const actions = draft.actions ?? [];
  if (draft.watch || actions.length === 0) return { mode: "alerts", reason: null };
  const seen = new Set<string>();
  for (const a of actions) {
    if (a.venue !== "hyperliquid" && a.venue !== "solana" && a.venue !== "evm") return { mode: "practice", reason: `Practice, because tome cannot trade ${a.venue} live.` };
    const key = `${a.venue}:${a.network ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const c = await defaultModeFor(userId, a.venue, a.network ?? null);
    if (c.mode !== "live") return { mode: "practice", reason: c.reason };
  }
  return { mode: "live", reason: null };
}
