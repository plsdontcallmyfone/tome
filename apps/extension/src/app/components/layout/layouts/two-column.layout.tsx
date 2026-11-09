import { ReactNode } from 'react';

import { Box, Flex, Stack, styled } from 'cadre-styles/jsx';

interface TwoColumnLayoutProps {
  title: ReactNode;
  content: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  wideChild?: boolean;
}

// Two column onboarding layout: description column at most a third of
// the page, the right column fills the rest with no card around it
export function TwoColumnLayout({
  title,
  content,
  action,
  children,
}: TwoColumnLayoutProps): React.JSX.Element {
  return (
    <Flex
      flexDirection={{ base: 'column', md: 'row' }}
      pt={{ base: 'space.00', sm: 'space.03', md: 'space.06' }}
      px="space.05"
      gap="space.05"
      width="100%"
      justifyContent="space-between"
    >
      <Flex maxWidth={{ md: '1/3' }} flexDirection="column" gap="space.04">
        <Stack gap="space.05">
          <styled.h1 textStyle="heading.03">{title}</styled.h1>
          <styled.p textStyle="body.01">{content}</styled.p>
        </Stack>
        {action && <Box mt="space.04">{action}</Box>}
      </Flex>

      <Flex flexGrow={1} gap="space.05" flexDirection="column" mb={{ base: 'space.05', md: '0' }}>
        {children}
      </Flex>
    </Flex>
  );
}
