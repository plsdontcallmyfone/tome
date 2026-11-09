import { useRouteError } from 'react-router';

import BroadcastError from '@assets/images/unhappy-face-ui.png';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import { Box, Center, Flex, HStack, styled } from 'cadre-styles/jsx';

import { Button, CopyIcon } from '@cadre/ui';
import { isError } from '@cadre/utils';

import { APP_NAME } from '@shared/cadre/constants';

import { useClipboard } from '@app/common/hooks/use-copy-to-clipboard';

import { useToast } from '../toasts/use-toast';

function ErroBoundaryBody() {
  return (
    <styled.span
      data-testid={SharedComponentsSelectors.BroadcastErrorTitle}
      mx="space.05"
      mt="space.05"
      textStyle="label.02"
    >
      {APP_NAME} has crashed. Copy the error below and reopen the wallet; if it persists, report it
      with the error text.
    </styled.span>
  );
}

const title = 'Something went wrong';

const defaultErrorText = 'Unknown error';

function getErrorText(error: unknown) {
  if (!isError(error)) return defaultErrorText;
  return error.stack || defaultErrorText;
}

export function RouterErrorBoundary() {
  const error = useRouteError();
  const toast = useToast();

  const errorText = getErrorText(error);

  const { onCopy } = useClipboard(getErrorText(error));

  function onClickCopy() {
    onCopy();
    toast.success('Error copied!');
  }

  return (
    <Flex
      alignItems="center"
      justifyContent="center"
      flexDirection="column"
      px={['space.05', 'unset']}
      py={['space.05', 'space.06']}
      width="100%"
      maxWidth="500px"
    >
      <Box mt="space.05">
        <img src={BroadcastError} alt="Unhappy user interface cloud" width="106px" />
      </Box>

      <styled.span
        data-testid={SharedComponentsSelectors.BroadcastErrorTitle}
        mx="space.05"
        mt="space.05"
        textStyle="heading.05"
      >
        {title}
      </styled.span>

      <ErroBoundaryBody />

      {errorText && (
        <styled.p
          bg="ink.background-secondary"
          borderRadius="sm"
          my="space.05"
          mx="space.05"
          p="space.04"
          textStyle="caption.01"
          whiteSpace="pre-wrap"
          wordBreak="break-all"
          maxHeight="320px"
          overflowY="auto"
        >
          {errorText}
        </styled.p>
      )}

      <HStack width="100%" gap="space.04">
        <Button flex="1" onClick={onClickCopy} variant="outline">
          <Center gap="5">
            Copy error
            <CopyIcon />
          </Center>
        </Button>
        <Button flex="1" onClick={() => window.location.reload()}>
          Reload extension
        </Button>
      </HStack>
    </Flex>
  );
}
