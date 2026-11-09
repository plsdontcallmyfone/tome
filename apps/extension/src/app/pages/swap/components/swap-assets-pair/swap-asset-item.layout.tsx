import type React from 'react';

import { SwapSelectors } from '@tests/selectors/swap.selectors';
import { HStack, styled } from 'cadre-styles/jsx';

import { Flag } from '@cadre/ui';

interface SwapAssetItemLayoutProps {
  caption: string;
  icon: React.ReactNode;
  symbol: string;
  value: string;
}
export function SwapAssetItemLayout({ caption, icon, symbol, value }: SwapAssetItemLayoutProps) {
  return (
    <Flag img={icon} spacing="space.03" width="100%">
      <styled.span color="ink.text-subdued" textStyle="caption.01">
        {caption}
      </styled.span>
      <HStack alignItems="center" justifyContent="space-between">
        <styled.span data-testid={SwapSelectors.SwapDetailsSymbol} textStyle="heading.05">
          {symbol}
        </styled.span>
        <styled.span data-testid={SwapSelectors.SwapDetailsAmount} textStyle="heading.05">
          {value}
        </styled.span>
      </HStack>
    </Flag>
  );
}
