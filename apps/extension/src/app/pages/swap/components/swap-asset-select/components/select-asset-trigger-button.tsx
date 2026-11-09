import type React from 'react';

import { SwapSelectors } from '@tests/selectors/swap.selectors';
import { HStack, styled } from 'cadre-styles/jsx';
import { useField } from 'formik';

import { Avatar, Button, ChevronDownIcon } from '@cadre/ui';

interface SelectAssetTriggerButtonProps {
  icon?: React.ReactNode;
  name: string;
  onSelectAsset(): void;
  symbol: string;
}
export function SelectAssetTriggerButton({
  icon,
  name,
  onSelectAsset,
  symbol,
}: SelectAssetTriggerButtonProps) {
  const [field] = useField(name);
  const fallback = symbol.slice(0, 2);

  return (
    <Button
      data-testid={SwapSelectors.SelectAssetTriggerBtn}
      onClick={onSelectAsset}
      p="space.02"
      variant="ghost"
      {...field}
    >
      <HStack>
        {icon ?? <Avatar fallback={fallback} />}
        <styled.span data-testid={SwapSelectors.SelectedAssetSymbol} textStyle="label.01">
          {symbol}
        </styled.span>
        <ChevronDownIcon variant="small" />
      </HStack>
    </Button>
  );
}
