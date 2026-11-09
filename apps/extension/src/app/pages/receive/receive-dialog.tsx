import { useNavigate } from 'react-router';

import { Box, Stack } from 'cadre-styles/jsx';

import { Sheet, SheetHeader } from '@cadre/ui';

import { RouteUrls } from '@shared/route-urls';

import { copyToClipboard } from '@app/common/hooks/use-copy-to-clipboard';
import { useLocationState } from '@app/common/hooks/use-location-state';
import { AssetAvatar } from '@app/components/asset-avatar';
import { useToast } from '@app/features/toasts/use-toast';
import { ASSETS, LISTED_ASSETS, assetAddress } from '@app/query/cadre/assets';
import { useWalletState } from '@app/query/cadre/hooks';
import { useBackgroundLocationRedirect } from '@app/routes/hooks/use-background-location-redirect';

import { ReceiveItem } from './components/receive-item';

const receiveTabStyle = {
  mt: 'space.03',
  paddingX: 'space.05',
  pb: 'space.05',
  minHeight: '260px',
};

/** The wallet's "Choose asset to receive" sheet: one row per asset, same ed25519 address. */
export function ReceiveSheet() {
  useBackgroundLocationRedirect();
  const backgroundLocation = useLocationState<Location>('backgroundLocation');
  const navigate = useNavigate();
  const toast = useToast();
  const address = useWalletState().data?.selected?.address ?? '';
  const close = () => navigate(backgroundLocation ?? '..');

  return (
    <Sheet
      header={
        <SheetHeader
          variant="large"
          title={
            <>
              Choose asset <br /> to receive
            </>
          }
          onClose={close}
        />
      }
      onClose={close}
      isShowing
    >
      <Box mb={{ base: '96px', md: 'unset' }} {...receiveTabStyle}>
        <Stack>
          {LISTED_ASSETS.map(id => (
            <ReceiveItem
              key={id}
              address={assetAddress(id, address)}
              icon={<AssetAvatar asset={id} />}
              title={`${ASSETS[id].symbol} on ${ASSETS[id].network}`}
              dataTestId={`receive-qr-${id}`}
              onCopyAddress={async () => {
                if (await copyToClipboard(assetAddress(id, address)))
                  toast.success('Address copied');
                else toast.error('Could not copy the address');
              }}
              onClickQrCode={() =>
                navigate(`${RouteUrls.Home}${RouteUrls.Receive}/${id}`, {
                  state: { backgroundLocation },
                })
              }
            />
          ))}
        </Stack>
      </Box>
    </Sheet>
  );
}
