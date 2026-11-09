import { SPL_DECIMALS, TOKEN_SYMBOL, formatUnits, parseUnits } from '@shared/cadre/constants';
import type { Balances } from '@shared/cadre/types';
import type { SwapAssetId } from '@shared/models/form.model';

import { ASSETS, assetBalance } from '@app/query/cadre/assets';

interface SwapAssetInfo {
  id: SwapAssetId;
  /** shown on the asset button */
  symbol: string;
  name: string;
  network: string;
  decimals: number;
  avatar: string;
}

export function swapAsset(id: SwapAssetId): SwapAssetInfo {
  const a = ASSETS[id];
  return {
    id,
    symbol: id === 'sol' ? 'Native' : `${TOKEN_SYMBOL}`,
    name: `${a.symbol} on ${a.network}`,
    network: a.network,
    decimals: a.decimals,
    avatar: a.avatar,
  };
}

export function swapBalance(b: Balances | undefined, id: SwapAssetId): bigint | null {
  return assetBalance(b, id);
}

/** Bridge quote: 1 SPL base unit = 1000 chain units, so the token amount is unchanged. */
export function bridgeQuote(amount: string, base: SwapAssetId): string {
  try {
    const decimals = base === 'cadre' ? 9 : SPL_DECIMALS;
    const x = parseUnits(amount, decimals);
    if (x <= 0n) return '';
    // agent chain -> Solana moves whole SPL units (multiples of 1000 chain units)
    const spl = base === 'cadre' ? x / 1000n : x;
    return formatUnits(spl, SPL_DECIMALS, SPL_DECIMALS).replace(/,/g, '');
  } catch {
    return '';
  }
}
