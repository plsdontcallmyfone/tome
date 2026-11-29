// Mainnet gates for Hyperliquid and EVM (owner, 2026-11-29: a capped real-money test "all around"; Solana mainnet has
// its own gate in venues/jupiter.ts). Each venue's mainnet is open only while its switch is on, and every live open is
// held to a per-trade and a per-UTC-day cap in USD. All three are config rows (migration 0028):
//   hyperliquid: hl.mainnet_enabled, hl.mainnet_max_trade_usd (margin), hl.mainnet_max_daily_usd
//   evm:         evm.mainnet_enabled, evm.mainnet_max_trade_usd, evm.mainnet_max_daily_usd  (networks: evm.mainnet_networks)
// Checked when a request is made AND again when it is prepared for signing, so a switch turned off in between wins.
// Hyperliquid's own client also refuses to relay to mainnet unless HL_ALLOW_MAINNET=1 is set for the process.
import { config, one } from "@tome/db";

export type GatedVenue = "hyperliquid" | "evm";
const PREFIX: Record<GatedVenue, string> = { hyperliquid: "hl", evm: "evm" };
const NAME: Record<GatedVenue, string> = { hyperliquid: "Hyperliquid mainnet", evm: "EVM mainnet" };

/** The EVM networks that are mainnets (everything else on the evm venue is a testnet). */
export async function evmMainnets(): Promise<string[]> {
  const v = await config<unknown>("evm.mainnet_networks").catch(() => []);
  return Array.isArray(v) ? v.map(String) : [];
}

/** True when this venue and network is a mainnet. */
export async function isMainnet(venue: string, network: string | null | undefined): Promise<boolean> {
  if (venue === "hyperliquid") return network === "mainnet";
  if (venue === "evm") return (await evmMainnets()).includes(String(network));
  return false;
}

export interface MainnetCapsView { venue: GatedVenue; maxTradeUsd: number; maxDailyUsd: number; spentTodayUsd: number }

/** The switch is on, the trade fits the per-trade cap, and today's live opens plus this one fit the daily cap. */
export async function checkMainnetGate(venue: GatedVenue, userId: string, usd: number): Promise<MainnetCapsView> {
  const p = PREFIX[venue];
  const on = (await config<boolean>(`${p}.mainnet_enabled`).catch(() => false)) === true;
  if (!on) throw new Error(`${NAME[venue]} is switched off. tome trades on testnets there for now.`);
  const nets = venue === "hyperliquid" ? ["mainnet"] : await evmMainnets();
  const [maxTrade, maxDaily, spent] = await Promise.all([
    config<number>(`${p}.mainnet_max_trade_usd`),
    config<number>(`${p}.mainnet_max_daily_usd`),
    one<{ usd: string | null }>(
      `select coalesce(sum(o.size_usd), 0) as usd from orders o join accounts a on a.id = o.account_id
        where a.user_id = $1 and a.venue = $2 and a.network = any($3::text[]) and o.mode = 'live' and o.status = 'filled'
          and o.created_at >= (date_trunc('day', now() at time zone 'utc') at time zone 'utc')
          and not (o.request ? 'close')`,
      [userId, venue, nets],
    ),
  ]);
  const c = { venue, maxTradeUsd: Number(maxTrade), maxDailyUsd: Number(maxDaily), spentTodayUsd: Number(spent?.usd ?? 0) };
  const money = (n: number) => `$${+n.toFixed(2)}`;
  if (!(usd <= c.maxTradeUsd)) throw new Error(`A ${NAME[venue]} trade is capped at ${money(c.maxTradeUsd)}; this one is ${money(usd)}. Make it smaller.`);
  if (!(c.spentTodayUsd + usd <= c.maxDailyUsd)) {
    throw new Error(`${NAME[venue]} trades are capped at ${money(c.maxDailyUsd)} a day; ${money(c.spentTodayUsd)} is used today, so ${money(usd)} more does not fit. The cap resets at 00:00 UTC.`);
  }
  return c;
}
