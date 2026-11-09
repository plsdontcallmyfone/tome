import { Route } from 'react-router';

import { RouteUrls } from '@shared/route-urls';

import { AccountGate } from '@app/routes/account-gate';

import { SwapAssetSheetBase } from './components/swap-asset-sheet/swap-asset-sheet-base';
import { SwapAssetSheetQuote } from './components/swap-asset-sheet/swap-asset-sheet-quote';
import { SwapReview } from './components/swap-review/swap-review';
import { Swap } from './swap';
import { SwapContainer } from './swap-container';

export const swapRoutes = (
  <Route
    element={
      <AccountGate>
        <SwapContainer />
      </AccountGate>
    }
  >
    <Route path={RouteUrls.Swap} element={<Swap />}>
      <Route path={RouteUrls.SwapAssetSelectBase} element={<SwapAssetSheetBase />} />
      <Route path={RouteUrls.SwapAssetSelectQuote} element={<SwapAssetSheetQuote />} />
    </Route>
    <Route path={RouteUrls.SwapReview} element={<SwapReview />} />
  </Route>
);
