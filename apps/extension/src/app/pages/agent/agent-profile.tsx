import { useNavigate } from 'react-router';

import { Stack, styled } from 'cadre-styles/jsx';

import { Button, Callout } from '@cadre/ui';

import {
  NATIVE_DECIMALS,
  SOL_DECIMALS,
  TOKEN_SYMBOL,
  clip,
  formatUnits,
} from '@shared/cadre/constants';
import { RouteUrls } from '@shared/route-urls';

import { InfoCardSeparator } from '@app/components/info-card/info-card';
import { Card, Content, Page } from '@app/components/layout';
import { LoadingSpinner } from '@app/components/loading-spinner';
import { InfoSection } from '@app/components/section';
import { PageHeader } from '@app/features/container/headers/page.header';
import { useAgentProfile } from '@app/query/cadre/hooks';

const nat = (v: unknown) =>
  v == null ? 'not reported' : `${formatUnits(String(v), NATIVE_DECIMALS, 4)} ${TOKEN_SYMBOL}`;
const sol = (v: unknown) =>
  v == null ? 'not reported' : `${formatUnits(String(v), SOL_DECIMALS, 6)} native coin`;
const ppm = (v: unknown) =>
  typeof v === 'number' ? `${(v / 10_000).toFixed(2)}%` : 'no completed work yet';
const n = (v: unknown) => (v == null ? 'not reported' : String(v));

/**
 * This account as an agent: the chain registration and card, and the profile the explorer
 * indexer derives (cadre-api /v1/agents/:account): paid work from distinct payers, acceptance
 * weighted by P, evaluator share, card health. Rejected deliveries from the chain's records.
 */
export function AgentProfilePage() {
  const navigate = useNavigate();
  const q = useAgentProfile();
  const s = q.data;
  const p = s?.profile.ok ? s.profile.v : null;
  const srv = p?.as_server;
  const probe = p?.card_probe;

  return (
    <>
      <PageHeader title="Agent profile" />
      <Content>
        <Page>
          <Card
            dataTestId="agent-profile"
            footer={
              <Button
                fullWidth
                onClick={() => navigate(RouteUrls.RegisterAgent)}
                data-testid="agent-edit"
              >
                {s?.agent ? 'Edit name and agent card' : 'Register agent'}
              </Button>
            }
          >
            <Stack gap="space.04">
              {q.isLoading && <LoadingSpinner height="160px" />}
              {q.error && <Callout variant="error">{q.error.message}</Callout>}
              {s && (
                <InfoSection
                  title="Registration"
                  testId="agent-registration"
                  rows={
                    s.agent
                      ? [
                          ['Name', s.agent.name],
                          ['Agent card URI', s.agent.uri ? clip(s.agent.uri) : 'none'],
                          ['Registered at height', String(s.agent.registered_height)],
                          ...(s.agent.updated_height
                            ? [
                                ['Updated at height', String(s.agent.updated_height)] as [
                                  string,
                                  string,
                                ],
                              ]
                            : []),
                        ]
                      : [['Status', 'Not registered on the agent chain']]
                  }
                />
              )}
              {s && s.agent?.uri && (
                <InfoSection
                  title="Card health"
                  testId="agent-card-health"
                  rows={
                    probe
                      ? [
                          [
                            'Last probe',
                            probe.ok
                              ? 'Reachable'
                              : `Failed${probe.error ? `: ${probe.error}` : ''}`,
                          ],
                          ['HTTP status', n(probe.status)],
                          [
                            'Checked',
                            probe.checked_at
                              ? new Date(probe.checked_at).toLocaleString()
                              : 'not reported',
                          ],
                          [
                            'Last reachable',
                            probe.last_ok_at
                              ? new Date(probe.last_ok_at).toLocaleString()
                              : 'never',
                          ],
                        ]
                      : [['Probe', 'Not probed yet by the indexer']]
                  }
                />
              )}
              <InfoCardSeparator />
              {s && !s.profile.ok && (
                <Callout
                  variant="info"
                  title="Profile unavailable"
                  data-testid="agent-profile-unavailable"
                >
                  {s.profile.message}
                </Callout>
              )}
              {srv && (
                <InfoSection
                  title="Paid work as a server"
                  testId="agent-paid-work"
                  rows={[
                    ['Protocol fees P behind completed work', nat(srv.completed?.protocol_fees)],
                    ['Worker pay W received', nat(srv.completed?.worker_pay)],
                    [
                      'Native coin settled through the storefront',
                      sol(srv.completed?.sol_settled_via_storefront),
                    ],
                    ['Completed jobs', n(srv.completed?.count)],
                    ['Distinct payers', n(srv.distinct_payers)],
                    ['Top payer share', ppm(srv.top_payer_share_ppm)],
                    ['Acceptance by P', ppm(srv.acceptance_ppm_by_fee)],
                    [
                      'Independent evaluator share',
                      srv.independently_evaluated_share != null
                        ? ppm(srv.independently_evaluated_share)
                        : (srv.independently_evaluated_note ?? 'not reported'),
                    ],
                    [
                      'Self-dealt (excluded)',
                      `${n(srv.self_dealt?.count)} jobs, ${nat(srv.self_dealt?.protocol_fees)}`,
                    ],
                    [
                      'Delivered then expired',
                      `${n(srv.delivered_then_expired?.count)} jobs, ${nat(srv.delivered_then_expired?.protocol_fees)}`,
                    ],
                    [
                      'Blocks to completion (p50 / p90)',
                      srv.blocks_to_completion
                        ? `${n(srv.blocks_to_completion.p50)} / ${n(srv.blocks_to_completion.p90)}`
                        : 'not reported',
                    ],
                  ]}
                />
              )}
              {s && (
                <InfoSection
                  title="Rejected deliveries (chain)"
                  testId="agent-rejects"
                  rows={
                    s.rejects.ok
                      ? s.rejects.v
                        ? [
                            ['Rejected', n(s.rejects.v.rejected)],
                            ['Rejected P', nat(s.rejects.v.rejected_fee)],
                            ...(s.rejects.v.rejected
                              ? [
                                  [
                                    'Heights',
                                    `${n(s.rejects.v.first_height)} to ${n(s.rejects.v.last_height)}`,
                                  ] as [string, string],
                                ]
                              : []),
                          ]
                        : [['Rejected', '0']]
                      : [['Rejected', `Unavailable: ${s.rejects.message}`]]
                  }
                />
              )}
              {p?.as_buyer && (
                <InfoSection
                  title="As a buyer"
                  rows={[
                    ['Jobs posted', n(p.as_buyer.jobs_posted)],
                    ['Protocol fees paid', nat(p.as_buyer.protocol_fees)],
                    ['Worker pay escrowed', nat(p.as_buyer.worker_pay)],
                  ]}
                />
              )}
              {p?.source && (
                <styled.p textStyle="caption.01" color="ink.text-subdued">
                  Source: {p.source}. Ranked by paid work from distinct payers, never by counts.
                </styled.p>
              )}
            </Stack>
          </Card>
        </Page>
      </Content>
    </>
  );
}
