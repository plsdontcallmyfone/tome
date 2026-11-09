// The three assets the wallet holds, in the wallet's asset-list terms.
import {
  CHAIN_NAME,
  NATIVE_DECIMALS,
  SOL_DECIMALS,
  SPL_DECIMALS,
  TOKEN_SYMBOL,
} from '@shared/cadre/constants';
import { displayCx } from '@shared/cadre/core/cx-address';
import type { Balances } from '@shared/cadre/types';

export type AssetId = 'cadre' | 'spl' | 'sol';

interface WalletAsset {
  id: AssetId;
  symbol: string;
  name: string;
  /** network label shown as the row caption */
  network: string;
  decimals: number;
  /** avatar fallback text (no token images: the wallet's fallback avatar) */
  avatar: string;
}

export const ASSETS: Record<AssetId, WalletAsset> = {
  cadre: {
    id: 'cadre',
    symbol: TOKEN_SYMBOL,
    name: TOKEN_SYMBOL,
    network: CHAIN_NAME,
    decimals: NATIVE_DECIMALS,
    avatar: TOKEN_SYMBOL.slice(0, 1),
  },
  spl: {
    id: 'spl',
    symbol: TOKEN_SYMBOL,
    name: TOKEN_SYMBOL,
    network: 'Native',
    decimals: SPL_DECIMALS,
    avatar: TOKEN_SYMBOL.slice(0, 1),
  },
  sol: {
    id: 'sol',
    symbol: 'Native',
    name: 'Native coin',
    network: 'Native',
    decimals: SOL_DECIMALS,
    avatar: 'N',
  },
};

/** Assets listed on the home, send and receive screens: CADRE only (owner 2026-11-04: the gas coin
 * stays off the main screens; it appears only where it is spent, as "Native coin"). */
export const LISTED_ASSETS: AssetId[] = ['cadre', 'spl'];

export const isAssetId = (s: string | undefined): s is AssetId =>
  s === 'cadre' || s === 'spl' || s === 'sol';

/** Balance of an asset in its base units, or null while unknown. */
export function assetBalance(b: Balances | undefined, id: AssetId): bigint | null {
  if (!b) return null;
  const v = id === 'cadre' ? b.native : id === 'spl' ? b.token : b.sol;
  return v === null || v === undefined ? null : BigInt(v);
}

/**
 * The address to show and copy for an asset: the Cadre chain shows the checksummed Cx form
 * (Cadre repo SPEC 2.1), Solana assets the same key in base58. `base58` is the stored account key.
 */
export function assetAddress(id: AssetId, base58: string): string {
  if (id !== 'cadre' || !base58) return base58;
  return displayCx(base58) ?? base58;
}
