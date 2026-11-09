import { useLocation, useNavigate, useParams } from 'react-router';

import { useQuery } from '@tanstack/react-query';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { Stack } from 'cadre-styles/jsx';

import { formatUnits } from '@shared/cadre/constants';
import { RouteUrls } from '@shared/route-urls';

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
import { call } from '@app/query/cadre/api';
import { ASSETS, isAssetId } from '@app/query/cadre/assets';

import { TxDone } from '../send-crypto-asset-form/components/tx-done';
import type { SendReviewState } from '../send-crypto-asset-form/form/send-form';

interface TxStatus {
  status: string;
  confirmations?: number;
  finalityK?: number;
  final?: boolean;
  height?: number | null;
  error?: string;
  detail?: string;
}

/** The wallet's "Sent" summary, with live K-deep finality for agent-chain sends. */
export function SentTxSummary() {
  const { symbol, txid = '' } = useParams();
  const s = useLocation().state as SendReviewState | null;
  const navigate = useNavigate();
  const toast = useToast();
  const { onCopy } = useClipboard(txid);
  const asset = isAssetId(symbol) ? symbol : 'cadre';
  const a = ASSETS[asset];
  const side = asset === 'cadre' ? 'cadre' : 'solana';
  const status = useQuery({
    queryKey: ['cadre', 'txStatus', side, txid],
    queryFn: () => call<TxStatus>('txStatus', { chain: side, ref: txid }),
    refetchInterval: q => (q.state.data?.final ? false : 2000),
  });
  const st = status.data;
  const statusLabel =
    side === 'cadre'
      ? st?.final
        ? `Final (${st.finalityK} blocks deep)`
        : st?.status === 'included'
          ? `In block ${st.height}, ${st.confirmations ?? 0} / ${st.finalityK} confirmations`
          : st?.status === 'preconfirmed'
            ? (st.detail ?? 'Preconfirmed, not binding until it is in a block')
            : 'Submitted, waiting for a block'
      : (st?.status ?? 'Submitted');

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
              <InfoCardRow
                title={side === 'cadre' ? 'Tx hash' : 'Signature'}
                value={`${txid.slice(0, 8)}...${txid.slice(-6)}`}
              />
            </Stack>
          </Card>
        </Page>
      </Content>
    </>
  );
}
