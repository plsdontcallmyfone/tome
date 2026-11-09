import { useState } from 'react';
import { useNavigate } from 'react-router';

import { Grid, Stack, styled } from 'cadre-styles/jsx';

import { Button, Callout } from '@cadre/ui';

import { SPL_DECIMALS, TOKEN_SYMBOL, parseUnits } from '@shared/cadre/constants';
import type { Summary } from '@shared/cadre/summary';
import { RouteUrls } from '@shared/route-urls';

import { Field } from '@app/components/field';
import { InfoCardSeparator } from '@app/components/info-card/info-card';
import { Card, Content, Page } from '@app/components/layout';
import { LoadingSpinner } from '@app/components/loading-spinner';
import { InfoSection } from '@app/components/section';
import { PageHeader } from '@app/features/container/headers/page.header';
import { useToast } from '@app/features/toasts/use-toast';
import { call } from '@app/query/cadre/api';
import { useAgentCredit, useRefreshCadre, useWalletState } from '@app/query/cadre/hooks';

/** Flattens an API object into info rows (scalars only, first level and one below). */
function rowsOf(o: unknown, prefix = ''): [string, string][] {
  if (!o || typeof o !== 'object') return [];
  const out: [string, string][] = [];
  for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
    if (v === null || v === undefined) continue;
    if (typeof v === 'object' && !Array.isArray(v)) {
      if (!prefix) out.push(...rowsOf(v, `${k}.`));
      continue;
    }
    const s = Array.isArray(v) ? v.join(', ') : String(v);
    out.push([`${prefix}${k}`, s.length > 28 ? `${s.slice(0, 12)}...${s.slice(-8)}` : s]);
  }
  return out.slice(0, 14);
}

interface Prepared {
  tx: string;
  summary: Summary;
  signers: string[];
  simulation: { ok: boolean; error?: unknown; computeUnits?: number } | null;
}

/**
 * Agent Credit cadre lines (~/agent-credit, ac_cadre): read through the network's Agent Credit
 * API; draws are built by the API as unsigned transactions and signed here with the Solana key.
 */
