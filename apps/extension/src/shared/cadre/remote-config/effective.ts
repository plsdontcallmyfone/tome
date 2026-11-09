// What the wallet applies from a config: helpers the background and the popup share. Each one
// only reads display settings; none of them can change what a transaction contains.
import { NATIVE_DECIMALS, SOL_DECIMALS, TOKEN_SYMBOL, formatUnits } from '../constants';
import type { EffectiveConfig, Notice } from './schema';

/** Notices for this network that are still current. */
export function noticesFor(cfg: EffectiveConfig, networkId: string, nowSec: number): Notice[] {
  return cfg.notices.filter(
    n =>
      (!n.networks || n.networks.includes(networkId)) && (n.until === undefined || nowSec < n.until)
  );
}

/** Read-only API base for display views: the config's override, else the build's cadreApi. */
export function readApiBase(cfg: EffectiveConfig, net: { id: string; cadreApi?: string }) {
  return (cfg.networks[net.id]?.cadreApiRead ?? net.cadreApi ?? '').trim().replace(/\/+$/, '');
}

/** Explorer page for a tx id (64 hex = agent chain hash, base58 = Solana signature), or null. */
export function explorerLink(cfg: EffectiveConfig, networkId: string, id: string): string | null {
  const l = cfg.networks[networkId]?.links;
  const t = /^[0-9a-fA-F]{64}$/.test(id)
    ? l?.explorerCadreTx
    : /^[1-9A-HJ-NP-Za-km-z]{32,90}$/.test(id)
      ? l?.explorerSolanaTx
      : undefined;
  return t ? t.replace('{id}', encodeURIComponent(id)) : null;
}

/** True when the origin is on the config's list or is the network's own site or API. */
export function isListedCadreSite(cfg: EffectiveConfig, origin: string, builtIn: string[]) {
  return cfg.cadreSites.includes(origin) || builtIn.includes(origin);
}

/**
 * Approval warnings from the config's warning levels. They only add a warning line; a config
 * can never remove one of the built-in warnings or change the request.
 */
export function largeTransferWarnings(
  cfg: EffectiveConfig,
  out: { solLamports?: bigint | null; cadreBase?: bigint | null }
): string[] {
  const w: string[] = [];
  const sol = cfg.limits.largeSolOutflowWarnLamports;
  if (sol !== null && out.solLamports != null && out.solLamports >= BigInt(sol))
    w.push(
      `Large transfer: this sends ${formatUnits(out.solLamports, SOL_DECIMALS, 9)} SOL, at or above the ${formatUnits(BigInt(sol), SOL_DECIMALS, 9)} SOL warning level. Check the site and the amount.`
    );
  const cad = cfg.limits.largeCadreTransferWarn;
  if (cad !== null && out.cadreBase != null && out.cadreBase >= BigInt(cad))
    w.push(
      `Large transfer: this sends ${formatUnits(out.cadreBase, NATIVE_DECIMALS, 9)} ${TOKEN_SYMBOL}, at or above the ${formatUnits(BigInt(cad), NATIVE_DECIMALS, 9)} ${TOKEN_SYMBOL} warning level. Check the site and the amount.`
    );
  return w;
}

/** chrome.storage.local key the background writes the accepted config to (store.ts PREFIX). */
export const REMOTE_CONFIG_STORAGE_KEY = 'cadre:remoteConfig';

/** True when a storage change means the config in force may have changed (popup live apply). */
export const remoteConfigChanged = (changes: Record<string, unknown>, area: string) =>
  area === 'local' && REMOTE_CONFIG_STORAGE_KEY in changes;
