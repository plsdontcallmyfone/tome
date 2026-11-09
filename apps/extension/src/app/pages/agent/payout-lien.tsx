import { useEffect, useState } from 'react';

import { Grid, Stack, styled } from 'cadre-styles/jsx';

import { Badge, Button, Callout } from '@cadre/ui';

import {
  NATIVE_DECIMALS,
  TOKEN_SYMBOL,
  formatUnits,
  parseUnits,
  short,
} from '@shared/cadre/constants';
import { shortAddress } from '@shared/cadre/core/cx-address';

import { Field } from '@app/components/field';
import { InfoCardSeparator } from '@app/components/info-card/info-card';
import { Card, Content, Page } from '@app/components/layout';
import { LoadingSpinner } from '@app/components/loading-spinner';
import { InfoSection } from '@app/components/section';
import { PageHeader } from '@app/features/container/headers/page.header';
import { useToast } from '@app/features/toasts/use-toast';
import { call } from '@app/query/cadre/api';
import { useAgentCredit, useRefreshCadre, useRoute, useWalletState } from '@app/query/cadre/hooks';

const nat = (v: string) => `${formatUnits(v, NATIVE_DECIMALS, 4)} ${TOKEN_SYMBOL}`;

/**
 * Payout lien (SPEC 4.4): SetRoute routes a share of this account's income (matured
 * coinbase, job pay, expiry refunds) to a Solana recipient, ClearRoute ends it early with
 * the release key's signature.
 */
