import { useCallback, useEffect, useState } from 'react';
import { Outlet, useNavigate } from 'react-router';

import { RouteUrls } from '@shared/route-urls';

import { useKeyActions } from '@app/common/hooks/use-key-actions';

import { WelcomeLayout } from './welcome.layout';

export function WelcomePage() {
  const navigate = useNavigate();

  const keyActions = useKeyActions();

  const [isGeneratingWallet, setIsGeneratingWallet] = useState(false);

  const startOnboarding = useCallback(async () => {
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

  // setup happens right here in the side panel; nothing opens in a tab
  const pageModeRoutingAction = (url: string) => () => navigate(url);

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
