import { forwardRef, useMemo } from 'react';

import { Box, HTMLStyledProps, styled } from 'cadre-styles/jsx';

import { BRANCH_NAME, COMMIT_SHA } from '@shared/environment';

interface AppVersionLabelProps extends HTMLStyledProps<'span'> {
  isLatestVersion: boolean;
}
const AppVersionLabel = forwardRef<HTMLSpanElement, AppVersionLabelProps>(
  ({ children, isLatestVersion, ...props }: AppVersionLabelProps, ref) => (
    <Box bg="ink.background-secondary" px="space.04" py="space.01">
      <styled.span
        textStyle="code"
        fontSize="10px"
        ref={ref}
        color="ink.text-subdued"
        textDecoration={isLatestVersion ? 'none' : 'line-through'}
        overflowWrap="break-word"
        {...props}
      >
        {children}
      </styled.span>
    </Box>
  )
);

export function AppVersion() {
  const version = useMemo(() => {
    switch (process.env.WALLET_ENVIRONMENT) {
      case 'development':
        return BRANCH_NAME;
      case 'feature':
        return `${BRANCH_NAME}#${COMMIT_SHA?.slice(0, 8)}`;
      default:
        return `v${VERSION}`;
    }
  }, []);

  return <AppVersionLabel isLatestVersion>{version}</AppVersionLabel>;
}
