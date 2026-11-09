import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { Box, BoxProps } from 'cadre-styles/jsx';

import { Wordmark } from '@app/components/wordmark/wordmark';

interface LogoBoxProps extends BoxProps {
  onClick?(): void;
}

export function LogoBox({ onClick, ...props }: LogoBoxProps) {
  return (
    <Box
      height="headerContainerHeight"
      display="flex"
      alignItems="center"
      px="space.02"
      hideBelow="sm"
      {...props}
    >
      <Wordmark data-testid={OnboardingSelectors.LogoRouteToHome} onClick={onClick} />
    </Box>
  );
}
