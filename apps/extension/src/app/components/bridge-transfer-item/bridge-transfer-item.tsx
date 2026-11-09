import { HStack } from 'cadre-styles/jsx';

import { Caption, Title } from '@cadre/ui';
import { truncateMiddle } from '@cadre/utils';

import { SPL_DECIMALS, TOKEN_SYMBOL, formatUnits } from '@shared/cadre/constants';
import type { PendingTransfer } from '@shared/cadre/types';

import { AssetAvatar } from '@app/components/asset-avatar';
import { TransactionItemLayout } from '@app/components/transaction-item/transaction-item.layout';

function bridgeStageLabel(p: PendingTransfer) {
  switch (p.stage) {
    case 'submitted':
      return 'Submitted';
    case 'source-confirmed':
      return 'Source confirmed';
    case 'waiting-final':
      return p.confirmations !== undefined && p.finalityK
        ? `Finality ${Math.min(p.confirmations, p.finalityK)} / ${p.finalityK}`
        : 'Waiting for finality';
    case 'relaying':
      return 'Relaying';
    case 'done':
      return 'Done';
    case 'failed':
      return 'Failed';
  }
}

function stageColor(p: PendingTransfer) {
  if (p.stage === 'failed') return 'red.action-primary-default';
  if (p.stage === 'done') return 'green.action-primary-default';
  return 'yellow.action-primary-default';
}

/** A bridge transfer in flight, in the style of a deposit status row. */
export function BridgeTransferItem({
  transfer,
  onOpen,
}: {
  transfer: PendingTransfer;
  onOpen?(): void;
}) {
  const inbound = transfer.direction === 'in';
  return (
    <TransactionItemLayout
      openTxLink={onOpen ?? (() => {})}
      txCaption={truncateMiddle(transfer.sourceRef, 4)}
      txIcon={<AssetAvatar asset={inbound ? 'spl' : 'cadre'} />}
      txStatus={
        <HStack>
          <Caption color={stageColor(transfer)} data-testid="bridge-stage">
            {bridgeStageLabel(transfer)}
          </Caption>
        </HStack>
      }
      txTitle={
        <Title textStyle="label.02">
          {inbound ? 'Native to agent chain' : 'Agent chain to Native'}
        </Title>
      }
      txValue={`${formatUnits(transfer.amountSpl, SPL_DECIMALS, 6)} ${TOKEN_SYMBOL}`}
    />
  );
}
