import { useState } from 'react';

import { Stack, styled } from 'cadre-styles/jsx';

import { Badge, Button, Callout, ItemLayout, Pressable } from '@cadre/ui';

import { shortAddress } from '@shared/cadre/core/cx-address';

import { useClipboard } from '@app/common/hooks/use-copy-to-clipboard';
import { Field } from '@app/components/field';
import { Card, Content, Page } from '@app/components/layout';
import { PageHeader } from '@app/features/container/headers/page.header';
import { call } from '@app/query/cadre/api';
import { useWalletState } from '@app/query/cadre/hooks';
import { keyActions } from '@app/store/software-keys/software-key.actions';
import { useCurrentKeyDetails } from '@app/store/software-keys/software-key.selectors';

interface Exported {
  address: string;
  name: string;
  secretKey: string;
}

function Revealed({ e }: { e: Exported }) {
  const { onCopy, hasCopied } = useClipboard(e.secretKey);
  return (
    <Stack gap="space.03" data-testid="export-key-revealed">
      <Callout variant="warning" title="Anyone with this key controls this account">
        On both chains: the agent chain and Native. Never paste it into a website.
      </Callout>
      <styled.span
        textStyle="label.02"
        wordBreak="break-all"
        userSelect="all"
        data-testid="export-key-secret"
      >
        {e.secretKey}
      </styled.span>
      <Button size="sm" variant="outline" onClick={onCopy} data-testid="export-key-copy">
        {hasCopied ? 'Copied' : 'Copy private key'}
      </Button>
    </Stack>
  );
}

/**
 * Settings, Export private key: one account's 64-byte base58 secret key (the Phantom and
 * Solana CLI form), after the password, like the wallet's View Secret Key.
 */
export function ExportKeyPage() {
  const st = useWalletState().data;
  const vault = useCurrentKeyDetails();
  const [id, setId] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [out, setOut] = useState<Exported | null>(null);
  const chosen = id ?? st?.selected?.id ?? null;
  const accounts = st?.accounts ?? [];

  async function reveal() {
    if (!chosen || !vault || vault.type !== 'software') return;
    setBusy(true);
    setError(null);
    try {
      const encryptionKey = await keyActions.encryptionKeyFor(password, vault);
      setOut(await call<Exported>('exportSecretKey', { id: chosen, encryptionKey }));
      setPassword('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="Export key" />
      <Content>
        <Page>
          <Card
            dataTestId="export-key"
            footer={
              out ? (
                <Button
                  fullWidth
                  variant="outline"
                  onClick={() => setOut(null)}
                  data-testid="export-key-hide"
                >
                  Hide key
                </Button>
              ) : (
                <Button
                  fullWidth
                  aria-busy={busy}
                  disabled={busy || !password || !chosen}
                  onClick={reveal}
                  data-testid="export-key-reveal"
                >
                  Show private key
                </Button>
              )
            }
          >
            <Stack gap="space.04">
              {out ? (
                <>
                  <styled.span textStyle="label.01">
                    {out.name}, {shortAddress(out.address)}
                  </styled.span>
                  <Revealed e={out} />
                </>
              ) : (
                <>
                  <styled.p textStyle="body.02" color="ink.text-subdued">
                    Choose the account, then enter your password. Accounts from your Secret Key can
                    always be restored from its 24 words; an imported key exists only here and in
                    your own backup.
                  </styled.p>
                  <Stack gap="space.01" data-testid="export-key-accounts">
                    {accounts.map(a => (
                      <Pressable
                        key={a.id}
                        onClick={() => setId(a.id)}
                        data-testid="export-key-account"
                      >
                        <ItemLayout
                          titleLeft={a.name}
                          captionLeft={shortAddress(a.address)}
                          titleRight={
                            <Badge
                              label={
                                chosen === a.id
                                  ? 'Selected'
                                  : a.source === 'imported'
                                    ? 'Imported'
                                    : 'Secret Key'
                              }
                              variant={chosen === a.id ? 'info' : 'default'}
                              outlined={chosen !== a.id}
                            />
                          }
                        />
                      </Pressable>
                    ))}
                  </Stack>
                  <Field
                    type="password"
                    label="Password"
                    value={password}
                    onChange={setPassword}
                    testId="export-key-password"
                  />
                </>
              )}
              {error && (
                <Callout variant="error" data-testid="export-key-error">
                  {error}
                </Callout>
              )}
            </Stack>
          </Card>
        </Page>
      </Content>
    </>
  );
}
