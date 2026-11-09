import { useState } from 'react';
import { useNavigate } from 'react-router';

import { Grid, Stack, styled } from 'cadre-styles/jsx';

import { Button, Callout } from '@cadre/ui';

import {
  NATIVE_DECIMALS,
  SOL_DECIMALS,
  TOKEN_SYMBOL,
  formatUnits,
  short,
} from '@shared/cadre/constants';
import type { Summary } from '@shared/cadre/summary';
import { RouteUrls } from '@shared/route-urls';

import { openInNewTab } from '@app/common/utils/open-in-new-tab';
import { Field } from '@app/components/field';
import { InfoCardSeparator } from '@app/components/info-card/info-card';
import { Card, Content, Page } from '@app/components/layout';
import { LoadingSpinner } from '@app/components/loading-spinner';
import { InfoSection } from '@app/components/section';
import { PageHeader } from '@app/features/container/headers/page.header';
import { useToast } from '@app/features/toasts/use-toast';
import { call } from '@app/query/cadre/api';
import { type AiState, useAiState, useRefreshCadre } from '@app/query/cadre/hooks';

interface Prepared {
  id: string;
  lamports: string;
  payTo: string;
  feePayer: string;
  network: string;
  rows: number | null;
  description: string | null;
  resource: string | null;
  summary: Summary;
}

interface Ticket {
  ticket_id: string;
  status?: string;
  rows?: number;
  rows_free?: number;
  rows_used_on_chain?: number;
  lamports_per_row?: number | string;
}

