import { Outlet, useLocation, useNavigate } from 'react-router';

import { unlockReturnPath } from '@app/common/unlock-return-path';
import { Content } from '@app/components/layout';
import { RequestPassword } from '@app/components/request-password';
import { UnlockHeader } from '@app/features/container/headers/unlock.header';

export function Unlock() {
  const navigate = useNavigate();
  const location = useLocation();
  // Return to the page that sent here, by path and replacing this entry. the wallet's popup went
  // back one history entry instead, but locking can leave TWO /unlock entries: Settings, Lock
  // pushes /unlock, and when the lock's store update renders the still-mounted page before the
  // router commits that navigation, AccountGate's <Navigate> pushes a second one. Back then
  // lands on the first /unlock and the Continue click looks like it did nothing.
  function returnToPreviousRoute() {
    return navigate(unlockReturnPath(location.state), {
      replace: true,
      state: (location.state as { fromState?: unknown } | null)?.fromState,
    });
  }

  return (
    <>
      <UnlockHeader />
      <Content>
        <RequestPassword onSuccess={returnToPreviousRoute} showForgotPassword />
        <Outlet />
      </Content>
    </>
  );
}
