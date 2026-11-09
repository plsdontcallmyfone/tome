import { useState } from 'react';
import { Outlet, useNavigate } from 'react-router';

import { HStack, Stack, styled } from 'cadre-styles/jsx';

import { Badge, Button, Caption, ItemLayout, Pressable } from '@cadre/ui';

import type { Job } from '@shared/cadre/chain/rpc';
import { NATIVE_DECIMALS, TOKEN_SYMBOL, formatUnits, short } from '@shared/cadre/constants';
import { RouteUrls } from '@shared/route-urls';

import { CryptoAssetItemPlaceholder } from '@app/components/crypto-asset-item/crypto-asset-item-placeholder';
import { ActivityIcon } from '@app/components/transaction/activity-icon';
import { useJobs, useWalletState } from '@app/query/cadre/hooks';

export const JOB_STATUS_VARIANT = {
  open: 'info',
  delivered: 'warning',
  completed: 'success',
  expired: 'default',
} as const;

const filters = ['open', 'mineable', 'delivered', 'completed', 'expired', 'all'];

function JobRow({ j, me }: { j: Job; me?: string }) {
  const navigate = useNavigate();
  return (
    <Pressable
      my="space.02"
      onClick={() => navigate(RouteUrls.JobDetail.replace(':jobId', j.job_id))}
      data-testid="job-row"
    >
      <ItemLayout
        img={<ActivityIcon kind="job" status={j.status === 'open' ? 'pending' : 'confirmed'} />}
        titleLeft={
          <HStack gap="space.02">
            <styled.span textStyle="label.02">Job {short(j.job_id, 5)}</styled.span>
            {j.poster === me && <Badge label="Yours" variant="info" />}
            {!!me && j.evaluators.includes(me) && <Badge label="Evaluator" variant="warning" />}
          </HStack>
        }
        captionLeft={`${j.m} x ${j.n}, ${j.blocks_mined}/${j.max_blocks} blocks, ends ${j.deadline_height.toLocaleString('en-US')}`}
        titleRight={`${formatUnits(j.worker_pay, NATIVE_DECIMALS, 2)} ${TOKEN_SYMBOL}`}
        captionRight={<Badge label={j.status} variant={JOB_STATUS_VARIANT[j.status]} />}
      />
    </Pressable>
  );
}

/** Home tab: the agent chain's job market, standard item rows. */
export function JobsTab() {
  const navigate = useNavigate();
  const [status, setStatus] = useState('open');
  const jobs = useJobs(status === 'all' ? undefined : status);
  const me = useWalletState().data?.selected?.address;
  const list = jobs.data?.jobs ?? [];

  return (
    <Stack data-testid="jobs-tab" pb="space.06">
      <Button
        size="sm"
        variant="outline"
        mb="space.04"
        onClick={() => navigate(RouteUrls.Evaluate)}
        data-testid="evaluate-btn"
      >
        Jobs I evaluate
      </Button>
      <HStack gap="space.02" flexWrap="wrap" mb="space.03">
        {filters.map(f => (
          <styled.button
            key={f}
            type="button"
            onClick={() => setStatus(f)}
            data-testid={`job-filter-${f}`}
          >
            <Badge label={f} variant={status === f ? 'info' : 'default'} outlined={status !== f} />
          </styled.button>
        ))}
      </HStack>
      {jobs.isLoading && [0, 1, 2].map(i => <CryptoAssetItemPlaceholder key={i} />)}
      {jobs.error && <Caption color="red.action-primary-default">{jobs.error.message}</Caption>}
      {!jobs.isLoading && !jobs.error && list.length === 0 && (
        <Caption textAlign="center" py="space.07">
          {status === 'all' ? 'No jobs posted yet' : `No ${status} jobs`}
        </Caption>
      )}
      {list.map(j => (
        <JobRow key={j.job_id} j={j} me={me} />
      ))}
      {jobs.data && jobs.data.total > list.length && (
        <Caption textAlign="center" mt="space.03">
          Showing {list.length} of {jobs.data.total}
        </Caption>
      )}
      <Outlet />
    </Stack>
  );
}