function CloseBalance() {
  const toast = useToast();
  const refresh = useRefreshCadre();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function close() {
    setBusy(true);
    setErr(null);
    try {
      await call('aiClose');
      toast.success('Balance settled: unused rows are refunded on the chain');
      await refresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Stack gap="space.02">
      <Button size="sm" variant="outline" aria-busy={busy} onClick={close} data-testid="ai-close">
        Settle and close now
      </Button>
      <styled.p textStyle="caption.01" color="ink.text-subdued">
        Completes your open balance tickets now; the unused rows' worker pay and fee come back on
        the agent chain. A wallet signature, not a transaction.
      </styled.p>
      {err && <Callout variant="error">{err}</Callout>}
    </Stack>
  );
}

function PrepaidSection({ s }: { s: Extract<AiState, { configured: true }> }) {
  const p = s.prepaid;
  if (!p.available)
    return (
      <Callout
        variant={p.pending ? 'info' : 'error'}
        title="Prepaid balance"
        data-testid="ai-prepaid-unavailable"
      >
        {p.message}
      </Callout>
    );
  const b = p.balance as { rows_free?: number; tickets?: Ticket[] };
  const tickets = Array.isArray(b.tickets) ? b.tickets : [];
  return (
    <InfoSection
      title="Prepaid balance"
      testId="ai-prepaid"
      rows={[
        ['Rows free', b.rows_free !== undefined ? String(b.rows_free) : 'not reported'],
        ['Open balance tickets', String(tickets.length)],
        ...tickets
          .slice(0, 5)
          .map(
            t =>
              [
                `Ticket ${short(t.ticket_id, 4)}`,
                `${t.rows_free ?? 'not reported'} of ${t.rows ?? 'not reported'} rows free, ${t.status ?? 'unknown'}`,
              ] as [string, string]
          ),
      ]}
    >
      {tickets.length > 0 && <CloseBalance />}
    </InfoSection>
  );
}

/**
 * AI gateway (SPEC 5.4) over the network's Cadre API: prepaid balance, an x402 top-up paid in
 * SOL through the storefront (partially signed here, the storefront pays the fee), and the
 * inference receipts this account's tickets left on the chain.
 */
export function AiGatewayPage() {
  const navigate = useNavigate();
  const toast = useToast();
  const refresh = useRefreshCadre();
  const q = useAiState();
  const s = q.data;
  const [rows, setRows] = useState('');
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [paid, setPaid] = useState<{ ticket_id?: string; order?: unknown; rows?: number } | null>(
    null
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function prepare() {
    setBusy(true);
    setError(null);
    setPaid(null);
    try {
      setPrepared(
        await call<Prepared>('aiTopupPrepare', { rows: rows.trim() ? Number(rows) : undefined })
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function pay() {
    if (!prepared) return;
    setBusy(true);
    setError(null);
    try {
      const r = await call<{ ticket_id?: string; order?: unknown; rows?: number }>('aiTopupPay', {
        id: prepared.id,
      });
      setPaid(r);
      setPrepared(null);
      toast.success('Top-up paid');
      await refresh();
    } catch (e) {
      setError((e as Error).message);
      setPrepared(null);
    } finally {
      setBusy(false);
    }
  }

  const configured = s?.configured === true;

  return (
    <>
      <PageHeader title="AI gateway" />
      <Content>
        <Page>
          <Card
            dataTestId="ai-gateway"
            footer={
              !configured ? (
                <Button fullWidth variant="outline" onClick={() => navigate(RouteUrls.Home)}>
                  Back
                </Button>
              ) : prepared ? (
                <Grid gridTemplateColumns="1fr 1fr" gap="space.03" width="100%">
                  <Button variant="outline" onClick={() => setPrepared(null)} disabled={busy}>
                    Cancel
                  </Button>
                  <Button aria-busy={busy} disabled={busy} onClick={pay} data-testid="ai-topup-pay">
                    Sign and pay
                  </Button>
                </Grid>
              ) : (
                <Button
                  fullWidth
                  aria-busy={busy}
                  disabled={busy}
                  onClick={prepare}
                  data-testid="ai-topup"
                >
                  Top up with native coin
                </Button>
              )
            }
          >
            <Stack gap="space.04">
              {q.isLoading && <LoadingSpinner height="120px" />}
              {q.error && <Callout variant="error">{q.error.message}</Callout>}
              {s && !s.configured && (
                <Callout
                  variant="info"
                  title="Not set up for this network"
                  data-testid="ai-unconfigured"
                >
                  The AI gateway is read through the Cadre API, and {s.network} has no Cadre API
                  URL. Add it to this network (Change network, Edit).
                </Callout>
              )}
              {s?.configured && (
                <>
                  <PrepaidSection s={s} />
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => navigate(RouteUrls.AiKeys)}
                    data-testid="ai-keys-link"
                  >
                    API keys for OpenAI clients
                  </Button>
                  <InfoCardSeparator />
                  <styled.span textStyle="label.01">Top up</styled.span>
                  <styled.p textStyle="caption.01" color="ink.text-subdued">
                    Paid in native coin over x402 through the storefront: one order buys one balance
                    ticket. The storefront pays the network fee and co-signs at settlement.
                  </styled.p>
                  <Field
                    label="Rows (empty: the gateway's default)"
                    value={rows}
                    onChange={setRows}
                    inputMode="numeric"
                    testId="ai-topup-rows"
                  />
                </>
              )}
              {prepared && (
                <Stack gap="space.03" data-testid="ai-topup-review">
                  <InfoSection
                    title="Confirm payment"
                    rows={[
                      [
                        'Pay exactly',
                        `${formatUnits(prepared.lamports, SOL_DECIMALS, 9)} native coin`,
                      ],
                      ['Base units', prepared.lamports],
                      ['Pay to', prepared.payTo],
                      ['Fee payer', `${short(prepared.feePayer, 6)} (storefront)`],
                      ['Network', prepared.network.replace(/^[a-z]+-/, '')],
                      [
                        'Rows',
                        prepared.rows !== null ? String(prepared.rows) : "gateway's default",
                      ],
                      ...(prepared.description
                        ? [['For', prepared.description] as [string, string]]
                        : []),
                    ]}
                  />
                  {prepared.summary.warnings.map(w => (
                    <Callout key={w} variant="warning">
                      {w}
                    </Callout>
                  ))}
                </Stack>
              )}
              {paid && (
                <Callout variant="success" title="Top-up paid" data-testid="ai-topup-done">
                  {paid.ticket_id
                    ? `Balance ticket ${short(paid.ticket_id, 6)}${paid.rows ? `, ${paid.rows} rows` : ''}.`
                    : 'The gateway accepted the payment.'}
                </Callout>
              )}
              {error && (
                <Callout variant="error" data-testid="ai-error">
                  {error}
                </Callout>
              )}
              {s?.configured && (
                <>
                  <InfoCardSeparator />
                  <Stack gap="space.03" data-testid="ai-receipts">
                    <styled.span textStyle="label.01">Recent receipts</styled.span>
                    {!s.receipts.ok && <Callout variant="error">{s.receipts.message}</Callout>}
                    {s.receipts.ok && s.receipts.items.length === 0 && (
                      <styled.p textStyle="caption.01" color="ink.text-subdued">
                        No inference tickets from this account yet.
                      </styled.p>
                    )}
                    {s.receipts.ok &&
                      s.receipts.items.map(r => (
                        <InfoSection
                          key={r.ticketId}
                          title={`Ticket ${short(r.ticketId, 6)}`}
                          testId="ai-receipt"
                          rows={[
                            ['Status', r.status],
                            ['Model', r.modelId ? short(r.modelId, 6) : 'not reported'],
                            [
                              'Worker pay',
                              r.workerPay !== null
                                ? `${formatUnits(r.workerPay, NATIVE_DECIMALS, 9)} ${TOKEN_SYMBOL}`
                                : 'not reported',
                            ],
                            [
                              'Blocks mined',
                              r.blocksMined !== null ? String(r.blocksMined) : 'not reported',
                            ],
                          ]}
                        >
                          {r.explorer ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => openInNewTab(r.explorer!)}
                              data-testid="ai-receipt-explorer"
                            >
                              View in explorer
                            </Button>
                          ) : (
                            <styled.p textStyle="caption.01" color="ink.text-subdued">
                              No explorer link: the Cadre API has no explorer configured.
                            </styled.p>
                          )}
                        </InfoSection>
                      ))}
                  </Stack>
                </>
              )}
            </Stack>
          </Card>
        </Page>
      </Content>
    </>
  );
}
