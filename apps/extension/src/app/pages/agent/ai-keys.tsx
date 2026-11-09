import { useState } from 'react';

import { Stack, styled } from 'cadre-styles/jsx';

import { Button, Callout, Caption, ItemLayout } from '@cadre/ui';

import { useClipboard } from '@app/common/hooks/use-copy-to-clipboard';
import { Field } from '@app/components/field';
import { InfoCardSeparator } from '@app/components/info-card/info-card';
import { Card, Content, Page } from '@app/components/layout';
import { LoadingSpinner } from '@app/components/loading-spinner';
import { InfoSection } from '@app/components/section';
import { PageHeader } from '@app/features/container/headers/page.header';
import { useToast } from '@app/features/toasts/use-toast';
import { call } from '@app/query/cadre/api';
import { useAiKeys, useRefreshCadre, useWalletState } from '@app/query/cadre/hooks';

interface Made {
  keyId: string;
  apiKey: string;
  baseUrl: string;
}

function NewKey({ made }: { made: Made }) {
  const { onCopy, hasCopied } = useClipboard(made.apiKey);
  return (
    <Callout variant="success" title="Key created, shown once" data-testid="ai-key-made">
      <Stack gap="space.02">
        <styled.span
          textStyle="label.02"
          wordBreak="break-all"
          data-testid="ai-key-secret"
          userSelect="all"
        >
          {made.apiKey}
        </styled.span>
        <styled.span textStyle="caption.01">
          Base URL for OpenAI clients: {made.baseUrl}. Send the key as Authorization: Bearer.
        </styled.span>
        <Button size="sm" variant="outline" onClick={onCopy} data-testid="ai-key-copy">
          {hasCopied ? 'Copied' : 'Copy key'}
        </Button>
      </Stack>
    </Callout>
  );
}

/**
 * AI gateway API keys (SPEC 5.4): GET /v1/keys, POST /v1/keys and DELETE /v1/keys/:id,
 * wallet-signed with cadre-auth-v2. A key lets any OpenAI client draw on this account's prepaid
 * balance. The list is the gateway's: every key of this account, wherever it was made, with its
 * created and last used times (never the secret).
 */
export function AiKeysPage() {
  const toast = useToast();
  const refresh = useRefreshCadre();
  const q = useAiKeys();
  const st = useWalletState().data;
  const [label, setLabel] = useState('');
  const [made, setMade] = useState<Made | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const configured = !!st?.network.cadreApi;

  async function create() {
    setBusy('create');
    setError(null);
    try {
      setMade(await call<Made>('aiKeyCreate', { label }));
      setLabel('');
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function revoke(keyId: string) {
    setBusy(keyId);
    setError(null);
    try {
      await call('aiKeyRevoke', { keyId });
      toast.success('Key revoked');
      if (made?.keyId === keyId) setMade(null);
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const keys = q.data?.keys ?? [];

  return (
    <>
      <PageHeader title="AI API keys" />
      <Content>
        <Page>
          <Card
            dataTestId="ai-keys"
            footer={
              <Button
                fullWidth
                aria-busy={busy === 'create'}
                disabled={!configured || !!busy}
                onClick={create}
                data-testid="ai-key-create"
              >
                Create API key
              </Button>
            }
          >
            <Stack gap="space.04">
              {!configured && (
                <Callout variant="info" title="Not set up for this network">
                  API keys are made through the Cadre API, and {st?.network.name ?? 'this network'}{' '}
                  has no Cadre API URL. Add it to this network (Change network, Edit).
                </Callout>
              )}
              <styled.p textStyle="caption.01" color="ink.text-subdued">
                Creating or revoking a key is a signature with this account's key, not a
                transaction. Anyone holding the key spends your prepaid AI balance until you revoke
                it.
              </styled.p>
              <Field
                label="Label (kept on this device)"
                value={label}
                onChange={setLabel}
                testId="ai-key-label"
              />
              {made && <NewKey made={made} />}
              {error && (
                <Callout variant="error" data-testid="ai-key-error">
                  {error}
                </Callout>
              )}
              <InfoCardSeparator />
              <InfoSection title="Keys on the gateway" testId="ai-key-list">
                {q.isLoading && <LoadingSpinner height="60px" />}
                {q.error && (
                  <Callout variant="error" data-testid="ai-key-list-error">
                    {q.error.message}
                  </Callout>
                )}
                {q.data && !q.data.available && q.data.reason && (
                  <Callout variant="info" title="Unavailable" data-testid="ai-key-list-unavailable">
                    {q.data.reason}
                  </Callout>
                )}
                {q.data?.available && keys.length === 0 && (
                  <Caption>This account has no API keys on {q.data.network}.</Caption>
                )}
                {keys.map(k => (
                  <styled.div key={k.keyId} data-testid="ai-key-row">
                    <ItemLayout
                      titleLeft={k.label ?? `Key ${k.keyId}`}
                      captionLeft={
                        <styled.span whiteSpace="normal" wordBreak="break-word">
                          {k.keyId}, made {new Date(k.createdAt).toLocaleDateString()},{' '}
                          {k.lastUsedAt === null
                            ? 'never used'
                            : `last used ${new Date(k.lastUsedAt).toLocaleString()}`}
                        </styled.span>
                      }
                      titleRight={
                        <Button
                          size="sm"
                          variant="outline"
                          aria-busy={busy === k.keyId}
                          disabled={!!busy}
                          onClick={() => revoke(k.keyId)}
                          data-testid="ai-key-revoke"
                        >
                          Revoke
                        </Button>
                      }
                    />
                  </styled.div>
                ))}
              </InfoSection>
            </Stack>
          </Card>
        </Page>
      </Content>
    </>
  );
}
