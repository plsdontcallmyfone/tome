import { useNavigate } from 'react-router';

import { styled } from 'cadre-styles/jsx';
import { useFormikContext } from 'formik';

import { SOL_DECIMALS, SPL_DECIMALS, formatUnits } from '@shared/cadre/constants';
import type { SwapFormValues } from '@shared/models/form.model';
import { RouteUrls } from '@shared/route-urls';

import { AssetAvatar } from '@app/components/asset-avatar';
import { LoadingSpinner } from '@app/components/loading-spinner';
import { useBalances } from '@app/query/cadre/hooks';

import { swapAsset, swapBalance } from '../../swap.assets';
import { isBuy, isSell, useSwapContext } from '../../swap.context';
import { SwapAmountField } from './components/swap-amount-field';
import { SwapAssetSelectLayout } from './components/swap-asset-select.layout';

export function SwapAssetSelectQuote() {
  const { values } = useFormikContext<SwapFormValues>();
  const { quote, sellQuote, isFetchingQuote } = useSwapContext();
  const navigate = useNavigate();
  const { data: b } = useBalances();
  const id = values.swapAssetQuote ?? 'cadre';
  const a = swapAsset(id);
  const bal = swapBalance(b, id);
  const buy = isBuy(values.swapAssetBase);
  const sell = isSell(values.swapAssetBase, values.swapAssetQuote);
  const pump = buy || sell;

  return (
    <SwapAssetSelectLayout
      caption={pump ? 'Quote before pool fee' : 'You have'}
      icon={<AssetAvatar asset={id} />}
      name="swapAmountQuote"
      onSelectAsset={() => navigate(RouteUrls.SwapAssetSelectQuote)}
      showToggle={!pump}
      swapAmountInput={
        pump && isFetchingQuote && !(buy ? quote : sellQuote) ? (
          <LoadingSpinner justifyContent="flex-end" size="sm" />
        ) : buy ? (
          <SwapAmountFieldStatic
            value={quote ? formatUnits(quote.tokensOutSpl, SPL_DECIMALS, 2) : ''}
          />
        ) : sell ? (
          <SwapAmountFieldStatic
            value={sellQuote ? formatUnits(sellQuote.solOutLamports, SOL_DECIMALS, 6) : ''}
          />
        ) : (
          <SwapAmountField name="swapAmountQuote" isDisabled caption={a.network} />
        )
      }
      symbol={a.symbol}
      title="You receive"
      value={bal === null ? '0' : formatUnits(bal, a.decimals, 4)}
    />
  );
}

function SwapAmountFieldStatic({ value }: { value: string }) {
  return (
    <styled.span data-testid="swap-amount-quote" textStyle="heading.05">
      {value || '0'}
    </styled.span>
  );
}
