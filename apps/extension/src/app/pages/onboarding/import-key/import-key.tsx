// Onboarding with a base58 secret key (the owner's usual format). The wallet needs a
// recovery phrase for its vault, so a fresh phrase is generated underneath; the
// imported key is staged in the background (session memory only), encrypted
// with the password set on the next screen, and becomes the selected account.
import { useState } from 'react';
import { useNavigate } from 'react-router';

import { Stack, styled } from 'cadre-styles/jsx';

import { Button } from '@cadre/ui';

import { RouteUrls } from '@shared/route-urls';

import { useKeyActions } from '@app/common/hooks/use-key-actions';
import { Content, TwoColumnLayout } from '@app/components/layout';
import { OnboardingHeader } from '@app/features/container/headers/onboarding.header';
import { call } from '@app/query/cadre/api';

export function ImportKeyPage() {
  const navigate = useNavigate();
  const keyActions = useKeyActions();
  const [secret, setSecret] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [address, setAddress] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const r = await call<{ address: string }>('stageImport', { secret });
      setAddress(r.address);
      await keyActions.signOut();
      keyActions.generateWalletKey();
      void navigate(RouteUrls.SetPassword);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <>
      <OnboardingHeader />
      <Content>
        <TwoColumnLayout
          title={
            <>
              Import a <br /> secret <br /> key
            </>
          }
          content={
            <>
              Paste a secret key: the 64-byte keypair or a 32-byte seed, as text or a JSON byte
              array. The same key is your account on the agent chain and on Native. A new recovery
              phrase is created alongside it for extra accounts; the imported key is not covered by
              that phrase, so keep your own backup of it.
            </>
          }
        >
          <Stack gap="space.04" width="100%">
            <styled.textarea
              value={secret}
              onChange={e => setSecret(e.target.value)}
              placeholder="Base58 secret key"
              spellCheck={false}
              autoComplete="off"
              rows={4}
              data-testid="import-base58-input"
              p="space.04"
              border="default"
              borderRadius="sm"
              bg="ink.background-primary"
              color="ink.text-primary"
              textStyle="body.02"
              resize="none"
              style={{ wordBreak: 'break-all' }}
            />
            {error && (
              <styled.p color="red.action-primary-default" textStyle="label.03" role="alert">
                {error}
              </styled.p>
            )}
            {address && !error && (
              <styled.p textStyle="label.03" color="ink.text-subdued">
                Account {address}
              </styled.p>
            )}
            <Button
              onClick={() => void submit()}
              disabled={!secret.trim() || busy}
              aria-busy={busy}
              data-testid="import-base58-submit"
            >
              Continue
            </Button>
          </Stack>
        </TwoColumnLayout>
      </Content>
    </>
  );
}
