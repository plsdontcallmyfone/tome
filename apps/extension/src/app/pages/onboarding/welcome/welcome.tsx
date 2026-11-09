import { useCallback, useEffect, useState } from 'react';
import { Outlet, useNavigate } from 'react-router';

import { RouteUrls } from '@shared/route-urls';
import { closeWindow } from '@shared/utils';

import { useKeyActions } from '@app/common/hooks/use-key-actions';
import { isPopupMode, whenPageMode } from '@app/common/utils';
import { openIndexPageInNewTab } from '@app/common/utils/open-in-new-tab';

import { WelcomeLayout } from './welcome.layout';

export function WelcomePage() {
  const navigate = useNavigate();

  const keyActions = useKeyActions();

  const [isGeneratingWallet, setIsGeneratingWallet] = useState(false);

  const startOnboarding = useCallback(async () => {
    if (isPopupMode()) {
      openIndexPageInNewTab(RouteUrls.Onboarding);
      closeWindow();
      return;
    }
    setIsGeneratingWallet(true);
    // #4517 signout other tabs on wallet create
    await keyActions.signOut();
    keyActions.generateWalletKey();
    return navigate(RouteUrls.BackUpSecretKey);
  }, [keyActions, navigate]);

  useEffect(() => {
    return () => setIsGeneratingWallet(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pageModeRoutingAction = (url: string) =>
    whenPageMode({
      full() {
        return navigate(url);
      },
      popup() {
        openIndexPageInNewTab(url);
        closeWindow();
      },
    });

  const restoreWallet = pageModeRoutingAction(RouteUrls.SignIn);
  const importKey = pageModeRoutingAction(RouteUrls.ImportKey);

  return (
    <>
      <WelcomeLayout
        isGeneratingWallet={isGeneratingWallet}
        onStartOnboarding={() => startOnboarding()}
        onRestoreWallet={() => restoreWallet()}
        onImportKey={() => importKey()}
      />
      <Outlet />
    </>
  );
}
