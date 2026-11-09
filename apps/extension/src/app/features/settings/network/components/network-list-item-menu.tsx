import { NetworkSelectors } from '@tests/selectors/network.selectors';
import { css } from 'kit-styles/css';
import { HStack, styled } from 'kit-styles/jsx';

import { DropdownMenu, EllipsisVIcon, PencilIcon, TrashIcon } from '@kit/ui';

interface Props {
  canDelete: boolean;
  onEditNetwork(): void;
  onClickDeleteNetwork(): void;
}

export function NetworkItemMenu({ canDelete, onClickDeleteNetwork, onEditNetwork }: Props) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.IconButton data-testid={NetworkSelectors.NetworkMenuBtn}>
        <EllipsisVIcon color="ink.text-primary" />
      </DropdownMenu.IconButton>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          side="bottom"
          sideOffset={8}
          className={css({
            width: 'settingsMenuWidth',
          })}
        >
          <DropdownMenu.Group>
            <DropdownMenu.Item
              data-testid={NetworkSelectors.EditNetworkMenuBtn}
              onClick={e => {
                e.stopPropagation();
                onEditNetwork();
              }}
            >
              <HStack>
                <PencilIcon />
                <styled.span textStyle="label.02">Edit</styled.span>
              </HStack>
            </DropdownMenu.Item>
            {canDelete && (
              <DropdownMenu.Item
                data-testid={NetworkSelectors.DeleteNetworkMenuBtn}
                onClick={e => {
                  e.stopPropagation();
                  onClickDeleteNetwork();
                }}
              >
                <HStack color="red.action-primary-default">
                  <TrashIcon color="red.action-primary-default" />
                  <styled.span textStyle="label.02">Delete</styled.span>
                </HStack>
              </DropdownMenu.Item>
            )}
          </DropdownMenu.Group>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
