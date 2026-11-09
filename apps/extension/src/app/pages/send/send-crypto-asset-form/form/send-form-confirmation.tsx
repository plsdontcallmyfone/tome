import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router';

import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { Stack } from 'cadre-styles/jsx';

import { Button, Callout } from '@cadre/ui';

import { NATIVE_DECIMALS, SOL_DECIMALS, TOKEN_SYMBOL, formatUnits } from '@shared/cadre/constants';
import { RouteUrls } from '@shared/route-urls';

import { FormAddressDisplayer } from '@app/components/address-displayer/form-address-displayer';
import {
  InfoCardAssetValue,
  InfoCardRow,
  InfoCardSeparator,
} from '@app/components/info-card/info-card';
import { Card, Content, Page } from '@app/components/layout';
import { PageHeader } from '@app/features/container/headers/page.header';
import { call } from '@app/query/cadre/api';
import { ASSETS } from '@app/query/cadre/assets';
import { useRefreshCadre } from '@app/query/cadre/hooks';

import type { SendReviewState } from './send-form';

/** The wallet's send review: amount, recipient, total, fee, nonce, then broadcast. */
export function SendFormConfirmation() {
  const location = useLocation();
  const navigate = useNavigate();
  const refresh = useRefreshCadre();
  const s = location.state as SendReviewState | null;
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!s)
    return (
      <>
        <PageHeader title="Review" />
        <Content>
          <Page>
            <Callout variant="warning" title="Nothing to review">
              Start the send again from the home screen.
            </Callout>
          </Page>
        </Content>
      </>
    );

  const a = ASSETS[s.asset];
  const amount = formatUnits(s.amount, a.decimals, a.decimals);
  const feeLabel =
    s.asset === 'cadre'
      ? `${formatUnits(s.fee, NATIVE_DECIMALS, 9)} ${TOKEN_SYMBOL}`
      : `${formatUnits(s.fee, SOL_DECIMALS, 9)} native coin`;
  const total =
    s.asset === 'cadre'
      ? `${formatUnits(BigInt(s.amount) + BigInt(s.fee), NATIVE_DECIMALS, 9)} ${TOKEN_SYMBOL}`
      : s.asset === 'sol'
        ? `${formatUnits(BigInt(s.amount) + BigInt(s.fee), SOL_DECIMALS, 9)} native coin`
        : `${amount} ${a.symbol} + ${feeLabel}`;

  async function onBroadcastTransaction() {
    if (!s) return;
    setIsLoading(true);
    setError(null);
    try {
      const ref =
        s.asset === 'cadre'
          ? await call<string>('sendNative', { to: s.recipient, amount: s.amount, fee: s.fee })
          : s.asset === 'sol'
            ? await call<string>('sendSol', { to: s.recipient, amount: s.amount })
            : await call<string>('sendToken', { to: s.recipient, amount: s.amount });
      await refresh();
      void navigate(RouteUrls.SentTxSummary.replace(':symbol', s.asset).replace(':txid', ref), {
        replace: true,
        state: s,
      });
    } catch (e) {
      setError((e as Error).message);
      setIsLoading(false);
    }
  }

  return (
    <>
      <PageHeader title="Review" />
      <Content>
        <Page>
          <Card
            dataTestId={SendCryptoAssetSelectors.ConfirmationDetails}
            contentStyle={{ p: 'space.00' }}
            footer={
              <Button
                aria-busy={isLoading}
                data-testid={SendCryptoAssetSelectors.ConfirmSendTxBtn}
                onClick={onBroadcastTransaction}
                width="100%"
              >
                Confirm and send transaction
              </Button>
            }
          >
            <InfoCardAssetValue
              data-testid={SendCryptoAssetSelectors.ConfirmationDetailsAssetValue}
              mb="space.05"
              mt={['unset', 'space.05']}
              px="space.05"
              symbol={a.symbol}
              value={amount}
            />
            {error && (
              <Callout variant="error" title="Not sent" mx="space.05" mb="space.05">
                {error}
              </Callout>
            )}
            <Stack pb="space.06" px="space.06" width="100%">
              <InfoCardRow
                title="To"
                value={<FormAddressDisplayer address={s.recipient} />}
                data-testid={SendCryptoAssetSelectors.ConfirmationDetailsRecipient}
              />
              <InfoCardSeparator />
              <InfoCardRow title="Network" value={a.network} />
              <InfoCardRow title="Total spend" value={total} />
              <InfoCardRow title="Sending" value={`${amount} ${a.symbol}`} />
              <InfoCardRow
                title="Fee"
                value={feeLabel}
                data-testid={SendCryptoAssetSelectors.ConfirmationDetailsFee}
              />
              {s.asset === 'cadre' && s.nonce !== undefined && (
                <InfoCardRow title="Nonce" value={String(s.nonce)} />
              )}
            </Stack>
          </Card>
        </Page>
      </Content>
    </>
  );
}
