import { useState } from 'react';
import { Outlet } from 'react-router';

import { Caption } from '@kit/ui';
import { truncateMiddle } from '@kit/utils';
import { Box, Stack, styled } from 'kit-styles/jsx';

import { SOL_DECIMALS, formatUnits } from '@shared/tome/constants';
import type { ActivityItem } from '@shared/tome/types';

import { displayDate, isoDateToLocalDateSafe } from '@app/common/date-utils';
import { LoadingSpinner } from '@app/components/loading-spinner';
import { TransactionItemLayout } from '@app/components/transaction-item/transaction-item.layout';
import { ActivityIcon, type ActivityIconKind } from '@app/components/transaction/activity-icon';
import { TransactionTitle } from '@app/components/transaction/transaction-title';
import { useActivity } from '@app/query/tome/hooks';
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

function localAmount(a: ActivityItem): string | undefined {
  if (!a.amount) return undefined;
  if (a.kind === 'send-sol') return `${formatUnits(a.amount, SOL_DECIMALS, 4)} SOL`;
  return undefined;
}

function localKind(a: ActivityItem): ActivityIconKind {
  if (a.kind.startsWith('send')) return 'out';
  return 'other';
}

export function ActivityList() {
  const activity = useActivity();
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
  const items = data?.items ?? [];

  if (items.length === 0 && !data?.solanaError)
    return (
      <ActivityListTabWrapper>
        <Stack alignItems="center" gap="space.05" pt="space.08" pb="space.06">
          <NoAccountActivity />
          <Caption maxWidth="32ch" textAlign="center">
            Sends and the transactions you approve for sites show up here.
          </Caption>
        </Stack>
        <Outlet />
      </ActivityListTabWrapper>
    );

  // grouped by date, like the wallet's transaction list
  const byDate = new Map<string, ActivityItem[]>();
  for (const a of items) {
    const d = a.at ? new Date(a.at).toISOString().slice(0, 10) : 'unknown';
    byDate.set(d, [...(byDate.get(d) ?? []), a]);
  }

  return (
    <>
      <ActivityListTabWrapper>
        {data?.solanaError && (
          <SectionLayout title="Solana">
            <Caption color="red.action-primary-default">{data.solanaError}</Caption>
          </SectionLayout>
        )}
        {[...byDate.entries()].map(([date, list]) => (
          <SectionLayout
            key={date}
            title={
              date === 'unknown' ? 'Solana' : displayDate(isoDateToLocalDateSafe(date) ?? date)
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
                  a.status !== 'confirmed' ? (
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
