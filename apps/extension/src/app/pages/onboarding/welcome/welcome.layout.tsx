import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { Box, Flex, styled } from 'cadre-styles/jsx';

import { Button, Link } from '@cadre/ui';

import { APP_NAME, CHAIN_NAME } from '@shared/cadre/constants';

import { useThemeSwitcher } from '@app/common/theme-provider';
import { PixelText, Wordmark } from '@app/components/wordmark/wordmark';

const BACKGROUND_URL = '/assets/icons/background.png';

interface WelcomeLayoutProps {
  isGeneratingWallet: boolean;
  onStartOnboarding(): void;
  onRestoreWallet(): void;
  onImportKey(): void;
}
export function WelcomeLayout({
  isGeneratingWallet,
  onStartOnboarding,
  onRestoreWallet,
  onImportKey,
}: WelcomeLayoutProps): React.JSX.Element {
  // On this page 'theme' is used to set specific colours and bypass automatic theming
  const { theme } = useThemeSwitcher();
  // hardcoded specific instances of colour variables needed to bypass theme
  const inkBgSecondary = '#F5F1ED';
  const inkTextPrimary = '#12100F';

  const primaryActionButton = {
    p: 'space.03',
    minWidth: '148px',
    bg: {
      base: inkBgSecondary,
      md: theme === 'light' ? inkBgSecondary : inkTextPrimary,
    },
    color: {
      base: inkTextPrimary,
      md: theme === 'light' ? inkTextPrimary : inkBgSecondary,
    },

    _hover: {
      bg: 'ink.action-primary-hover',
      color: theme === 'light' ? inkBgSecondary : inkTextPrimary,
    },
  };
  const secondaryActionButton = {
    p: 'space.03',
    minWidth: '148px',
    color: { base: inkBgSecondary, md: theme === 'light' ? inkBgSecondary : inkTextPrimary },
    border: `1px solid ${inkBgSecondary}`,
    borderColor: { base: inkBgSecondary, md: theme === 'light' ? inkBgSecondary : inkTextPrimary },
    _hover: {
      bg: 'ink.action-primary-hover',
      color: 'ink.background-secondary',
    },
  };

  const tagline = 'Wallet for agents';
  const taglineExtended = tagline;
  const subheader = `${APP_NAME} holds one key for the ${CHAIN_NAME.toLowerCase()} and Native: send, bridge, post and buy AI jobs, and let agents sign through window.cadre.`;

  return (
    <Flex flexDir={{ base: 'column-reverse', md: 'row' }} minW="100vw" minH="100vh">
      <Flex
        flexDir="column"
        bg={{ base: inkTextPrimary, md: 'ink.text-primary' }}
        flex={{ base: 1, md: 2 }}
        p="space.05"
      >
        <Flex
          flexDir="column"
          flex={{ base: 1, md: 0 }}
          justifyContent={{ base: 'end', md: 'flex-start' }}
          color={{ base: inkBgSecondary, md: 'ink.background-primary' }}
        >
          <styled.h1
            hideBelow="md"
            textStyle="display.01"
            fontSize="170px"
            lineHeight="131px"
            letterSpacing="-0.015em"
            maxWidth="880px"
          >
            {tagline}
          </styled.h1>
          <styled.h1 hideFrom="md" textStyle="heading.03" maxWidth="880px">
            {taglineExtended}
          </styled.h1>

          <styled.h2
            textStyle={{ base: 'label.01', md: 'heading.04' }}
            mt={{ base: 'space.02', md: 'space.07' }}
            maxW="556px"
          >
            {subheader}
          </styled.h2>
        </Flex>
        <Flex flexDir={{ base: 'column', md: 'row' }} gap="space.04" mt="space.07" width="100%">
          <Button
            onClick={onStartOnboarding}
            data-testid={OnboardingSelectors.SignUpBtn}
            aria-busy={isGeneratingWallet}
            css={primaryActionButton}
          >
            Create new wallet
          </Button>

          <Flex gap="space.04">
            <Button
              variant="outline"
              fullWidth
              flex={1}
              onClick={onRestoreWallet}
              css={secondaryActionButton}
              data-testid={OnboardingSelectors.SignInLink}
            >
              Restore phrase
            </Button>
            <Button
              variant="outline"
              fullWidth
              flex={1}
              onClick={onImportKey}
              css={secondaryActionButton}
              data-testid="import-base58-btn"
            >
              Import base58 key
            </Button>
          </Flex>
        </Flex>
      </Flex>
      <Flex
        p="space.05"
        bg={{ base: inkTextPrimary, md: 'ink.background-secondary' }}
        color={{ base: inkBgSecondary, md: 'ink.text-primary' }}
        flexDir="column"
        justifyContent="space-between"
        flex={{ base: 0, md: 1 }}
      >
        <Flex justifyContent="space-between" alignItems="center">
          <Wordmark size="lg" />
          <Link href="https://cadre.ag/" hideBelow="md" variant="text">
            <PixelText text="cadre.ag" />
          </Link>
        </Flex>
        {/* the whole scene as a mask filled with the panel's text colour, so it shows in both
            themes; the panel's full width, sitting on its bottom edge */}
        <Box
          hideBelow="md"
          flex={1}
          minHeight={0}
          mt="space.07"
          mx="-space.05"
          mb="-space.05"
          bg="currentColor"
          aria-hidden
          style={{
            maskImage: `url(${BACKGROUND_URL})`,
            maskRepeat: 'no-repeat',
            maskPosition: 'bottom',
            maskSize: '100% auto',
          }}
        />
      </Flex>
    </Flex>
  );
}
