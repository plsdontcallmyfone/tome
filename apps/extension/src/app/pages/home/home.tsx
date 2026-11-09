import { Route } from 'react-router';

import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { Box, Stack } from 'cadre-styles/jsx';

import {
  NATIVE_DECIMALS,
  SOL_DECIMALS,
  SPL_TO_NATIVE,
  TOKEN_SYMBOL,
  formatFixed,
  formatUsd,
  toUsd,
} from '@shared/cadre/constants';
import { RouteUrls } from '@shared/route-urls';

import { useSwitchAccountSheet } from '@app/common/switch-account/use-switch-account-sheet-context';
import { ActivityList } from '@app/features/activity-list/activity-list';
import { AgentTab } from '@app/features/agent/agent-tab';
import { JobsTab } from '@app/features/jobs/jobs-tab';
import { Assets } from '@app/pages/home/components/assets';
import {
  useBalances,
  usePendingTransfers,
  usePrices,
  useWalletState,
} from '@app/query/cadre/hooks';
import { ModalBackgroundWrapper } from '@app/routes/components/modal-background-wrapper';
import { receiveRoutes } from '@app/routes/receive-routes';
import { useTogglePrivateMode } from '@app/store/settings/settings.actions';
import { useIsPrivateMode } from '@app/store/settings/settings.selectors';
import { AccountCard } from '@app/ui/components/account/account.card';

import { AccountActions } from './components/account-actions';
import { HomeTabs } from './components/home-tabs';
import { RemoteNotices } from './components/remote-notices';

const emptyBalanceDisplay = '-.--';

const homePageModalRoutes = receiveRoutes;

/**
 * Totals for the account card. With both prices known: the whole account in USD (CADRE on the
 * agent chain + Solana + bridge transfers in flight, plus SOL). Otherwise CADRE in chain units.
 */
function useTotals() {
  const { data: b, isLoading } = useBalances();
  const { data: pending = [] } = usePendingTransfers();
  const { data: prices } = usePrices();
  if (!b) return { isLoading, total: null, available: null };
  const native = b.native ? BigInt(b.native) : 0n;
  const token = b.token ? BigInt(b.token) * SPL_TO_NATIVE : 0n;
  const inFlight = pending
    .filter(p => p.stage !== 'done' && p.stage !== 'failed')
    .reduce((s, p) => s + BigInt(p.amountSpl) * SPL_TO_NATIVE, 0n);
  const cadre = (v: bigint) => `${formatFixed(v, NATIVE_DECIMALS, 2)} ${TOKEN_SYMBOL}`;
  if (prices?.cadreUsd == null || prices.solUsd == null)
    return { isLoading, total: cadre(native + token + inFlight), available: cadre(native + token) };
  const sol = b.sol ? toUsd(BigInt(b.sol), SOL_DECIMALS, prices.solUsd) : 0;
  const usd = (v: bigint) => formatUsd(toUsd(v, NATIVE_DECIMALS, prices.cadreUsd!) + sol);
  return { isLoading, total: usd(native + token + inFlight), available: usd(native + token) };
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
          availableBalanceTooltip="CADRE on the agent chain and Native plus the native coin, without bridge transfers still in flight"
          toggleSwitchAccount={() => toggleSwitchAccount()}
          isFetchingBnsName={false}
          isLoadingBalance={isLoading && total === null}
          isBalancePrivate={isPrivateMode}
          onShowBalance={togglePrivateMode}
        >
          <AccountActions />
        </AccountCard>
      </Box>
      <RemoteNotices />
      <HomeTabs>
        <ModalBackgroundWrapper>
          <Route index element={<Assets />} />
          <Route path={RouteUrls.Activity} element={<ActivityList />}>
            {homePageModalRoutes}
          </Route>
          <Route path={RouteUrls.Jobs} element={<JobsTab />}>
            {homePageModalRoutes}
          </Route>
          <Route path={RouteUrls.Agent} element={<AgentTab />}>
            {homePageModalRoutes}
          </Route>
          {homePageModalRoutes}
        </ModalBackgroundWrapper>
      </HomeTabs>
    </Stack>
  );
}
