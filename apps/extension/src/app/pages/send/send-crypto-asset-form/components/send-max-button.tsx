import { useCallback } from 'react';

import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { Box } from 'cadre-styles/jsx';
import { useField } from 'formik';

import { Link } from '@cadre/ui';

import { useToast } from '@app/features/toasts/use-toast';

interface SendMaxButtonProps {
  /** max sendable, as a decimal string in the asset's units; null = unknown */
  sendMaxBalance: string | null;
}
export function SendMaxButton({ sendMaxBalance }: SendMaxButtonProps) {
  const [, , amountFieldHelpers] = useField('amount');
  const toast = useToast();

  const onSendMax = useCallback(() => {
    if (!sendMaxBalance || Number(sendMaxBalance) <= 0) {
      toast.error('Zero balance');
      return;
    }
    return amountFieldHelpers.setValue(sendMaxBalance);
  }, [amountFieldHelpers, sendMaxBalance, toast]);

  return (
    <Box>
      <Link
        data-testid={SendCryptoAssetSelectors.SendMaxBtn}
        onClick={onSendMax}
        textStyle="label.02"
        variant="underlined"
      >
        Send max
      </Link>
    </Box>
  );
}
