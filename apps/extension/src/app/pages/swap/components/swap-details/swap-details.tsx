import { useFormikContext } from 'formik';

import { SOL_DECIMALS, SPL_DECIMALS, TOKEN_SYMBOL, formatUnits } from '@shared/cadre/constants';
import type { SwapFormValues } from '@shared/models/form.model';

import { useFees, useWalletState } from '@app/query/cadre/hooks';

import { isBuy, isSell, slippageBps, useSwapContext, venueLabel } from '../../swap.context';
import { SwapDetailLayout } from './swap-detail.layout';
import { SwapDetailsLayout } from './swap-details.layout';

/** Route, rate, finality and fee rows under the pair (the wallet's swap details). */
export function SwapDetails() {
  const { values } = useFormikContext<SwapFormValues>();
  const { quote, sellQuote, slippage } = useSwapContext();
  const { data: fees } = useFees();
  const st = useWalletState().data;
  const k = fees?.chain?.finalityK;
  const base = values.swapAssetBase;

  if (isSell(base, values.swapAssetQuote)) {
    const bps = slippageBps(slippage);
    return (
      <SwapDetailsLayout>
        <SwapDetailLayout
          title="Route"
          value={`Sell ${TOKEN_SYMBOL} for the native coin on Native`}
        />
        <SwapDetailLayout title="Venue" value={sellQuote ? venueLabel(sellQuote.venue) : '-'} />
        <SwapDetailLayout
          title="Quote before fee"
          tooltipLabel="Constant-product quote from the pool's reserves (Cadre API); the pool fee comes off it"
          value={
            sellQuote
              ? `${formatUnits(sellQuote.solOutLamports, SOL_DECIMALS, 9)} native coin`
              : '-'
          }
        />
        <SwapDetailLayout
          title="Slippage"
          value={bps === null ? '-' : `${(bps / 100).toFixed(2)}%`}
        />
        <SwapDetailLayout title="Minimum received" value="Fixed on review" />
        <SwapDetailLayout
          title="Network fee"
          value={`${formatUnits(fees?.solana.feePerSignature ?? '5000', 9, 9)} native coin`}
        />
        <SwapDetailLayout title="Network" value={st?.network.name ?? '-'} />
      </SwapDetailsLayout>
    );
  }

  if (isBuy(base)) {
    const bps = slippageBps(slippage);
    return (
      <SwapDetailsLayout>
        <SwapDetailLayout
          title="Route"
          value={`Buy ${TOKEN_SYMBOL} with the native coin on Native`}
        />
        <SwapDetailLayout title="Venue" value={quote ? venueLabel(quote.venue) : '-'} />
        <SwapDetailLayout
          title="Quote before fee"
          tooltipLabel="Constant-product quote from the pool's reserves (Cadre API); the pool fee comes off it"
          value={
            quote ? `${formatUnits(quote.tokensOutSpl, SPL_DECIMALS, 2)} ${TOKEN_SYMBOL}` : '-'
          }
        />
        <SwapDetailLayout
          title="Slippage"
          value={bps === null ? '-' : `${(bps / 100).toFixed(2)}%`}
        />
        <SwapDetailLayout title="Minimum received" value="Fixed on review" />
        <SwapDetailLayout
          title="Network fee"
          value={`${formatUnits(fees?.solana.feePerSignature ?? '5000', 9, 9)} native coin`}
        />
        <SwapDetailLayout title="Network" value={st?.network.name ?? '-'} />
      </SwapDetailsLayout>
    );
  }

  return (
    <SwapDetailsLayout>
      <SwapDetailLayout
        title="Route"
        value={base === 'spl' ? 'Bridge: Native to agent chain' : 'Bridge: agent chain to Native'}
      />
      <SwapDetailLayout title="Rate" value={`1 ${TOKEN_SYMBOL} = 1 ${TOKEN_SYMBOL}`} />
      <SwapDetailLayout
        title="Finality"
        tooltipLabel="The bridge acts only on events at least K blocks deep"
        value={
          base === 'spl'
            ? `Native confirmation, then relayed`
            : k
              ? `${k} blocks on the agent chain, then released on Native`
              : '-'
        }
      />
      <SwapDetailLayout
        title="Network fee"
        value={
          base === 'spl'
            ? `${formatUnits(fees?.solana.feePerSignature ?? '5000', 9, 9)} native coin`
            : fees?.chain
              ? `${formatUnits(fees.chain.minFee, 9, 9)} ${TOKEN_SYMBOL}`
              : '-'
        }
      />
      <SwapDetailLayout title="Network" value={st?.network.name ?? '-'} />
    </SwapDetailsLayout>
  );
}
