import { useLocation, useNavigate } from 'react-router';

import { IconButton, InboxIcon, PaperPlaneIcon } from '@kit/ui';
import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { Flex } from 'kit-styles/jsx';

import { RouteUrls } from '@shared/route-urls';

export function AccountActions() {
  const navigate = useNavigate();
  const location = useLocation();

  return (
    <Flex gap={{ base: 'space.01', md: 'space.04' }} py="space.04" justifyContent="flex-start">
      <IconButton
        data-testid={HomePageSelectors.SendCryptoAssetBtn}
        label="Send"
        icon={<PaperPlaneIcon />}
        onClick={() => navigate(RouteUrls.SendCryptoAsset)}
      />
      <IconButton
        data-testid={HomePageSelectors.ReceiveCryptoAssetBtn}
        icon={<InboxIcon />}
        label="Receive"
        onClick={() => navigate(RouteUrls.Receive, { state: { backgroundLocation: location } })}
      />
    </Flex>
  );
}
