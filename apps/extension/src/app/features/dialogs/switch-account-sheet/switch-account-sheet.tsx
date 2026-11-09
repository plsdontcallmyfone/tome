import { memo, useState } from 'react';

import { Box, Flex, Stack, styled } from 'cadre-styles/jsx';

import { Button, Input, Sheet, SheetHeader } from '@cadre/ui';

import { useCreateAccount } from '@app/common/hooks/account/use-create-account';
import { ErrorLabel } from '@app/components/error-label';
import { useToast } from '@app/features/toasts/use-toast';
import { call } from '@app/query/cadre/api';
import { useRefreshCadre, useWalletState } from '@app/query/cadre/hooks';

import { SwitchAccountListItem } from './components/switch-account-list-item';

interface SwitchAccountSheetProps {
  isShowing: boolean;
  onClose(): void;
}

export const SwitchAccountSheet = memo(({ isShowing, onClose }: SwitchAccountSheetProps) => {
  const { data: st } = useWalletState();
  const createAccount = useCreateAccount();
  const refresh = useRefreshCadre();
  const toast = useToast();
  const [importing, setImporting] = useState(false);
  const [secret, setSecret] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!isShowing) return null;
  const accounts = st?.accounts ?? [];

  async function onSelect(id: string) {
    await call('selectAccount', { id });
    await refresh();
    onClose();
  }

  async function onImport() {
    setBusy(true);
    setError(null);
    try {
      await call('importKey', { secret: secret.trim(), name: name.trim() || undefined });
      await refresh();
      toast.success('Key imported');
      setImporting(false);
      setSecret('');
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (importing)
    return (
      <Sheet
        header={<SheetHeader title="Import key" onClose={() => setImporting(false)} />}
        isShowing
        onClose={() => setImporting(false)}
        footer={
          <Flex gap="space.04" width="100%">
            <Button fullWidth variant="outline" onClick={() => setImporting(false)}>
              Back
            </Button>
            <Button
              fullWidth
              aria-busy={busy}
              disabled={!secret.trim() || busy}
              onClick={onImport}
              data-testid="import-key-submit"
            >
              Import
            </Button>
          </Flex>
        }
      >
        <Stack gap="space.04" px="space.05" pb="space.05">
          <styled.p textStyle="body.02" color="ink.text-subdued">
            A base58 secret key (64-byte keypair or 32-byte seed) or a JSON byte array. It is
            encrypted with your password and is not covered by your Secret Key: keep your own
            backup.
          </styled.p>
          <Input.Root>
            <Input.Label>Secret key</Input.Label>
            <Input.Field
              type="password"
              value={secret}
              onChange={e => setSecret((e.target as HTMLInputElement).value)}
              data-testid="import-key-input"
            />
          </Input.Root>
          <Input.Root>
            <Input.Label>Account name (optional)</Input.Label>
            <Input.Field
              value={name}
              onChange={e => setName((e.target as HTMLInputElement).value)}
            />
          </Input.Root>
          {error && <ErrorLabel>{error}</ErrorLabel>}
        </Stack>
      </Sheet>
    );

  return (
    <Sheet
      header={<SheetHeader title="Select account" />}
      isShowing={isShowing}
      onClose={onClose}
      wrapChildren={false}
    >
      <Box flex="1" overflowY="auto" maxHeight="60vh">
        {accounts.map((a, i) => (
          <Box key={a.id} py="space.03" px="space.05">
            <SwitchAccountListItem
              account={a}
              index={i}
              isSelected={st?.selected?.id === a.id}
              onSelect={() => onSelect(a.id)}
            />
          </Box>
        ))}
      </Box>
      <Flex
        gap="space.04"
        borderBottomRadius="md"
        bg="ink.background-primary"
        borderTop="default"
        p="space.05"
      >
        <Button
          flex="1"
          minWidth="0"
          variant="outline"
          onClick={() => setImporting(true)}
          data-testid="import-key-btn"
        >
          Import key
        </Button>
        <Button
          flex="1"
          minWidth="0"
          onClick={() => {
            createAccount();
            onClose();
          }}
          data-testid="create-account-btn"
        >
          Create new account
        </Button>
      </Flex>
    </Sheet>
  );
});
