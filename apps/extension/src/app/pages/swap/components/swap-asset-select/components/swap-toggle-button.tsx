import { useNavigate } from 'react-router';

import { styled } from 'cadre-styles/jsx';
import { useFormikContext } from 'formik';

import { ArrowsRepeatLeftRightIcon } from '@cadre/ui';

import type { SwapFormValues } from '@shared/models/form.model';
import { swapPath } from '@shared/route-urls';

import { bridgeQuote } from '../../../swap.assets';

/** Flips the bridge direction (Solana <-> agent chain). */
export function SwapToggleButton() {
  const { setFieldValue, values } = useFormikContext<SwapFormValues>();
  const navigate = useNavigate();

  async function onToggleSwapAssets() {
    const base = values.swapAssetQuote;
    const quote = values.swapAssetBase;
    if (!base || !quote || base === 'sol' || quote === 'sol') return;
    await setFieldValue('swapAssetBase', base);
    await setFieldValue('swapAssetQuote', quote);
    await setFieldValue('swapAmountQuote', bridgeQuote(values.swapAmountBase, base));
    void navigate(swapPath(base, quote), { replace: true });
  }

  return (
    <styled.button
      alignSelf="flex-start"
      onClick={onToggleSwapAssets}
      type="button"
      data-testid="swap-toggle"
    >
      <ArrowsRepeatLeftRightIcon transform="rotate(90)" variant="small" />
    </styled.button>
  );
}