export function PayoutLienPage() {
  const q = useRoute();
  const st = useWalletState().data;
  const ac = useAgentCredit();
  const toast = useToast();
  const refresh = useRefreshCadre();
  const me = st?.selected?.address ?? '';
  const r = q.data?.route;
  const height = q.data?.height;
  const [recipient, setRecipient] = useState('');
  const [bps, setBps] = useState('5000');
  const [until, setUntil] = useState('');
  const [cap, setCap] = useState('');
  const [releaseKey, setReleaseKey] = useState('');
  const [signature, setSignature] = useState('');
  const [payload, setPayload] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const terms = ac.data?.terms;

  // An active lien can only be extended: prefill its values (same recipient and release key).
  useEffect(() => {
    if (r?.active) {
      setRecipient(r.solana_recipient);
      setBps(String(r.route_bps));
      setUntil(String(r.until_height));
      setCap(formatUnits(r.cap, NATIVE_DECIMALS, 9).replace(/,/g, ''));
      setReleaseKey(r.release_key ?? '');
    }
  }, [r?.active, r?.route_nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  function applyAgentCreditTerms() {
    if (!terms || terms.error || terms.configured === false) return;
    if (terms.solana_recipient) setRecipient(String(terms.solana_recipient));
    if (terms.min_route_bps) setBps(String(terms.min_route_bps));
    if (terms.min_until_height) setUntil(String(terms.min_until_height));
    const keys: string[] = terms.release_keys ?? [];
    const named = keys.find(k => !/^0+$/.test(k));
    setReleaseKey(named ?? '');
  }

  async function setRoute() {
    setBusy(true);
    setError(null);
    try {
      await call('setRoute', {
        input: {
          solanaRecipient: recipient.trim(),
          routeBps: Number(bps),
          untilHeight: Number(until),
          cap: parseUnits(cap, NATIVE_DECIMALS).toString(),
          releaseKey: releaseKey.trim(),
        },
      });
      toast.success('SetRoute sent');
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function clearRoute() {
    setBusy(true);
    setError(null);
    try {
      await call('clearRoute', { account: me, signature: signature.trim() || undefined });
      toast.success('ClearRoute sent');
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const ownRelease = !!r?.release_key && !!st?.accounts.some(a => a.address === r.release_key);

  return (
    <>
      <PageHeader title="Payout lien" />
      <Content>
        <Page>
          <Card
            dataTestId="payout-lien"
            footer={
              <Button
                fullWidth
                aria-busy={busy}
                disabled={busy || !recipient.trim() || !until || !cap}
                onClick={setRoute}
                data-testid="lien-submit"
              >
                {r?.active ? 'Extend lien (SetRoute)' : 'Set lien (SetRoute)'}
              </Button>
            }
          >
            {q.isLoading && <LoadingSpinner height="120px" />}
            <Stack gap="space.04">
              {q.data && (
                <InfoSection
                  title="Current lien"
                  testId="lien-status"
                  rows={
                    r
                      ? [
                          [
                            'Status',
                            <Badge
                              key="s"
                              label={r.active ? 'Active' : r.cleared ? 'Cleared' : 'Ended'}
                              variant={r.active ? 'success' : 'default'}
                            />,
                          ],
                          ['Paid to (Native)', short(r.solana_recipient, 6)],
                          ['Share of income', `${(r.route_bps / 100).toFixed(2)}%`],
                          ['Until height', `${r.until_height} (tip ${height})`],
                          ['Cap', nat(r.cap)],
                          ['Routed so far', nat(r.routed)],
                          ['Sent to Native', nat(r.withdrawn)],
                          ['Pending (below 1 Native unit)', nat(r.pending)],
                          ['Release key', r.release_key ? shortAddress(r.release_key) : 'none'],
                          ['Lien nonce', String(r.route_nonce)],
                        ]
                      : [['Status', 'No lien: all income stays with this account']]
                  }
                />
              )}
              {r?.active && r.release_key && (
                <Stack gap="space.03" data-testid="lien-clear">
                  <InfoCardSeparator />
                  <styled.span textStyle="label.01">End early (ClearRoute)</styled.span>
                  {ownRelease ? (
                    <styled.p textStyle="body.02" color="ink.text-subdued">
                      The release key is one of this wallet&apos;s accounts: the signature is made
                      here.
                    </styled.p>
                  ) : (
                    <>
                      <styled.p textStyle="body.02" color="ink.text-subdued">
                        The release key holder signs the route-clear message; paste the 64-byte
                        signature (hex or base64).
                      </styled.p>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={async () =>
                          setPayload(await call<string>('routeClearPayload', { account: me }))
                        }
                      >
                        Show message to sign
                      </Button>
                      {payload && (
                        <styled.p
                          textStyle="caption.01"
                          wordBreak="break-all"
                          data-testid="lien-payload"
                        >
                          {payload}
                        </styled.p>
                      )}
                      <Field
                        label="Release signature"
                        value={signature}
                        onChange={setSignature}
                        testId="lien-sig"
                      />
                    </>
                  )}
                  <Button
                    variant="outline"
                    aria-busy={busy}
                    disabled={busy}
                    onClick={clearRoute}
                    data-testid="lien-clear-btn"
                  >
                    Clear lien
                  </Button>
                </Stack>
              )}
              <InfoCardSeparator />
              <styled.span textStyle="label.01">{r?.active ? 'Extend' : 'New lien'}</styled.span>
              <Callout variant="warning">
                While a lien is active, its share of your mining rewards, job pay and job refunds
                goes to the recipient. You can extend it but never shorten, redirect or cancel it.
              </Callout>
              {terms && !terms.error && terms.configured !== false && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={applyAgentCreditTerms}
                  data-testid="lien-use-ac-terms"
                >
                  Use Agent Credit terms
                </Button>
              )}
              <Field
                label="Recipient on Native"
                value={recipient}
                onChange={setRecipient}
                testId="lien-recipient"
              />
              <Grid gridTemplateColumns="1fr 1fr" gap="space.03">
                <Field
                  label="Share (bps, 1 to 10000)"
                  value={bps}
                  onChange={setBps}
                  inputMode="numeric"
                  testId="lien-bps"
                />
                <Field
                  label={`Until height (tip ${height ?? '-'})`}
                  value={until}
                  onChange={setUntil}
                  inputMode="numeric"
                  testId="lien-until"
                />
              </Grid>
              <Field
                label={`Cap (${TOKEN_SYMBOL}, lifetime)`}
                value={cap}
                onChange={setCap}
                inputMode="decimal"
                testId="lien-cap"
              />
              <Field
                label="Release key (empty: no early release)"
                value={releaseKey}
                onChange={setReleaseKey}
                testId="lien-release"
              />
              {error && <Callout variant="error">{error}</Callout>}
            </Stack>
          </Card>
        </Page>
      </Content>
    </>
  );
}
