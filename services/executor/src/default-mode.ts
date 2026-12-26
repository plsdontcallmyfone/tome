// Whether a venue is ready for a live trade (owner 2026-12-26: every trade is live, there is no other money).
//
// Ready, one venue and network at a time, when the venue's network is a mainnet, its admin kill switch is on, and
// the user has a registered signer for it that is switched on (liveAccount(), the same account a live trade would
// use). Otherwise one plain sentence says why: a key to turn on in Keys, or a market not open for live trading yet.
// This only reads. Every live trade still goes through requestTrade (limits), the user's approval and their
// device's signature; nothing here signs, prepares or moves anything.
import { config } from "@tome/db";
import { KeyError, liveAccount } from "./live-account.ts";
import { isMainnet } from "./mainnet.ts";

export type ModeVenue = "hyperliquid" | "solana" | "evm";

export interface VenueReady {
  venue: ModeVenue;
  network: string;
  /** the venue as people say it: Hyperliquid, Solana, Arbitrum, Base, Ethereum */
  name: string;
  /** true when a live trade can be asked for here right now */
  ready: boolean;
  /** why it is not ready, in one sentence; null when ready */
  reason: string | null;
  /** true when switching a key on in Keys would make it ready */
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

export const notReadyBecause = {
  noKey: (name: string) => `Turn on a trading key for ${name} on the Keys page.`,
  keyOff: (name: string) => `Your ${name} key is switched off. Turn on a trading key on the Keys page.`,
  notOpen: (name: string) => `This market isn't open for live trading yet: live trading on ${name} is switched off right now.`,
  notMainnet: (name: string) => `This market isn't open for live trading yet: live trades on ${name} run on mainnet only.`,
};

/** Whether one venue (and network; left out, the venue's default network) is ready for a live trade. Never throws for a missing key. */
export async function venueReady(userId: string, venue: ModeVenue, network?: string | null): Promise<VenueReady> {
  const net = network || (await defaultNetworkFor(venue));
  const name = venueName(venue, net);
  const no = (reason: string, fixInKeys: boolean): VenueReady => ({ venue, network: net, name, ready: false, reason, fixInKeys });
  if (!(await isMainnet(venue, net))) return no(notReadyBecause.notMainnet(name), false);
  const on = (await config<boolean>(SWITCH[venue]).catch(() => false)) === true;
  if (!on) return no(notReadyBecause.notOpen(name), false);
  let acct: any = null;
  try { acct = await liveAccount(userId, venue, net); } catch (e) {
    if (e instanceof KeyError) return no(notReadyBecause.keyOff(name), true);
    throw e;
  }
  if (!acct) return no(notReadyBecause.noKey(name), true);
  return { venue, network: net, name, ready: true, reason: null, fixInKeys: false };
}

/** Readiness of every venue at its default network. */
export async function readyVenues(userId: string): Promise<Record<ModeVenue, VenueReady>> {
  const [hyperliquid, solana, evm] = await Promise.all((["hyperliquid", "solana", "evm"] as const).map((v) => venueReady(userId, v)));
  return { hyperliquid: hyperliquid!, solana: solana!, evm: evm! };
}

/**
 * The mode a strategy's Start control opens on: live when every venue and network its actions trade on is ready;
 * otherwise alerts, with the reason of the first venue that is not. A strategy with no actions (a watch) only alerts.
 * Live never fills on its own: every order it wants becomes a trade request the user approves.
 */
export async function defaultModeForDraft(userId: string, draft: { actions?: { venue: string; network?: string | null }[]; watch?: boolean }): Promise<{ mode: "alerts" | "live"; reason: string | null }> {
  const actions = draft.actions ?? [];
  if (draft.watch || actions.length === 0) return { mode: "alerts", reason: null };
  const seen = new Set<string>();
  for (const a of actions) {
    if (a.venue !== "hyperliquid" && a.venue !== "solana" && a.venue !== "evm") return { mode: "alerts", reason: `tome cannot trade ${a.venue} live.` };
    const key = `${a.venue}:${a.network ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const c = await venueReady(userId, a.venue, a.network ?? null);
    if (!c.ready) return { mode: "alerts", reason: c.reason };
  }
  return { mode: "live", reason: null };
}
