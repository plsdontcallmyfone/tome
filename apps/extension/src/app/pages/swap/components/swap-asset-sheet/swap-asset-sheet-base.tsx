import { useNavigate } from 'react-router';

import { SwapSelectors } from '@tests/selectors/swap.selectors';
import { Stack } from 'cadre-styles/jsx';
import { useFormikContext } from 'formik';

import { Sheet, SheetHeader } from '@cadre/ui';

import type { SwapFormValues } from '@shared/models/form.model';
import { swapPath } from '@shared/route-urls';

import { SWAP_PAIRS } from '../../swap.context';
import { SwapAssetItem } from './components/swap-asset-item';

export function SwapAssetSheetBase() {
  const navigate = useNavigate();
  const { setValues, values } = useFormikContext<SwapFormValues>();
  const onClose = () => navigate('..', { relative: 'path' });

  return (
    <Sheet
      isShowing
      onClose={onClose}
      header={
        <SheetHeader
          title={
            <>
              Choose asset <br /> to swap
            </>
          }
          variant="large"
          onClose={onClose}
        />
      }
    >
      <Stack mb="space.05" p="space.05" width="100%" data-testid={SwapSelectors.SwapAssetList}>
        {(Object.keys(SWAP_PAIRS) as (keyof typeof SWAP_PAIRS)[]).map(id => (
          <SwapAssetItem
            key={id}
            asset={id}
            onClick={async () => {
              const quote = SWAP_PAIRS[id][0];
              await setValues({
                ...values,
                swapAssetBase: id,
                swapAssetQuote: quote,
                swapAmountBase: '',
                swapAmountQuote: '',
              });
              void navigate(swapPath(id, quote), { replace: true });
            }}
          />
        ))}
      </Stack>
    </Sheet>
  );
}
