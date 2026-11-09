import { useState } from 'react';
import { useNavigate } from 'react-router';

import { HStack, Stack, styled } from 'cadre-styles/jsx';

import { Badge, Callout, Caption, ItemLayout, Pressable } from '@cadre/ui';

import { NATIVE_DECIMALS, TOKEN_SYMBOL, formatUnits, short } from '@shared/cadre/constants';
import { shortAddress } from '@shared/cadre/core/cx-address';
import { RouteUrls } from '@shared/route-urls';

import { CryptoAssetItemPlaceholder } from '@app/components/crypto-asset-item/crypto-asset-item-placeholder';
import { Card, Content, Page } from '@app/components/layout';
import { ActivityIcon } from '@app/components/transaction/activity-icon';
import { PageHeader } from '@app/features/container/headers/page.header';
import { JOB_STATUS_VARIANT } from '@app/features/jobs/jobs-tab';
import { useEvaluatorJobs } from '@app/query/cadre/hooks';

/**
 * Jobs that name an account of this wallet as evaluator (the Cadre API's evaluator index);
 * delivered ones wait for a verdict, rejected ones had a delivery turned down.
 */
export function EvaluateJobsPage() {
  const navigate = useNavigate();
  const [status, setStatus] = useState<'delivered' | 'rejected' | 'all'>('delivered');
  const q = useEvaluatorJobs(status);
  const jobs = q.data?.jobs ?? [];

  return (
    <>
      <PageHeader title="Jobs I evaluate" />
      <Content>
        <Page>
          <Card dataTestId="evaluate-jobs">
            <Stack gap="space.03">
              <styled.p textStyle="caption.01" color="ink.text-subdued">
                A job's buyer names its evaluators. When one of your accounts is among them and the
                job is delivered, open it to check the result and complete or reject it.
              </styled.p>
              <HStack gap="space.02">
                {(['delivered', 'rejected', 'all'] as const).map(f => (
                  <styled.button
                    key={f}
                    type="button"
                    onClick={() => setStatus(f)}
                    data-testid={`evaluate-filter-${f}`}
                  >
                    <Badge
                      label={
                        f === 'delivered'
                          ? 'Waiting for a verdict'
                          : f === 'rejected'
                            ? 'Rejected'
                            : 'All'
                      }
                      variant={status === f ? 'info' : 'default'}
                      outlined={status !== f}
                    />
                  </styled.button>
                ))}
              </HStack>
              {q.isLoading && [0, 1].map(i => <CryptoAssetItemPlaceholder key={i} />)}
              {q.error && <Callout variant="error">{q.error.message}</Callout>}
              {q.data && jobs.length === 0 && (
                <Caption textAlign="center" py="space.07" data-testid="evaluate-empty">
                  {status === 'delivered'
                    ? 'No delivered job names your accounts as evaluator'
                    : status === 'rejected'
                      ? 'No job you evaluate has a rejected delivery'
                      : 'No job names your accounts as evaluator'}
                </Caption>
              )}
              {jobs.map(j => (
                <Pressable
                  key={j.job_id}
                  my="space.02"
                  onClick={() => navigate(RouteUrls.JobDetail.replace(':jobId', j.job_id))}
                  data-testid="evaluate-row"
                >
                  <ItemLayout
                    img={
                      <ActivityIcon
                        kind="job"
                        status={j.status === 'delivered' ? 'pending' : 'confirmed'}
                      />
                    }
                    titleLeft={`Job ${short(j.job_id, 5)}`}
                    captionLeft={
                      (j.deliverer
                        ? `Delivered by ${shortAddress(j.deliverer)}, ${j.threshold} of ${j.evaluators.length}`
                        : `${j.threshold} of ${j.evaluators.length} evaluators`) +
                      (j.rejects_indexed ? `, rejected ${j.rejects_indexed}x` : '')
                    }
                    titleRight={`${formatUnits(j.worker_pay, NATIVE_DECIMALS, 2)} ${TOKEN_SYMBOL}`}
                    captionRight={<Badge label={j.status} variant={JOB_STATUS_VARIANT[j.status]} />}
                  />
                </Pressable>
              ))}
            </Stack>
          </Card>
        </Page>
      </Content>
    </>
  );
}
