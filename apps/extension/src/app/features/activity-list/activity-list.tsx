import { useState } from 'react';
import { Outlet, useNavigate } from 'react-router';

import { Box, Stack, styled } from 'cadre-styles/jsx';

import { Button, Caption } from '@cadre/ui';
import { truncateMiddle } from '@cadre/utils';

import {
  NATIVE_DECIMALS,
  SOL_DECIMALS,
  SPL_DECIMALS,
  TOKEN_SYMBOL,
  formatUnits,
} from '@shared/cadre/constants';
import { displayCx, shortAddress } from '@shared/cadre/core/cx-address';
import type { ActivityItem, PendingTransfer } from '@shared/cadre/types';
import { RouteUrls } from '@shared/route-urls';

import { displayDate, isoDateToLocalDateSafe } from '@app/common/date-utils';
import { BridgeTransferItem } from '@app/components/bridge-transfer-item/bridge-transfer-item';
import { LoadingSpinner } from '@app/components/loading-spinner';
import { TransactionItemLayout } from '@app/components/transaction-item/transaction-item.layout';
import { ActivityIcon, type ActivityIconKind } from '@app/components/transaction/activity-icon';
import { TransactionTitle } from '@app/components/transaction/transaction-title';
import {
  type ChainActivityTx,
  useActivity,
  useMiningRewards,
  usePendingTransfers,
} from '@app/query/cadre/hooks';
import { useIsPrivateMode } from '@app/store/settings/settings.selectors';

import { NoAccountActivity } from './components/no-account-activity';
import { ActivityListTabWrapper } from './components/tab-wrapper';
import { type TxDetail, TxDetailSheet } from './components/tx-detail-sheet';

function SectionLayout({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Box mb="space.06">
      <styled.span textStyle="body.02" color="ink.text-subdued">
        {title}
      </styled.span>
      <Stack mt="space.04">{children}</Stack>
    </Box>
  );
}

const native = (v: string) => `${formatUnits(v, NATIVE_DECIMALS, 4)} ${TOKEN_SYMBOL}`;

function chainKind(t: ChainActivityTx): ActivityIconKind {
  if (t.kind === 'BridgeLock' || t.kind === 'BridgeUnlock') return 'bridge';
  if (t.kind === 'PostJob' || t.kind === 'SubmitResult' || t.kind === 'CompleteJob') return 'job';
  if (t.flow === 'in') return 'in';
  if (t.flow === 'out') return 'out';
  return 'other';
}

function localAmount(a: ActivityItem): string | undefined {
  if (!a.amount) return undefined;
  if (a.kind === 'send-sol') return `${formatUnits(a.amount, SOL_DECIMALS, 4)} native coin`;
  if (a.kind === 'send-token' || a.kind === 'bridge-in')
    return `${formatUnits(a.amount, SPL_DECIMALS, 4)} ${TOKEN_SYMBOL}`;
  if (a.chain === 'cadre') return native(a.amount);
  return undefined;
}

function localKind(a: ActivityItem): ActivityIconKind {
  if (a.kind.startsWith('bridge')) return 'bridge';
  if (a.kind.includes('job') || a.kind === 'reject-result') return 'job';
  if (a.kind.startsWith('send')) return 'out';
  return 'other';
}

function finalityCaption(t: ChainActivityTx, k: number) {
  return t.final
    ? `Final, height ${t.height}`
    : `${Math.min(t.confirmations, k)} / ${k} confirmations`;
}

function BridgeHistoryLink({ compact = false }: { compact?: boolean }) {
  const navigate = useNavigate();
  return (
    <Button
      size="sm"
      variant="outline"
      width={compact ? 'auto' : '100%'}
      px={compact ? 'space.05' : undefined}
      mb={compact ? undefined : 'space.04'}
      onClick={() => navigate(RouteUrls.BridgeTransfers)}
      data-testid="activity-bridge-history"
    >
      Bridge transfers in and out
    </Button>
  );
}

