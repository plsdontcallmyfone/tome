import { useEffect } from 'react';

import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { Box } from 'cadre-styles/jsx';
import { useField, useFormikContext } from 'formik';

import { Input } from '@cadre/ui';

import type { SendFormValues } from '@shared/models/form.model';

interface RecipientAddressTypeFieldProps {
  label?: string;
  name: string;
  onBlur?(): void;
  placeholder: string;
  topInputOverlay?: React.JSX.Element;
  rightLabel?: React.JSX.Element;
}
export function RecipientAddressTypeField({
  name,
  placeholder,
  topInputOverlay,
  rightLabel,
  onBlur,
}: RecipientAddressTypeFieldProps) {
  const [field] = useField(name);
  const { setFieldValue } = useFormikContext<SendFormValues>();

  useEffect(() => {
    void setFieldValue(name, field.value.trim());
  }, [name, field.value, setFieldValue]);

  return (
    <Box width="100%" position="relative" mb="space.02">
      <Input.Root shrink>
        {rightLabel && (
          <Box pos="absolute" right="space.03" zIndex={15} top="9px">
            {rightLabel}
          </Box>
        )}
        {topInputOverlay && <Input.Label>{topInputOverlay}</Input.Label>}
        <Input.Field
          data-testid={SendCryptoAssetSelectors.RecipientFieldInput}
          placeholder={placeholder}
          {...field}
          onBlur={e => {
            field.onBlur(e);
            onBlur?.();
          }}
        />
      </Input.Root>
    </Box>
  );
}
