import { useLocation, useNavigate, useParams } from 'react-router';

import { useQuery } from '@tanstack/react-query';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { Stack } from 'kit-styles/jsx';

import { RouteUrls } from '@shared/route-urls';
import { formatUnits } from '@shared/tome/constants';

import { useClipboard } from '@app/common/hooks/use-copy-to-clipboard';
import { FormAddressDisplayer } from '@app/components/address-displayer/form-address-displayer';
import {
  InfoCardAssetValue,
  InfoCardRow,
  InfoCardSeparator,
} from '@app/components/info-card/info-card';
import { Card, Content, Page, SummaryFooter } from '@app/components/layout';
import { PageHeader } from '@app/features/container/headers/page.header';
import { useToast } from '@app/features/toasts/use-toast';
import { call } from '@app/query/tome/api';
import { ASSETS, isAssetId } from '@app/query/tome/assets';

import { TxDone } from '../send-crypto-asset-form/components/tx-done';
import type { SendReviewState } from '../send-crypto-asset-form/form/send-form';

interface TxStatus {
  status: string;
  error?: string;
}

/** The wallet's "Sent" summary with the live Solana commitment. */
export function SentTxSummary() {
  const { symbol, txid = '' } = useParams();
  const s = useLocation().state as SendReviewState | null;
  const navigate = useNavigate();
  const toast = useToast();
  const { onCopy } = useClipboard(txid);
  const asset = isAssetId(symbol) ? symbol : 'sol';
  const a = ASSETS[asset];
  const status = useQuery({
    queryKey: ['wallet', 'txStatus', txid],
    queryFn: () => call<TxStatus>('txStatus', { ref: txid }),
    refetchInterval: q =>
      q.state.data?.status === 'finalized' || q.state.data?.status === 'failed' ? false : 2000,
  });
  const st = status.data;
  const statusLabel = st?.error ? `Failed: ${st.error}` : (st?.status ?? 'Submitted');

  return (
    <>
      <PageHeader title="Sent" isSummaryPage />
      <Content>
        <Page>
          <Card
            data-testid={SendCryptoAssetSelectors.SentTransactionSummary}
            contentStyle={{ p: 'space.00' }}
            footer={
              <SummaryFooter
                onClickCopy={() => {
                  onCopy();
                  toast.success('ID copied!');
                }}
                onClickLink={() => navigate(RouteUrls.Activity)}
              />
            }
          >
            <TxDone />
            <InfoCardAssetValue
              px="space.05"
              symbol={a.symbol}
              value={s ? formatUnits(s.amount, a.decimals, a.decimals) : ''}
            />
            <Stack pb="space.06" px="space.06" width="100%">
              {s?.recipient && (
                <>
                  <InfoCardRow title="To" value={<FormAddressDisplayer address={s.recipient} />} />
                  <InfoCardSeparator />
                </>
              )}
              <InfoCardRow title="Network" value={a.network} />
              <InfoCardRow title="Status" value={statusLabel} data-testid="sent-status" />
              <InfoCardRow title="Signature" value={`${txid.slice(0, 8)}...${txid.slice(-6)}`} />
            </Stack>
          </Card>
        </Page>
      </Content>
    </>
  );
}
