import { useNavigate } from 'react-router';

import { SwapSelectors } from '@tests/selectors/swap.selectors';
import { Stack } from 'cadre-styles/jsx';
import { useFormikContext } from 'formik';

import { Sheet, SheetHeader } from '@cadre/ui';

import type { SwapFormValues } from '@shared/models/form.model';
import { swapPath } from '@shared/route-urls';

import { SWAP_PAIRS } from '../../swap.context';
import { SwapAssetItem } from './components/swap-asset-item';

export function SwapAssetSheetQuote() {
  const navigate = useNavigate();
  const { setFieldValue, values } = useFormikContext<SwapFormValues>();
  const base = values.swapAssetBase ?? 'spl';
  const onClose = () => navigate('..', { relative: 'path' });

  return (
    <Sheet
      isShowing
      onClose={onClose}
      header={
        <SheetHeader
          title={
            <>
              Choose asset <br /> to receive
            </>
          }
          variant="large"
          onClose={onClose}
        />
      }
    >
      <Stack mb="space.05" p="space.05" width="100%" data-testid={SwapSelectors.SwapAssetList}>
        {SWAP_PAIRS[base].map(id => (
          <SwapAssetItem
            key={id}
            asset={id}
            onClick={async () => {
              await setFieldValue('swapAssetQuote', id);
              void navigate(swapPath(base, id), { replace: true });
            }}
          />
        ))}
      </Stack>
    </Sheet>
  );
}
