import { createContext, useContext } from 'react';

import type { SwapAssetId } from '@shared/models/form.model';

/** engine `buyQuote` (src/background/cadre/cadre.ts): GET /v1/pump/quote, fee-free */
export interface BuyQuote {
  venue: 'curve' | 'pumpswap';
  solIn: string;
  tokensOutSpl: string;
  note: string | null;
}

/** engine `sellQuote` (src/background/cadre/cadre.ts): GET /v1/pump/quote?side=sell, fee-free */
export interface SellQuote {
  venue: 'curve' | 'pumpswap';
  tokensIn: string;
  solOutLamports: string;
  cappedAtRealReserve: boolean;
  note: string | null;
}

interface SwapContextValue {
  /** SOL -> CADRE and CADRE -> SOL: slippage in percent as typed */
  slippage: string;
  setSlippage(v: string): void;
  quote: BuyQuote | null;
  sellQuote: SellQuote | null;
  quoteError: string | null;
  isFetchingQuote: boolean;
  isSubmitting: boolean;
  setIsSubmitting(v: boolean): void;
}

export const SwapContext = createContext<SwapContextValue | null>(null);

export function useSwapContext() {
  const c = useContext(SwapContext);
  if (!c) throw new Error('SwapContext missing');
  return c;
}

/** Which quote assets a base asset can go to: the bridge both ways, and SOL to and from CADRE on Solana. */
export const SWAP_PAIRS: Record<SwapAssetId, SwapAssetId[]> = {
  spl: ['cadre', 'sol'],
  cadre: ['spl'],
  sol: ['spl'],
};

export const isSwapBase = (s: string | undefined): s is SwapAssetId =>
  s === 'spl' || s === 'cadre' || s === 'sol';

export const isBuy = (base: SwapAssetId | undefined) => base === 'sol';

/** CADRE on Solana -> SOL: a pump.fun / PumpSwap sell (built by the Cadre API). */
export const isSell = (base: SwapAssetId | undefined, quote: SwapAssetId | undefined) =>
  base === 'spl' && quote === 'sol';

/** A trade on pump.fun / PumpSwap (buy or sell), not the bridge. */
export const isPumpTrade = (base: SwapAssetId | undefined, quote: SwapAssetId | undefined) =>
  isBuy(base) || isSell(base, quote);

export const venueLabel = (v: string) => (v === 'curve' ? 'launch curve' : 'AMM pool');

/** Slippage percent text to basis points, or null when it is not 0 to 50. */
export function slippageBps(v: string): number | null {
  const x = Number(v.trim());
  if (!v.trim() || !Number.isFinite(x) || x < 0 || x > 50) return null;
  return Math.round(x * 100);
}
