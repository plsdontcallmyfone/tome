import { Route } from 'react-router';

import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { Box, Stack } from 'kit-styles/jsx';

import { RouteUrls } from '@shared/route-urls';
import { SOL_DECIMALS, formatFixed, formatUsd, toUsd } from '@shared/tome/constants';

import { useSwitchAccountSheet } from '@app/common/switch-account/use-switch-account-sheet-context';
import { ActivityList } from '@app/features/activity-list/activity-list';
import { HyperliquidTab } from '@app/features/hyperliquid/hyperliquid-tab';
import { Assets } from '@app/pages/home/components/assets';
import { useBalances, useHlState, usePrices, useWalletState } from '@app/query/tome/hooks';
import { ModalBackgroundWrapper } from '@app/routes/components/modal-background-wrapper';
import { receiveRoutes } from '@app/routes/receive-routes';
import { useTogglePrivateMode } from '@app/store/settings/settings.actions';
import { useIsPrivateMode } from '@app/store/settings/settings.selectors';
import { AccountCard } from '@app/ui/components/account/account.card';

import { AccountActions } from './components/account-actions';
import { HomeTabs } from './components/home-tabs';

const emptyBalanceDisplay = '-.--';

const homePageModalRoutes = receiveRoutes;

/**
 * Totals for the account card: SOL in USD plus the Hyperliquid account value (USDC). Without a
 * SOL price, the SOL amount. Available = what is not held as margin (SOL + HL withdrawable).
 */
function useTotals() {
  const { data: b, isLoading } = useBalances();
  const { data: hl } = useHlState();
  const { data: prices } = usePrices();
  if (!b) return { isLoading, total: null, available: null };
  const sol = b.sol ? BigInt(b.sol) : 0n;
  const hlValue = hl && !hl.error ? Number(hl.accountValue) : 0;
  const hlFree = hl && !hl.error ? Number(hl.withdrawable) : 0;
  if (prices?.solUsd == null) {
    const s = `${formatFixed(sol, SOL_DECIMALS, 4)} SOL`;
    return { isLoading, total: s, available: s };
  }
  const solUsd = toUsd(sol, SOL_DECIMALS, prices.solUsd);
  return {
    isLoading,
    total: formatUsd(solUsd + hlValue),
    available: formatUsd(solUsd + hlFree),
  };
}

export function Home() {
  const { toggleSwitchAccount } = useSwitchAccountSheet();
  const { data: st } = useWalletState();
  const isPrivateMode = useIsPrivateMode();
  const togglePrivateMode = useTogglePrivateMode();
  const { total, available, isLoading } = useTotals();
  const fmt = (v: string | null) => v ?? emptyBalanceDisplay;

  return (
    <Stack
      data-testid={HomePageSelectors.HomePageContainer}
      px={{ base: 0, md: 'space.05' }}
      py={{ base: 0, md: 'space.07' }}
      gap={{ base: 0, md: 'space.06' }}
      width="100%"
      bg="ink.1"
      borderRadius="lg"
      animation="fadein"
      animationDuration="500ms"
    >
      <Box px={{ base: 'space.05', md: 0 }} pb={{ base: 'space.05', md: 0 }}>
        <AccountCard
          name={st?.selected?.name ?? ''}
          availableBalance={fmt(available)}
          totalBalance={fmt(total)}
          availableBalanceTooltip="SOL plus what you can withdraw from Hyperliquid (not held as margin)"
          toggleSwitchAccount={() => toggleSwitchAccount()}
          isFetchingBnsName={false}
          isLoadingBalance={isLoading && total === null}
          isBalancePrivate={isPrivateMode}
          onShowBalance={togglePrivateMode}
        >
          <AccountActions />
        </AccountCard>
      </Box>
      <HomeTabs>
        <ModalBackgroundWrapper>
          <Route index element={<Assets />} />
          <Route path={RouteUrls.Activity} element={<ActivityList />}>
            {homePageModalRoutes}
          </Route>
          <Route path={RouteUrls.Hyperliquid} element={<HyperliquidTab />}>
            {homePageModalRoutes}
          </Route>
          {homePageModalRoutes}
        </ModalBackgroundWrapper>
      </HomeTabs>
    </Stack>
  );
}
