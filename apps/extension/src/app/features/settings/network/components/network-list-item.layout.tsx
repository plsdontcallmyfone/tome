import { NetworkSelectors } from '@tests/selectors/network.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { Flex, HStack, Stack, styled } from 'cadre-styles/jsx';

import { CheckmarkIcon, CloudOffIcon } from '@cadre/ui';

import type { Network } from '@shared/cadre/networks';

import { truncateString } from '@app/common/utils';

import { NetworkItemMenu } from './network-list-item-menu';

const host = (u: string) => {
  try {
    return new URL(u).host;
  } catch {
    return u;
  }
};

interface NetworkListItemLayoutProps {
  isOnline: boolean;
  isActive: boolean;
  network: Network;
  onSelectNetwork(): void;
  onEditNetwork(): void;
  onRemoveNetwork(): void;
}

export function NetworkListItemLayout({
  isOnline,
  isActive,
  network,
  onRemoveNetwork,
  onSelectNetwork,
  onEditNetwork,
}: NetworkListItemLayoutProps) {
  const unselectable = isActive;
  return (
    <Flex data-testid={SettingsSelectors.NetworkListItem}>
      <styled.button
        width="100%"
        _hover={
          unselectable
            ? undefined
            : {
                bg: 'ink.component-background-hover',
              }
        }
        px="space.05"
        py="space.04"
        onClick={unselectable ? undefined : onSelectNetwork}
        cursor={isActive ? 'default' : 'pointer'}
        opacity={!isOnline ? 0.5 : 1}
        data-testid={network.id}
        aria-disabled={unselectable}
      >
        <Flex width="100%" justifyContent="space-between" alignItems="center">
          <Stack alignItems="flex-start" flex={1} gap="space.02">
            <HStack alignItems="center" mb="1">
              <styled.span textStyle="label.01">{truncateString(network.name, 20)}</styled.span>
              {isActive && (
                <CheckmarkIcon
                  variant="small"
                  data-testid={NetworkSelectors.NetworkListActiveNetwork}
                />
              )}
            </HStack>

            <styled.span textStyle="caption.01">Agent chain {host(network.chainRpc)}</styled.span>
          </Stack>
          {!isOnline ? <CloudOffIcon /> : null}
          <NetworkItemMenu
            canDelete={!network.builtin}
            onClickDeleteNetwork={onRemoveNetwork}
            onEditNetwork={onEditNetwork}
          />
        </Flex>
      </styled.button>
    </Flex>
  );
}
