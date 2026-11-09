import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router';

import { Button, Callout } from '@kit/ui';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { Stack } from 'kit-styles/jsx';

import { RouteUrls } from '@shared/route-urls';
import { SOL_DECIMALS, formatUnits } from '@shared/tome/constants';

import { FormAddressDisplayer } from '@app/components/address-displayer/form-address-displayer';
import {
  InfoCardAssetValue,
  InfoCardRow,
  InfoCardSeparator,
} from '@app/components/info-card/info-card';
import { Card, Content, Page } from '@app/components/layout';
import { PageHeader } from '@app/features/container/headers/page.header';
import { call } from '@app/query/tome/api';
import { ASSETS } from '@app/query/tome/assets';
import { useRefreshWallet } from '@app/query/tome/hooks';

import type { SendReviewState } from './send-form';

/** The wallet's send review: amount, recipient, total, fee, then broadcast. */
export function SendFormConfirmation() {
  const location = useLocation();
  const navigate = useNavigate();
  const refresh = useRefreshWallet();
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
  const feeLabel = `${formatUnits(s.fee, SOL_DECIMALS, 9)} SOL`;
  const total = `${formatUnits(BigInt(s.amount) + BigInt(s.fee), SOL_DECIMALS, 9)} SOL`;

  async function onBroadcastTransaction() {
    if (!s) return;
    setIsLoading(true);
    setError(null);
    try {
      const ref = await call<string>('sendSol', { to: s.recipient, amount: s.amount });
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
            </Stack>
          </Card>
        </Page>
      </Content>
    </>
  );
}
