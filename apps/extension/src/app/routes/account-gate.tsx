import { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router';

import { RouteUrls } from '@shared/route-urls';

import { useHasDefaultInMemoryWalletSecretKey } from '@app/store/in-memory-key/in-memory-key.selectors';
import { useCurrentKeyDetails } from '@app/store/software-keys/software-key.selectors';

export function shouldNavigateToOnboardingStartPage(currentKeyDetails?: any) {
  return !currentKeyDetails;
}

export function shouldNavigateToUnlockWalletPage(hasDefaultInMemorySecretKey: boolean) {
  return !hasDefaultInMemorySecretKey;
}

interface AccountGateProps {
  children?: ReactNode;
}
export function AccountGate({ children }: AccountGateProps) {
  const currentKeyDetails = useCurrentKeyDetails();
  const hasDefaultInMemorySecretKey = useHasDefaultInMemoryWalletSecretKey();
  const location = useLocation();

  if (shouldNavigateToOnboardingStartPage(currentKeyDetails))
    return <Navigate to={RouteUrls.Onboarding} />;

  if (shouldNavigateToUnlockWalletPage(hasDefaultInMemorySecretKey))
    // replace, and say where to return: the unlock page goes back by path, not by history
    return (
      <Navigate
        to={RouteUrls.Unlock}
        replace
        state={{ from: `${location.pathname}${location.search}`, fromState: location.state }}
      />
    );

  return children;
}
