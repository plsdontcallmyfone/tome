import { useCallback } from 'react';
import { useNavigate } from 'react-router';

import { Box } from 'cadre-styles/jsx';
import { useFormikContext } from 'formik';

import { Sheet, SheetHeader } from '@cadre/ui';

import type { SendFormValues } from '@shared/models/form.model';

import { accountAddresses } from '@app/components/account/account-addresses';
import { AccountListItemLayout } from '@app/components/account/account-list-item.layout';
import { AccountNameLayout } from '@app/components/account/account-name';
import { assetAddress, isAssetId } from '@app/query/cadre/assets';
import { useWalletState } from '@app/query/cadre/hooks';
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
            accountAddresses={accountAddresses(a.address)}
            accountName={<AccountNameLayout>{a.name}</AccountNameLayout>}
            avatar={<AccountAvatar index={index} name={a.name} publicKey={a.address} />}
            balanceLabel={null}
            index={index}
            isSelected={false}
            isLoading={false}
            onSelectAccount={() => {
              // Cadre chain sends fill the Cx form, Solana sends base58
              void setFieldValue(
                'recipient',
                assetAddress(isAssetId(values.symbol) ? values.symbol : 'cadre', a.address),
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
