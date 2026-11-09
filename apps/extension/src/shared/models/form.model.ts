export interface SendFormValues {
  amount: string;
  recipient: string;
  /** fee in the asset's chain base units (agent chain); empty = network minimum */
  fee: string;
  symbol: string;
}

export type SwapAssetId = 'cadre' | 'spl' | 'sol';

export interface SwapFormValues {
  swapAmountBase: string;
  swapAmountQuote: string;
  swapAssetBase?: SwapAssetId;
  swapAssetQuote?: SwapAssetId;
}
