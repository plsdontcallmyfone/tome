// The assets the wallet holds, in the wallet's asset-list terms. SOL on Solana for now;
// Hyperliquid balances live in the Hyperliquid tab.
import { SOL_DECIMALS } from '@shared/tome/constants';
import type { Balances } from '@shared/tome/types';

export type AssetId = 'sol';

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
  sol: {
    id: 'sol',
    symbol: 'SOL',
    name: 'Solana',
    network: 'Solana devnet',
    decimals: SOL_DECIMALS,
    avatar: 'S',
  },
};

/** Assets listed on the home, send and receive screens. */
export const LISTED_ASSETS: AssetId[] = ['sol'];

export const isAssetId = (s: string | undefined): s is AssetId => s === 'sol';

/** Balance of an asset in its base units, or null while unknown. */
export function assetBalance(b: Balances | undefined, _id: AssetId): bigint | null {
  if (!b) return null;
  return b.sol === null || b.sol === undefined ? null : BigInt(b.sol);
}

/** The address to show and copy for an asset (Solana base58). */
export function assetAddress(_id: AssetId, base58: string): string {
  return base58;
}
