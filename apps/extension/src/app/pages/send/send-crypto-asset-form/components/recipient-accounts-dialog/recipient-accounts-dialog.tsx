import { useCallback } from 'react';
import { useNavigate } from 'react-router';

import { Sheet, SheetHeader } from '@kit/ui';
import { useFormikContext } from 'formik';
import { Box } from 'kit-styles/jsx';

import type { SendFormValues } from '@shared/models/form.model';

import { accountAddresses } from '@app/components/account/account-addresses';
import { AccountListItemLayout } from '@app/components/account/account-list-item.layout';
import { AccountNameLayout } from '@app/components/account/account-name';
import { assetAddress, isAssetId } from '@app/query/tome/assets';
import { useWalletState } from '@app/query/tome/hooks';
import { AccountAvatar } from '@app/ui/components/account/account-avatar/account-avatar';

/** "My accounts": fill the recipient with one of this wallet's accounts. */
export function RecipientAccountsSheet() {
  const navigate = useNavigate();
  const { data: st } = useWalletState();
  const { setFieldValue, values } = useFormikContext<SendFormValues>();
  const onGoBack = useCallback(() => navigate('..', { replace: true }), [navigate]);
  const accounts = st?.accounts ?? [];

  return (
    <Sheet header={<SheetHeader title="My accounts" />} isShowing onClose={onGoBack}>
      {accounts.map((a, index) => (
        <Box key={a.id} py="space.03" px="space.05">
          <AccountListItemLayout
            accountAddresses={accountAddresses(a.address, a.evmAddress)}
            accountName={<AccountNameLayout>{a.name}</AccountNameLayout>}
            avatar={<AccountAvatar index={index} name={a.name} publicKey={a.address} />}
            balanceLabel={null}
            index={index}
            isSelected={false}
            isLoading={false}
            onSelectAccount={() => {
              void setFieldValue(
                'recipient',
                assetAddress(isAssetId(values.symbol) ? values.symbol : 'sol', a.address),
                false
              );
              void onGoBack();
            }}
          />
        </Box>
      ))}
    </Sheet>
  );
}
