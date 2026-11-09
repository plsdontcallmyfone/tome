import { Box, Flex, Stack } from 'cadre-styles/jsx';
import { motion, useAnimationControls } from 'framer-motion';

import { BackgroundOverlay } from '@app/components/loading-overlay';
import { Wordmark } from '@app/components/wordmark/wordmark';

interface TransactionWrapperProps {
  children: React.ReactNode;
  showOverlay?: boolean;
}
export function TransactionWrapper({ children, showOverlay = false }: TransactionWrapperProps) {
  const originLogoAnimation = useAnimationControls();
  const checkmarkEnters = useAnimationControls();

  return (
    <Flex
      flexDir="column"
      minH="100vh"
      background="ink.background-secondary"
      boxShadow="0px 0px 2px 0px rgba(18, 16, 15, 0.08), 0px 4px 8px 0px rgba(18, 16, 15, 0.08), 0px 12px 24px 0px rgba(18, 16, 15, 0.08)"
    >
      <Stack position="relative">
        <BackgroundOverlay show={showOverlay} />
        <Box mx="space.05" mt="space.05" mb="space.05">
          <Wordmark />
        </Box>
        <Flex zIndex={0}>
          <motion.div style={{ display: 'inline-block', zIndex: 1 }} animate={originLogoAnimation}>
            <motion.img
              animate={checkmarkEnters}
              style={{ position: 'absolute', zIndex: 1, top: '50%', left: '50%' }}
              initial={{ scale: 0 }}
              src="assets/illustrations/black-circle-checkmark.svg"
            />
          </motion.div>
        </Flex>
      </Stack>
      {children}
    </Flex>
  );
}
