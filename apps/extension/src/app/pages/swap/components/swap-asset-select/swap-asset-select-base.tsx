import { useNavigate } from 'react-router';

import { useField, useFormikContext } from 'formik';

import { formatUnits } from '@shared/cadre/constants';
import type { SwapFormValues } from '@shared/models/form.model';
import { RouteUrls } from '@shared/route-urls';

import { AssetAvatar } from '@app/components/asset-avatar';
import { useBalances } from '@app/query/cadre/hooks';

import { bridgeQuote, swapAsset, swapBalance } from '../../swap.assets';
import { SwapAmountField } from './components/swap-amount-field';
import { SwapAssetSelectLayout } from './components/swap-asset-select.layout';

const maxAvailableTooltip = 'Amount you can spend now. Click to use it all.';

export function SwapAssetSelectBase() {
  const { setFieldValue, values } = useFormikContext<SwapFormValues>();
  const [, amountMeta] = useField('swapAmountBase');
  const navigate = useNavigate();
  const { data: b } = useBalances();
  const id = values.swapAssetBase ?? 'spl';
  const a = swapAsset(id);
  const bal = swapBalance(b, id);
  // SOL also pays the buy's fee and first-time token account rent: keep 0.01 SOL back
  const reserve = id === 'sol' ? 10_000_000n : 0n;
  const max = bal === null ? null : bal > reserve ? bal - reserve : 0n;
  const formatted = bal === null ? '-' : formatUnits(bal, a.decimals, a.decimals);

  async function onMax() {
    if (max === null) return;
    const v = formatUnits(max, a.decimals, a.decimals).replace(/,/g, '');
    await setFieldValue('swapAmountBase', v);
    if (id !== 'sol') await setFieldValue('swapAmountQuote', bridgeQuote(v, id));
  }

  return (
    <SwapAssetSelectLayout
      caption="Available balance"
      error={amountMeta.error}
      icon={<AssetAvatar asset={id} />}
      name="swapAmountBase"
      onSelectAsset={() => navigate(RouteUrls.SwapAssetSelectBase)}
      onClickHandler={onMax}
      showError={!!amountMeta.error && amountMeta.touched}
      swapAmountInput={<SwapAmountField name="swapAmountBase" caption={a.network} />}
      symbol={a.symbol}
      title="You pay"
      tooltipLabel={maxAvailableTooltip}
      value={formatted}
    />
  );
}
