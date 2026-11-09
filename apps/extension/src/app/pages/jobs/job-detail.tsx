import { useState } from 'react';
import { useParams } from 'react-router';

import { HStack, Stack, styled } from 'cadre-styles/jsx';

import { Badge, Button, Callout, Link } from '@cadre/ui';

import type { Job } from '@shared/cadre/chain/rpc';
import {
  NATIVE_DECIMALS,
  TOKEN_SYMBOL,
  formatUnits,
  short,
  uriView,
} from '@shared/cadre/constants';
import { shortAddress } from '@shared/cadre/core/cx-address';

import { InfoCardAssetValue, InfoCardSeparator } from '@app/components/info-card/info-card';
import { Card, Content, Page } from '@app/components/layout';
import { LoadingSpinner } from '@app/components/loading-spinner';
import { InfoSection } from '@app/components/section';
import { PageHeader } from '@app/features/container/headers/page.header';
import { JOB_STATUS_VARIANT } from '@app/features/jobs/jobs-tab';
import { useToast } from '@app/features/toasts/use-toast';
import { call } from '@app/query/cadre/api';
import { useJob, useRefreshCadre, useWalletState } from '@app/query/cadre/hooks';

const nat = (v: string) => `${formatUnits(v, NATIVE_DECIMALS, 4)} ${TOKEN_SYMBOL}`;

interface ResultView {
  available: boolean;
  reason?: string;
  size?: number;
  idOk?: boolean;
  sizeOk?: boolean;
  hashOk?: boolean;
  preview?: number[];
  dataB64?: string;
}

