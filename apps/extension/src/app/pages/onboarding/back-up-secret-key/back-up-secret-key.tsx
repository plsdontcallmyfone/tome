import { memo, useEffect } from 'react';
import { useNavigate } from 'react-router';

import { HStack, Stack, styled } from 'cadre-styles/jsx';

import { Eye1ClosedIcon, KeyIcon, LockIcon } from '@cadre/ui';

import { RouteUrls } from '@shared/route-urls';

import { Content, TwoColumnLayout } from '@app/components/layout';
import { OnboardingHeader } from '@app/features/container/headers/onboarding.header';
import { SecretKey } from '@app/features/secret-key-displayer/secret-key-displayer';
import { useDefaultWalletSecretKey } from '@app/store/in-memory-key/in-memory-key.selectors';

export const BackUpSecretKeyPage = memo(() => {
  const secretKey = useDefaultWalletSecretKey();
  const navigate = useNavigate();

  useEffect(() => {
    if (!secretKey) void navigate(RouteUrls.Onboarding);
  }, [navigate, secretKey]);

  if (!secretKey) return null;

  return (
    <>
      <OnboardingHeader />
      <Content>
        <TwoColumnLayout
          title="Back up your Secret Key"
          content={
            <>
              You'll need it to access your wallet on a new device, or this one if you lose your
              password, so back it up somewhere safe!
            </>
          }
          action={
            <Stack width="3/4" gap="space.05">
              <HStack gap="space.02" alignItems="center">
                <KeyIcon />
                <styled.span textStyle="caption.01">
                  Your Secret Key gives access to your wallet
                </styled.span>
              </HStack>
              <HStack gap="space.02" alignItems="center">
                <Eye1ClosedIcon />
                <styled.span textStyle="caption.01">
                  Never share your Secret Key with anyone
                </styled.span>
              </HStack>
              <HStack gap="space.02" alignItems="center">
                <LockIcon />
                <styled.span textStyle="caption.01">
                  Store it somewhere 100% private and secure
                </styled.span>
              </HStack>
            </Stack>
          }
        >
          <SecretKey secretKey={secretKey} />
        </TwoColumnLayout>
      </Content>
    </>
  );
});