export function ActivityList() {
  const activity = useActivity();
  const pending = usePendingTransfers();
  const rewards = useMiningRewards().data;
  const mined = rewards?.blocks ?? [];
  const isPrivate = useIsPrivateMode();
  const [detail, setDetail] = useState<TxDetail | null>(null);

  if (activity.isLoading)
    return (
      <ActivityListTabWrapper padContent>
        <LoadingSpinner />
        <Outlet />
      </ActivityListTabWrapper>
    );

  const data = activity.data;
  const chain = data?.chain;
  const k = chain?.finalityK ?? 0;
  const chainTxs = chain?.txs ?? [];
  const onChain = new Set(chainTxs.map(t => t.tx_hash));
  const items = data?.items ?? [];
  const transferRefs = new Set((pending.data ?? []).map(p => p.sourceRef));
  const submittedChain = items.filter(
    a =>
      a.chain === 'cadre' &&
      (a.status === 'pending' || a.status === 'preconfirmed') &&
      !onChain.has(a.ref) &&
      !transferRefs.has(a.ref)
  );
  const solana = items.filter(a => a.chain === 'solana');
  const inFlight: PendingTransfer[] = (pending.data ?? []).filter(
    p => p.stage !== 'done' && p.stage !== 'failed'
  );

  const hasAny =
    inFlight.length > 0 ||
    submittedChain.length > 0 ||
    chainTxs.length > 0 ||
    solana.length > 0 ||
    mined.length > 0;

  if (!hasAny && !data?.chainError && !data?.solanaError)
    return (
      <ActivityListTabWrapper>
        <Stack alignItems="center" gap="space.05" pt="space.08" pb="space.06">
          <NoAccountActivity />
          <Caption maxWidth="32ch" textAlign="center">
            Sends, bridge transfers, jobs and mining rewards show up here.
          </Caption>
          <BridgeHistoryLink compact />
        </Stack>
        <Outlet />
      </ActivityListTabWrapper>
    );

  // Solana items grouped by date, like the wallet's transaction list
  const byDate = new Map<string, ActivityItem[]>();
  for (const a of solana) {
    const d = a.at ? new Date(a.at).toISOString().slice(0, 10) : 'unknown';
    byDate.set(d, [...(byDate.get(d) ?? []), a]);
  }

  return (
    <>
      <ActivityListTabWrapper>
        <BridgeHistoryLink />
        {(inFlight.length > 0 || submittedChain.length > 0) && (
          <SectionLayout title="Pending">
            {inFlight.map(p => (
              <BridgeTransferItem
                key={p.id}
                transfer={p}
                onOpen={() =>
                  setDetail({
                    title: p.direction === 'in' ? 'Bridge in' : 'Bridge out',
                    rows: [
                      ['Stage', p.stage],
                      ['Amount', `${formatUnits(p.amountSpl, SPL_DECIMALS, 6)} ${TOKEN_SYMBOL}`],
                      ['Source', p.sourceRef],
                      ...(p.confirmations !== undefined && p.finalityK
                        ? ([['Finality', `${p.confirmations} / ${p.finalityK}`]] as [
                            string,
                            string,
                          ][])
                        : []),
                      ...(p.destRef ? ([['Destination', p.destRef]] as [string, string][]) : []),
                      ...(p.error ? ([['Error', p.error]] as [string, string][]) : []),
                    ],
                  })
                }
              />
            ))}
            {submittedChain.map(a => (
              <TransactionItemLayout
                key={a.id}
                openTxLink={() =>
                  setDetail({
                    title: a.title,
                    rows: [
                      [
                        'Status',
                        a.status === 'preconfirmed'
                          ? (a.detail ?? 'Preconfirmed, not in a block yet')
                          : 'Submitted, not in a block yet',
                      ],
                      ['Tx hash', a.ref],
                    ],
                  })
                }
                txIcon={<ActivityIcon kind={localKind(a)} status="pending" />}
                txTitle={<TransactionTitle title={a.title} />}
                txCaption="Agent chain"
                txStatus={
                  <Caption color="yellow.action-primary-default">
                    {a.status === 'preconfirmed' ? 'Preconfirmed' : 'Pending'}
                  </Caption>
                }
                txValue={localAmount(a) ?? ''}
                isPrivate={isPrivate}
              />
            ))}
          </SectionLayout>
        )}

        {(chainTxs.length > 0 || data?.chainError) && (
          <SectionLayout title="Agent chain">
            {data?.chainError && (
              <Caption color="red.action-primary-default">{data.chainError}</Caption>
            )}
            {chainTxs.map(t => (
              <TransactionItemLayout
                key={t.tx_hash}
                openTxLink={() =>
                  setDetail({
                    title: t.summary,
                    rows: [
                      ['Kind', t.kind],
                      ['Tx hash', t.tx_hash],
                      ['Block height', String(t.height)],
                      ['Confirmations', `${t.confirmations} (final at ${k})`],
                      ['Final', t.final ? 'Yes' : 'No'],
                      ['From', t.from],
                      ...(t.counterparty
                        ? ([['Counterparty', displayCx(t.counterparty) ?? t.counterparty]] as [
                            string,
                            string,
                          ][])
                        : []),
                      ['Nonce', String(t.nonce)],
                      ['Fee', native(t.fee)],
                      ...(t.amount ? ([['Amount', native(t.amount)]] as [string, string][]) : []),
                    ],
                  })
                }
                txIcon={<ActivityIcon kind={chainKind(t)} status="confirmed" />}
                txTitle={<TransactionTitle title={t.summary} />}
                txCaption={
                  t.counterparty ? shortAddress(t.counterparty) : truncateMiddle(t.tx_hash, 4)
                }
                txStatus={
                  <Caption
                    color={t.final ? 'ink.text-subdued' : 'yellow.action-primary-default'}
                    data-testid="chain-finality"
                  >
                    {finalityCaption(t, k)}
                  </Caption>
                }
                txValue={
                  t.amount
                    ? `${t.flow === 'out' ? '-' : t.flow === 'in' ? '+' : ''}${native(t.amount)}`
                    : ''
                }
                isPrivate={isPrivate}
              />
            ))}
          </SectionLayout>
        )}

        {mined.length > 0 && rewards && (
          <SectionLayout title="Mining rewards">
            {mined.slice(0, 20).map(blk => (
              <TransactionItemLayout
                key={blk.hash}
                openTxLink={() =>
                  setDetail({
                    title: `Mined block ${blk.height.toLocaleString('en-US')}`,
                    rows: [
                      ['Work', blk.jobBlock ? 'Paid AI job' : 'Fallback work (fees only)'],
                      [
                        'Status',
                        blk.matured
                          ? 'Matured, credited'
                          : `Maturing, ${blk.confirmations} of ${rewards.finalityK} blocks`,
                      ],
                      ['Block hash', blk.hash],
                    ],
                  })
                }
                txIcon={<ActivityIcon kind="job" status={blk.matured ? 'confirmed' : 'pending'} />}
                txTitle={
                  <TransactionTitle title={`Mined block ${blk.height.toLocaleString('en-US')}`} />
                }
                txCaption={blk.jobBlock ? 'Paid AI job' : 'Fallback work'}
                txStatus={
                  blk.matured ? undefined : (
                    <Caption color="yellow.action-primary-default">Maturing</Caption>
                  )
                }
                txValue={native(blk.reward ?? blk.fees)}
                isPrivate={isPrivate}
              />
            ))}
          </SectionLayout>
        )}

        {data?.solanaError && (
          <SectionLayout title="Native">
            <Caption color="red.action-primary-default">{data.solanaError}</Caption>
          </SectionLayout>
        )}
        {[...byDate.entries()].map(([date, list]) => (
          <SectionLayout
            key={date}
            title={
              date === 'unknown'
                ? 'Native'
                : `Native, ${displayDate(isoDateToLocalDateSafe(date) ?? date)}`
            }
          >
            {list.map(a => (
              <TransactionItemLayout
                key={a.id}
                openTxLink={() =>
                  setDetail({
                    title: a.title,
                    rows: [
                      ['Status', a.status],
                      ['Signature', a.ref],
                      ...(a.detail ? ([['Detail', a.detail]] as [string, string][]) : []),
                      ...(a.origin ? ([['App', a.origin]] as [string, string][]) : []),
                      ...(a.error ? ([['Error', a.error]] as [string, string][]) : []),
                    ],
                  })
                }
                txIcon={<ActivityIcon kind={localKind(a)} status={a.status} />}
                txTitle={<TransactionTitle title={a.title} />}
                txCaption={truncateMiddle(a.ref, 4)}
                txStatus={
                  a.status !== 'confirmed' && a.status !== 'final' ? (
                    <Caption
                      color={
                        a.status === 'failed'
                          ? 'red.action-primary-default'
                          : 'yellow.action-primary-default'
                      }
                    >
                      {a.status === 'failed' ? 'Failed' : 'Pending'}
                    </Caption>
                  ) : undefined
                }
                txValue={localAmount(a) ?? ''}
                isPrivate={isPrivate}
              />
            ))}
          </SectionLayout>
        ))}
      </ActivityListTabWrapper>
      {detail && <TxDetailSheet detail={detail} onClose={() => setDetail(null)} />}
      <Outlet />
    </>
  );
}