/** Fetches the result blob (C) and re-derives result_hash = blake3_keyed(C, job_key). */
function ResultCheck({ jobId }: { jobId: string }) {
  const [r, setR] = useState<ResultView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    setErr(null);
    try {
      setR(await call<ResultView>('jobResult', { jobId }));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const ok = r?.available && r.hashOk && r.idOk && r.sizeOk;
  return (
    <Stack gap="space.03" data-testid="result-check">
      <Button size="sm" variant="outline" aria-busy={busy} onClick={run} data-testid="result-fetch">
        {r ? 'Check again' : 'Fetch and verify result'}
      </Button>
      {err && <Callout variant="error">{err}</Callout>}
      {r && !r.available && <Callout variant="info">{r.reason}</Callout>}
      {r?.available && (
        <Callout variant={ok ? 'success' : 'error'} title={ok ? 'Verified' : 'Mismatch'}>
          {ok
            ? `Blob id, size and result_hash match the chain. ${r.size?.toLocaleString('en-US')} bytes, C[0..${(r.preview?.length ?? 0) - 1}] = ${r.preview?.join(', ')}`
            : [!r.idOk && 'blob id', !r.sizeOk && 'size', !r.hashOk && 'result_hash']
                .filter(Boolean)
                .join(', ')}
        </Callout>
      )}
      {r?.dataB64 && (
        <Link
          href={`data:application/octet-stream;base64,${r.dataB64}`}
          download={`result-${jobId.slice(0, 12)}.i32`}
        >
          Download C (i32 LE, row-major)
        </Link>
      )}
    </Stack>
  );
}

/**
 * CompleteJob / RejectResult (SPEC 4.1) for a delivered job that names accounts of this wallet
 * as evaluators: raw ed25519 over the result or reject message, then one tx from this account.
 */
function EvaluatorActions({ j, mine }: { j: Job; mine: string[] }) {
  const toast = useToast();
  const refresh = useRefreshCadre();
  const [busy, setBusy] = useState<'complete' | 'reject' | null>(null);
  const [confirm, setConfirm] = useState<'complete' | 'reject' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const held = j.evaluators.filter(e => mine.includes(e)).length;
  const enough = held >= Math.max(1, j.threshold);
  async function run(verdict: 'complete' | 'reject') {
    setBusy(verdict);
    setErr(null);
    try {
      await call('evaluateJob', { jobId: j.job_id, verdict });
      toast.success(verdict === 'complete' ? 'CompleteJob sent' : 'RejectResult sent');
      setConfirm(null);
      await refresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  return (
    <Stack gap="space.03" data-testid="evaluator-actions">
      <styled.span textStyle="label.01">Evaluate this delivery</styled.span>
      <styled.p textStyle="caption.01" color="ink.text-subdued">
        This wallet holds {held} of the job's {j.evaluators.length} evaluator keys (threshold{' '}
        {j.threshold}). Complete pays the worker pay to the deliverer. Reject reopens the job with
        the same deadline; the deliverer may not deliver to it again and the reject goes on its
        record. Check the result above first.
      </styled.p>
      {!enough && (
        <Callout variant="info">
          The job needs {j.threshold} evaluator signatures; the other evaluators sign with their own
          wallets.
        </Callout>
      )}
      {confirm && (
        <Callout
          variant="warning"
          title={confirm === 'complete' ? 'Complete the job?' : 'Reject the delivery?'}
        >
          {confirm === 'complete'
            ? `Signs the result message for deliverer ${shortAddress(j.deliverer ?? '')} and sends CompleteJob.`
            : `Signs the reject message for deliverer ${shortAddress(j.deliverer ?? '')} and sends RejectResult.`}
        </Callout>
      )}
      <HStack gap="space.03">
        {confirm ? (
          <>
            <Button
              flex="1"
              variant="outline"
              size="sm"
              onClick={() => setConfirm(null)}
              disabled={!!busy}
            >
              Cancel
            </Button>
            <Button
              flex="1"
              size="sm"
              aria-busy={!!busy}
              disabled={!!busy}
              onClick={() => run(confirm)}
              data-testid="evaluate-confirm"
            >
              {confirm === 'complete' ? 'Sign and complete' : 'Sign and reject'}
            </Button>
          </>
        ) : (
          <>
            <Button
              flex="1"
              size="sm"
              disabled={!enough}
              onClick={() => setConfirm('complete')}
              data-testid="evaluate-complete"
            >
              Complete
            </Button>
            <Button
              flex="1"
              size="sm"
              variant="outline"
              disabled={!enough}
              onClick={() => setConfirm('reject')}
              data-testid="evaluate-reject"
            >
              Reject
            </Button>
          </>
        )}
      </HStack>
      {err && (
        <Callout variant="error" data-testid="evaluate-error">
          {err}
        </Callout>
      )}
    </Stack>
  );
}

export function JobDetailPage() {
  const { jobId } = useParams();
  const job = useJob(jobId);
  const st = useWalletState().data;
  const me = st?.selected?.address;
  const mine = (st?.accounts ?? []).map(a => a.address);
  const j = job.data as
    | (Job & { headerOk?: boolean; headerCheck?: string | null })
    | null
    | undefined;

  return (
    <>
      <PageHeader title="Job" />
      <Content>
        <Page>
          <Card contentStyle={{ p: 'space.00' }} dataTestId="job-detail">
            {job.isLoading && <LoadingSpinner height="200px" />}
            {job.error && (
              <Callout variant="error" m="space.05">
                {job.error.message}
              </Callout>
            )}
            {j === null && (
              <Callout variant="warning" m="space.05">
                No job with this id on the agent chain.
              </Callout>
            )}
            {j && (
              <>
                <InfoCardAssetValue
                  px="space.05"
                  value={formatUnits(j.worker_pay, NATIVE_DECIMALS, 4)}
                  symbol={TOKEN_SYMBOL}
                />
                <HStack justifyContent="center" gap="space.02" mb="space.04">
                  <styled.span textStyle="caption.01" color="ink.text-subdued">
                    Worker pay
                  </styled.span>
                  <Badge
                    label={`${j.status}${j.mineable ? ', mineable' : ''}`}
                    variant={JOB_STATUS_VARIANT[j.status]}
                    data-testid="job-status"
                  />
                </HStack>
                <Stack px="space.06" pb="space.06" gap="space.03">
                  {j.status === 'expired' && (
                    <Callout variant="warning">
                      Expired at height {j.closed_height || j.deadline_height}; worker pay went back
                      to the poster.
                    </Callout>
                  )}
                  <InfoSection
                    title="Terms"
                    rows={[
                      ['Job id', short(j.job_id, 8)],
                      ['Poster', j.poster === me ? 'You' : shortAddress(j.poster)],
                      ['Shape (m x n x k)', `${j.m} x ${j.n} x ${j.k}`],
                      ['Protocol fee', nat(j.protocol_fee)],
                      ['Deadline height', j.deadline_height.toLocaleString('en-US')],
                      ['Posted at height', j.posted_height.toLocaleString('en-US')],
                      [
                        'Evaluators',
                        `${j.threshold} of ${j.evaluators.length}${j.evaluators.some(e => mine.includes(e)) ? ' (includes you)' : ''}`,
                      ],
                      [
                        'Data',
                        <span key="d" data-testid="job-data-uri">
                          {uriView(j.data_uri).value}
                        </span>,
                      ],
                    ]}
                  />
                  <InfoCardSeparator />
                  <InfoSection
                    title="Mining"
                    rows={[
                      ['Blocks mined', `${j.blocks_mined} of ${j.max_blocks}`],
                      ['Subsidy paid', nat(j.subsidy_paid)],
                      ['Cap remaining', nat(j.cap_remaining)],
                      ['job_key', short(j.job_key, 8)],
                      [
                        'Header id',
                        j.header_id && j.header_id !== j.job_id ? 'poster (order)' : 'job id',
                      ],
                      [
                        'Header check',
                        <Badge
                          key="h"
                          data-testid="header-check"
                          label={j.headerOk ? 'job_key verified' : 'mismatch'}
                          variant={j.headerOk ? 'success' : 'error'}
                        />,
                      ],
                    ]}
                  />
                  <InfoCardSeparator />
                  <InfoSection
                    title="Result"
                    rows={[
                      ['Deliverer', j.deliverer ? shortAddress(j.deliverer) : 'None yet'],
                      ['Result hash', j.result_hash ? short(j.result_hash, 8) : 'None yet'],
                      ...(j.result_uri
                        ? ([['Result URI', uriView(j.result_uri).value]] as [string, string][])
                        : []),
                    ]}
                  />
                  {j.result_uri && <ResultCheck jobId={j.job_id} />}
                  {j.status === 'delivered' && j.evaluators.some(e => mine.includes(e)) && (
                    <>
                      <InfoCardSeparator />
                      <EvaluatorActions j={j} mine={mine} />
                    </>
                  )}
                </Stack>
              </>
            )}
          </Card>
        </Page>
      </Content>
    </>
  );
}
