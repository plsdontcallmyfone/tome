import { memo } from 'react';

import { Badge } from '@kit/ui';
import { getSwitchAccountSheetAccountNameSelector } from '@tests/selectors/account.selectors';
import { HStack } from 'kit-styles/jsx';

import type { PublicAccount } from '@shared/tome/types';

import { accountAddresses } from '@app/components/account/account-addresses';
import { AccountListItemLayout } from '@app/components/account/account-list-item.layout';
import { AccountNameLayout } from '@app/components/account/account-name';
import { AccountAvatar } from '@app/ui/components/account/account-avatar/account-avatar';

interface SwitchAccountListItemProps {
  account: PublicAccount;
  index: number;
  isSelected: boolean;
  onSelect(): void;
}
export const SwitchAccountListItem = memo(
  ({ account, index, isSelected, onSelect }: SwitchAccountListItemProps) => (
    <AccountListItemLayout
      accountAddresses={accountAddresses(account.address, account.evmAddress)}
      accountName={
        <HStack gap="space.02">
          <AccountNameLayout data-testid={getSwitchAccountSheetAccountNameSelector(index)}>
            {account.name}
          </AccountNameLayout>
          {account.source === 'imported' && <Badge label="Imported" variant="info" />}
        </HStack>
      }
      avatar={<AccountAvatar index={index} name={account.name} publicKey={account.address} />}
      balanceLabel={null}
      index={index}
      isLoading={false}
      isSelected={isSelected}
      onSelectAccount={onSelect}
    />
  )
);
