import { SwapSelectors } from '@tests/selectors/swap.selectors';
import { Stack, styled } from 'cadre-styles/jsx';
import { useField, useFormikContext } from 'formik';

import type { SwapFormValues } from '@shared/models/form.model';

import { bridgeQuote } from '../../../swap.assets';

interface SwapAmountFieldProps {
  caption?: string;
  isDisabled?: boolean;
  name: 'swapAmountBase' | 'swapAmountQuote';
}
export function SwapAmountField({ caption, isDisabled, name }: SwapAmountFieldProps) {
  const { setFieldValue, values } = useFormikContext<SwapFormValues>();
  const [field, meta] = useField(name);
  const showError = name === 'swapAmountBase' && !!meta.error && meta.touched;

  return (
    <Stack alignItems="flex-end" gap="space.01" width={['50%', '60%']}>
      <styled.input
        _disabled={{ color: 'ink.text-subdued' }}
        autoComplete="off"
        bg="ink.background-primary"
        border="none"
        color={showError ? 'red.action-primary-default' : 'ink.text-primary'}
        data-testid={
          name === 'swapAmountBase' ? SwapSelectors.SwapAmountInput : 'swap-amount-quote'
        }
        display="block"
        disabled={isDisabled}
        id={name}
        maxLength={20}
        p="0px"
        placeholder="0"
        ring="none"
        textAlign="right"
        textStyle="heading.05"
        width="100%"
        inputMode="decimal"
        {...field}
        onChange={e => {
          field.onChange(e);
          if (name === 'swapAmountBase' && values.swapAssetBase !== 'sol')
            void setFieldValue(
              'swapAmountQuote',
              bridgeQuote(e.currentTarget.value, values.swapAssetBase ?? 'spl')
            );
        }}
      />
      {caption ? (
        <styled.span color="ink.text-subdued" textStyle="caption.01">
          {caption}
        </styled.span>
      ) : null}
    </Stack>
  );
}
