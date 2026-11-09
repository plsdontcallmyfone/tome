import { Outlet } from 'react-router';

import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { Stack } from 'kit-styles/jsx';

import { AssetList } from '@app/features/asset-list/asset-list';

export function Assets() {
  return (
    <Stack data-testid={HomePageSelectors.AssetList}>
      <AssetList />
      <Outlet />
    </Stack>
  );
}