export function AgentCreditPage() {
  const st = useWalletState().data;
  const navigate = useNavigate();
  const toast = useToast();
  const refresh = useRefreshCadre();
  const ac = useAgentCredit();
  const configured = !!st?.network.agentCreditApi;
  const [agentId, setAgentId] = useState('');
  const [line, setLine] = useState<unknown>(null);
  const [kind, setKind] = useState<'cadre.draw_job' | 'cadre.draw_mining'>('cadre.draw_job');
  const [amount, setAmount] = useState('');
  const [days, setDays] = useState('30');
  const [maxFee, setMaxFee] = useState('');
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function lookup() {
    setError(null);
    try {
      setLine(await call('agentCreditLine', { agentId: agentId.trim() }));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function prepare() {
    setBusy(true);
    setError(null);
    try {
      setPrepared(
        await call<Prepared>('agentCreditPrepare', {
          action: kind,
          params: {
            agentId: agentId.trim(),
            amount: parseUnits(amount, SPL_DECIMALS).toString(),
            term: String(Math.round(Number(days) * 86400)),
            maxFee: parseUnits(maxFee || '0', SPL_DECIMALS).toString(),
          },
        })
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function send() {
    if (!prepared) return;
    setBusy(true);
    setError(null);
    try {
      await call('agentCreditSend', {
        tx: prepared.tx,
        title: `Agent Credit ${kind.replace('cadre.', '')}`,
      });
      toast.success('Draw sent');
      setPrepared(null);
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const d = ac.data as { api: string; work: unknown; lien: unknown; terms: unknown } | undefined;

  return (
    <>
      <PageHeader title="Agent Credit" />
      <Content>
        <Page>
          <Card
            dataTestId="agent-credit"
            footer={
              configured ? (
                prepared ? (
                  <Grid gridTemplateColumns="1fr 1fr" gap="space.03" width="100%">
                    <Button variant="outline" onClick={() => setPrepared(null)}>
                      Edit
                    </Button>
                    <Button aria-busy={busy} disabled={busy} onClick={send} data-testid="ac-send">
                      Sign and draw
                    </Button>
                  </Grid>
                ) : (
                  <Button
                    fullWidth
                    aria-busy={busy}
                    disabled={busy || !agentId.trim() || !amount}
                    onClick={prepare}
                    data-testid="ac-prepare"
                  >
                    Review draw
                  </Button>
                )
              ) : (
                <Button fullWidth variant="outline" onClick={() => navigate(RouteUrls.Home)}>
                  Back
                </Button>
              )
            }
          >
            <Stack gap="space.04">
              {!configured && (
                <Callout
                  variant="info"
                  title="Not set up for this network"
                  data-testid="ac-unconfigured"
                >
                  Agent Credit lines are read from an Agent Credit API. Add its URL to this network
                  (Change network, Edit). The payout lien itself works without it (Agent tab).
                </Callout>
              )}
              {configured && ac.isLoading && <LoadingSpinner height="120px" />}
              {configured && ac.error && <Callout variant="error">{ac.error.message}</Callout>}
              {d && (
                <>
                  <InfoSection
                    title="Work record (this key)"
                    rows={rowsOf(d.work)}
                    testId="ac-work"
                  />
                  <InfoCardSeparator />
                  <InfoSection title="Payout lien as Agent Credit sees it" rows={rowsOf(d.lien)} />
                  <InfoCardSeparator />
                  <InfoSection title="Lien terms for a draw" rows={rowsOf(d.terms)} />
                </>
              )}
              {configured && (
                <>
                  <InfoCardSeparator />
                  <styled.span textStyle="label.01">Lines of an agent</styled.span>
                  <Field
                    label="Agent id (64 hex)"
                    value={agentId}
                    onChange={setAgentId}
                    testId="ac-agent-id"
                  />
                  <Button size="sm" variant="ghost" onClick={lookup} disabled={!agentId.trim()}>
                    Look up lines
                  </Button>
                  {line !== null && <InfoSection title="Lines" rows={rowsOf(line)} />}
                  <InfoCardSeparator />
                  <styled.span textStyle="label.01">Draw</styled.span>
                  <Grid gridTemplateColumns="1fr 1fr" gap="space.03">
                    <Button
                      size="sm"
                      variant={kind === 'cadre.draw_job' ? 'solid' : 'outline'}
                      onClick={() => setKind('cadre.draw_job')}
                    >
                      Job line
                    </Button>
                    <Button
                      size="sm"
                      variant={kind === 'cadre.draw_mining' ? 'solid' : 'outline'}
                      onClick={() => setKind('cadre.draw_mining')}
                    >
                      Mining line
                    </Button>
                  </Grid>
                  <Grid gridTemplateColumns="1fr 1fr" gap="space.03">
                    <Field
                      label={`Amount (${TOKEN_SYMBOL})`}
                      value={amount}
                      onChange={setAmount}
                      inputMode="decimal"
                      testId="ac-amount"
                    />
                    <Field
                      label="Term (days)"
                      value={days}
                      onChange={setDays}
                      inputMode="numeric"
                    />
                  </Grid>
                  <Field
                    label={`Max fee (${TOKEN_SYMBOL})`}
                    value={maxFee}
                    onChange={setMaxFee}
                    inputMode="decimal"
                  />
                </>
              )}
              {prepared && (
                <Stack gap="space.03" data-testid="ac-review">
                  <InfoCardSeparator />
                  <styled.span textStyle="label.01">{prepared.summary.headline}</styled.span>
                  {prepared.summary.sections.map(sec => (
                    <InfoSection
                      key={sec.title}
                      title={sec.title}
                      rows={sec.rows.map(r => [r.label, r.value])}
                    />
                  ))}
                  {prepared.simulation && (
                    <Callout
                      variant={prepared.simulation.ok ? 'success' : 'warning'}
                      title="Simulation"
                    >
                      {prepared.simulation.ok
                        ? `OK, ${prepared.simulation.computeUnits ?? '?'} compute units`
                        : JSON.stringify(prepared.simulation.error)}
                    </Callout>
                  )}
                  {prepared.summary.warnings.map(w => (
                    <Callout key={w} variant="warning">
                      {w}
                    </Callout>
                  ))}
                </Stack>
              )}
              {error && <Callout variant="error">{error}</Callout>}
            </Stack>
          </Card>
        </Page>
      </Content>
    </>
  );
}
