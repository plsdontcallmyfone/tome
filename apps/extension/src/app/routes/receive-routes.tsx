import { Route } from 'react-router';

import { RouteUrls } from '@shared/route-urls';

import { ReceiveAssetSheet } from '@app/pages/receive/receive-asset';
import { ReceiveSheet } from '@app/pages/receive/receive-dialog';

export const receiveRoutes = (
  <>
    <Route path={RouteUrls.Receive} element={<ReceiveSheet />} />
    <Route path={RouteUrls.ReceiveAsset} element={<ReceiveAssetSheet />} />
  </>
);
