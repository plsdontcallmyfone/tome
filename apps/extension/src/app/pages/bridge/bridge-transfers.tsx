import { useNavigate } from 'react-router';

import { HStack, Stack, styled } from 'cadre-styles/jsx';

import { Badge, Button, Callout, Caption, Title } from '@cadre/ui';

import { SPL_DECIMALS, TOKEN_SYMBOL, formatUnits } from '@shared/cadre/constants';
import { RouteUrls, swapPath } from '@shared/route-urls';

import { AssetAvatar } from '@app/components/asset-avatar';
import { BridgeTransferItem } from '@app/components/bridge-transfer-item/bridge-transfer-item';
import { InfoCardSeparator } from '@app/components/info-card/info-card';
import { Card, Content, Page } from '@app/components/layout';
import { LoadingSpinner } from '@app/components/loading-spinner';
import { TransactionItemLayout } from '@app/components/transaction-item/transaction-item.layout';
import { PageHeader } from '@app/features/container/headers/page.header';
import { useBridgeTransfers, usePendingTransfers } from '@app/query/cadre/hooks';

const STAGE_VARIANT: Record<string, 'success' | 'warning' | 'default'> = {
  final: 'success',
  released: 'success',
  unlocked: 'warning',
  submitted: 'warning',
};

function stageLabel(t: any) {
  const s = String(t.stage ?? 'unknown');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Confirmations while a transfer waits for K-deep finality, from the chain's reads. */
function depth(t: any) {
  const c = t.direction === 'in' ? t.chain?.confirmations : t.confirmations;
  return t.stage === 'unlocked' || t.stage === 'submitted' ? (c != null ? `, ${c} conf.` : '') : '';
}

function Row({ t }: { t: any }) {
  const inbound = t.direction === 'in';
  const ref = inbound ? `Deposit ${t.solana_nonce}` : `Withdrawal ${t.nonce}`;
  return (
    <TransactionItemLayout
      openTxLink={() => {}}
      txIcon={<AssetAvatar asset={inbound ? 'spl' : 'cadre'} />}
      txTitle={
        <Title textStyle="label.02">
          {inbound ? 'Native to agent chain' : 'Agent chain to Native'}
        </Title>
      }
      txCaption={`${ref}${depth(t)}`}
      txStatus={
        <HStack>
          <Badge
            data-testid="bridge-history-stage"
            label={stageLabel(t)}
            variant={STAGE_VARIANT[t.stage] ?? 'default'}
          />
        </HStack>
      }
      txValue={`${formatUnits(String(t.amount_spl ?? '0'), SPL_DECIMALS, 2)} ${TOKEN_SYMBOL}`}
    />
  );
}

/**
 * Bridge transfers of this account in both directions with the stage of each, from the
 * network's Cadre API (Solana Deposit accounts + the chain's bridge events), plus the
 * transfers this device is still tracking.
 */
export function BridgeTransfersPage() {
  const navigate = useNavigate();
  const q = useBridgeTransfers();
  const pending = (usePendingTransfers().data ?? []).filter(p => p.stage !== 'done');
  const s = q.data;
  const all = s && s.configured && s.ok ? [...s.deposits, ...s.withdrawals] : [];

  return (
    <>
      <PageHeader title="Bridge transfers" />
      <Content>
        <Page>
          <Card
            dataTestId="bridge-transfers"
            footer={
              <Button fullWidth onClick={() => navigate(swapPath('spl', 'cadre'))}>
                New bridge transfer
              </Button>
            }
          >
            <Stack gap="space.03">
              {pending.length > 0 && (
                <>
                  <styled.span textStyle="label.01">In flight on this device</styled.span>
                  {pending.map(p => (
                    <BridgeTransferItem
                      key={p.id}
                      transfer={p}
                      onOpen={() => navigate(RouteUrls.Activity)}
                    />
                  ))}
                  <InfoCardSeparator />
                </>
              )}
              {q.isLoading && <LoadingSpinner height="120px" />}
              {q.error && <Callout variant="error">{q.error.message}</Callout>}
              {s && !s.configured && (
                <Callout
                  variant="info"
                  title="History unavailable"
                  data-testid="bridge-unconfigured"
                >
                  {s.message}
                </Callout>
              )}
              {s && s.configured && !s.ok && (
                <Callout
                  variant="error"
                  title="History unavailable"
                  data-testid="bridge-history-error"
                >
                  {s.message}
                </Callout>
              )}
              {s && s.configured && s.ok && (
                <Stack gap="space.02" data-testid="bridge-history">
                  <styled.span textStyle="label.01">All transfers</styled.span>
                  {all.length === 0 && (
                    <Caption py="space.04">No bridge transfers from this account yet.</Caption>
                  )}
                  {s.deposits.map(t => (
                    <Row key={`in-${t.solana_nonce}`} t={t} />
                  ))}
                  {s.withdrawals.map(t => (
                    <Row key={`out-${t.nonce}`} t={t} />
                  ))}
                  {(s.stages.in || s.stages.out) && (
                    <Stack gap="space.01" mt="space.03">
                      {s.stages.in && <Caption wordBreak="break-word">In: {s.stages.in}</Caption>}
                      {s.stages.out && (
                        <Caption wordBreak="break-word">Out: {s.stages.out}</Caption>
                      )}
                    </Stack>
                  )}
                </Stack>
              )}
            </Stack>
          </Card>
        </Page>
      </Content>
    </>
  );
}
