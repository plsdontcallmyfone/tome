import { useLocation, useNavigate } from 'react-router';

import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { Flex } from 'cadre-styles/jsx';

import {
  ArrowsRepeatLeftRightIcon,
  CreditCardIcon,
  IconButton,
  InboxIcon,
  PaperPlaneIcon,
} from '@cadre/ui';

import { RouteUrls, swapPath } from '@shared/route-urls';

export function AccountActions() {
  const navigate = useNavigate();
  const location = useLocation();

  return (
    <Flex gap={{ base: 'space.01', md: 'space.04' }} py="space.04" justifyContent="space-between">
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
      <IconButton
        data-testid={HomePageSelectors.BuyBtn}
        icon={<CreditCardIcon />}
        label="Buy"
        onClick={() => navigate(swapPath('sol', 'spl'))}
      />
      <IconButton
        data-testid={HomePageSelectors.SwapBtn}
        icon={<ArrowsRepeatLeftRightIcon />}
        label="Swap"
        onClick={() => navigate(swapPath('spl', 'cadre'))}
      />
    </Flex>
  );
}
